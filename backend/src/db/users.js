// Bootstrap / break-glass admin, used by `cli.js create-admin`. Idempotent: an existing account (case-insensitive)
// is re-activated, promoted to admin, unlocked and given the new password; its old sessions are revoked.
import { hashPassword } from '../lib/auth.js';
import { recordAudit } from '../lib/audit.js';

const USERNAME_RE = /^[A-Za-z0-9._@-]{3,64}$/;
// Audit rows from the CLI carry a fixed, self-declared actor (there is no HTTP identity).
const cliReq = { get: (h) => (h === 'x-actor' ? 'cli create-admin' : undefined), app: { locals: {} }, ip: null, id: null };

export async function createAdmin(db, { username, password }) {
  if (!USERNAME_RE.test(username || '')) throw new Error('username: 3-64 of A-Z a-z 0-9 . _ @ -');
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    throw new Error('password must be 12-128 characters (ADMIN_PASSWORD env or stdin)');
  }
  const hash = await hashPassword(password);
  return db.tx(async (t) => {
    const { rows: [old] } = await t.query(
      'SELECT id, username, role, active FROM users WHERE lower(username) = lower($1) FOR UPDATE', [username]);
    if (old) {
      await t.query(`UPDATE users SET password_hash = $2, role = 'admin', active = true, failed_logins = 0, locked_until = NULL,
        updated_at = now() WHERE id = $1`, [old.id, hash]);
      await t.query('DELETE FROM sessions WHERE user_id = $1', [old.id]);
      await recordAudit(t, cliReq, { action: 'update', entity: 'user', entityId: old.id, before: old,
        after: { ...old, role: 'admin', active: true, password_changed: true } });
      return { id: old.id, created: false };
    }
    const { rows: [u] } = await t.query(
      "INSERT INTO users (username, password_hash, role) VALUES ($1, $2, 'admin') RETURNING id, username, role, active", [username, hash]);
    await recordAudit(t, cliReq, { action: 'create', entity: 'user', entityId: u.id, after: u });
    return { id: u.id, created: true };
  });
}

/** Deletes expired sessions; returns how many. Run hourly by serve.js and on every sign-in. */
export async function purgeExpiredSessions(db) {
  const { rowCount } = await db.query('DELETE FROM sessions WHERE expires_at < now()');
  return rowCount ?? 0;
}
