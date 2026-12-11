// Sign-in, sessions and admin user management.
import { Router } from 'express';
import { z } from 'zod';
import { HttpError, notFound } from '../lib/errors.js';
import { idParam } from '../lib/schemas.js';
import { recordAudit } from '../lib/audit.js';
import { ROLES, burnPasswordCheck, clearSessionCookie, hashPassword, newSessionToken, digest, requireRole, setSessionCookie,
  verifyPassword } from '../lib/auth.js';
import { createLoginThrottle } from '../lib/loginThrottle.js';

export const LOCKOUT = { maxFailures: 10, minutes: 15 };
const USERNAME_RE = /^[A-Za-z0-9._@-]{3,64}$/; // mirrors the users.username CHECK
const username = z.string().trim().regex(USERNAME_RE, 'username: 3-64 of A-Z a-z 0-9 . _ @ -');
const password = z.string().min(12, 'password must be at least 12 characters').max(128);
const role = z.enum(ROLES);

// session: 'token' (default; API clients get the bearer token in the body) or 'cookie' (browsers: httpOnly cookie,
// the token never reaches script).
const loginBody = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(128),
  session: z.enum(['token', 'cookie']).default('token') }).strict();
const passwordBody = z.object({ current_password: z.string().min(1).max(128), new_password: password }).strict();
const createBody = z.object({ username, password, role }).strict();
const patchBody = z.object({ role: role.optional(), active: z.boolean().optional(), password: password.optional(), unlock: z.literal(true).optional() })
  .strict().refine((b) => Object.keys(b).length > 0, 'at least one field is required');

const USER_COLS = `u.id, u.username, u.role, u.active, u.locked_until, u.last_login_at, u.created_at, u.updated_at,
  (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id AND s.expires_at > now()) AS active_sessions`;
const getUser = async (conn, id) => (await conn.query(`SELECT ${USER_COLS} FROM users u WHERE u.id = $1`, [id])).rows[0];
// Audit snapshots carry identity and privilege only: never the hash, never volatile counters.
const snap = (u, extra = {}) => ({ id: u.id, username: u.username, role: u.role, active: u.active, ...extra });
const publicUser = (u) => ({ id: u.id, username: u.username, role: u.role });
const invalidLogin = () => new HttpError(401, 'invalid username or password');

/** Refuses a change that would leave no active admin. Locks admin rows so two concurrent demotions serialise. */
async function assertAdminRemains(t, userId) {
  const { rows } = await t.query("SELECT id FROM users WHERE role = 'admin' AND active ORDER BY id FOR UPDATE");
  if (rows.length === 1 && rows[0].id === userId) throw new HttpError(409, 'refused: this is the last active admin account');
}

export function authRouter(db, { sessionTtlHours, secureCookies = false, throttle = createLoginThrottle() }) {
  const r = Router();

  r.post('/login', async (req, res) => {
    const body = loginBody.parse(req.body ?? {});
    const ip = req.ip || null;
    const wait = throttle.retryAfter(ip);
    if (wait > 0) {
      res.set('Retry-After', String(wait));
      throw new HttpError(429, 'too many failed sign-ins from this address: try again later');
    }
    // A lock does not apply at the address of the account's last successful sign-in, so a stranger who knows the
    // username cannot lock its owner out; that address is still bounded by the per-IP throttle above.
    const { rows: [u] } = await db.query(
      `SELECT id, username, role, password_hash, active,
         coalesce(locked_until > now() AND last_login_ip IS DISTINCT FROM $2::inet, false) AS locked
       FROM users WHERE lower(username) = lower($1)`, [body.username, ip]);
    if (!u || !u.active || u.locked) {
      await burnPasswordCheck(body.password);
      throttle.fail(ip);
      if (u?.locked) req.log?.warn({ user: u.username }, 'login refused: account locked');
      throw invalidLogin(); // same answer for unknown / inactive / locked: no account enumeration
    }
    if (!(await verifyPassword(body.password, u.password_hash))) {
      throttle.fail(ip);
      // Atomic per-row counter; the Nth failure locks the account and resets the counter.
      await db.query(
        `UPDATE users SET
           locked_until  = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3::int) ELSE locked_until END,
           failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END
         WHERE id = $1`, [u.id, LOCKOUT.maxFailures, LOCKOUT.minutes]);
      throw invalidLogin();
    }
    const token = newSessionToken();
    const expiresAt = await db.tx(async (t) => {
      await t.query('DELETE FROM sessions WHERE expires_at < now()'); // opportunistic cleanup, bounded by login rate
      await t.query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now(), last_login_ip = $2::inet WHERE id = $1',
        [u.id, ip]);
      const { rows } = await t.query(
        `INSERT INTO sessions (token_hash, user_id, expires_at, client_ip, user_agent)
         VALUES ($1, $2, now() + make_interval(hours => $3::int), $4::inet, $5) RETURNING expires_at`,
        [digest(token), u.id, sessionTtlHours, req.ip || null, (req.get('user-agent') || '').slice(0, 256) || null]);
      return rows[0].expires_at;
    });
    res.set('Cache-Control', 'no-store');
    if (body.session === 'cookie') {
      setSessionCookie(req, res, token, expiresAt, secureCookies);
      return res.json({ expires_at: expiresAt, user: publicUser(u) });
    }
    res.json({ token, expires_at: expiresAt, user: publicUser(u) });
  });

  r.post('/logout', requireRole('viewer'), async (req, res) => {
    if (!req.user.tokenHash) throw new HttpError(400, 'only session tokens can be signed out');
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [req.user.tokenHash]);
    if (req.user.viaCookie) clearSessionCookie(req, res, secureCookies);
    res.status(204).end();
  });

  r.get('/me', requireRole('viewer'), (req, res) => {
    const u = req.user;
    res.set('Cache-Control', 'no-store').json({ id: u.id, username: u.username, role: u.role, service: u.service });
  });

  // Self-service password change: proves the old password, then ends every other session of this user.
  r.post('/password', requireRole('viewer'), async (req, res) => {
    if (!req.user.tokenHash) throw new HttpError(400, 'the service token has no password; sign in as a user');
    const body = passwordBody.parse(req.body ?? {});
    const { rows: [u] } = await db.query('SELECT id, username, role, active, password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!u || !(await verifyPassword(body.current_password, u.password_hash))) throw new HttpError(403, 'current password is wrong');
    const hash = await hashPassword(body.new_password);
    await db.tx(async (t) => {
      await t.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [u.id, hash]);
      await t.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [u.id, req.user.tokenHash]);
      await recordAudit(t, req, { action: 'update', entity: 'user', entityId: u.id, before: snap(u), after: snap(u, { password_changed: true }) });
    });
    res.status(204).end();
  });

  return r;
}

export function usersRouter(db) {
  const r = Router();
  r.use(requireRole('admin'));

  r.get('/', async (req, res) => {
    const { rows } = await db.query(`SELECT ${USER_COLS} FROM users u ORDER BY lower(u.username)`);
    res.json({ data: rows, total: rows.length });
  });

  r.post('/', async (req, res) => {
    const body = createBody.parse(req.body ?? {});
    const hash = await hashPassword(body.password);
    const user = await db.tx(async (t) => {
      const { rows } = await t.query('INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id',
        [body.username, hash, body.role]);
      const created = await getUser(t, rows[0].id);
      await recordAudit(t, req, { action: 'create', entity: 'user', entityId: created.id, after: snap(created) });
      return created;
    });
    res.status(201).location(`${req.baseUrl}/${user.id}`).json(user);
  });

  r.patch('/:id', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const body = patchBody.parse(req.body ?? {});
    const hash = body.password ? await hashPassword(body.password) : null;
    const user = await db.tx(async (t) => {
      const before = await getUser(t, id);
      if (!before) throw notFound('user');
      const losesAdmin = before.role === 'admin' && before.active && ((body.role && body.role !== 'admin') || body.active === false);
      if (losesAdmin) await assertAdminRemains(t, id);
      await t.query(
        `UPDATE users SET role = coalesce($2, role), active = coalesce($3, active), password_hash = coalesce($4, password_hash),
           failed_logins = CASE WHEN $5 OR $4::text IS NOT NULL THEN 0 ELSE failed_logins END,
           locked_until  = CASE WHEN $5 OR $4::text IS NOT NULL THEN NULL ELSE locked_until END,
           updated_at = now()
         WHERE id = $1`, [id, body.role ?? null, body.active ?? null, hash, body.unlock === true]);
      // Deactivation and admin password resets end the user's sessions immediately.
      if (body.active === false || hash) await t.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      const after = await getUser(t, id);
      await recordAudit(t, req, { action: 'update', entity: 'user', entityId: id, before: snap(before),
        after: snap(after, hash ? { password_changed: true } : {}) });
      return after;
    });
    res.json(user);
  });

  r.delete('/:id', async (req, res) => {
    const id = idParam.parse(req.params.id);
    await db.tx(async (t) => {
      const before = await getUser(t, id);
      if (!before) throw notFound('user');
      if (before.role === 'admin' && before.active) await assertAdminRemains(t, id);
      await t.query('DELETE FROM users WHERE id = $1', [id]); // sessions cascade
      await recordAudit(t, req, { action: 'delete', entity: 'user', entityId: id, before: snap(before) });
    });
    res.status(204).end();
  });

  return r;
}
