// Accounts, sessions and role enforcement, end to end through the HTTP layer.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { setup, auth, assertContract } from '../helpers.js';
import { createAdmin, purgeExpiredSessions } from '../../src/db/users.js';
import { LOCKOUT } from '../../src/routes/auth.js';

const PW = 'long-enough-password-1';
let ctx, api;
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const login = (username, password = PW) => api.post('/api/auth/login').send({ username, password });
const tokenFor = async (username, password = PW) => {
  const res = await login(username, password);
  expect(res.status).toBe(200);
  return res.body.token;
};
const mkUser = async (username, role) => {
  const res = await api.post('/api/users').set(auth).send({ username, password: PW, role });
  assertContract(res, '/api/users', 'post');
  expect(res.status).toBe(201);
  return res.body;
};

beforeAll(async () => {
  ctx = await setup({ config: { loginIpMaxFailures: 1000 } }); // the per-IP throttle has its own block below
  api = request(ctx.app);
  await mkUser('boss', 'admin');
  await mkUser('eddie', 'editor');
  await mkUser('vivian', 'viewer');
});
afterAll(() => ctx.close());

describe('sign-in', () => {
  it('issues a session token and /me reports the user', async () => {
    const res = await login('EDDIE'); // case-insensitive username
    assertContract(res, '/api/auth/login', 'post');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.user).toMatchObject({ username: 'eddie', role: 'editor' });
    const me = await api.get('/api/auth/me').set(bearer(res.body.token));
    assertContract(me, '/api/auth/me', 'get');
    expect(me.body).toMatchObject({ username: 'eddie', role: 'editor', service: false });
  });

  it('gives the same 401 for a wrong password and an unknown user', async () => {
    const a = await login('eddie', 'wrong-password-123');
    const b = await login('nobody', 'wrong-password-123');
    assertContract(a, '/api/auth/login', 'post');
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(a.body.error).toBe(b.body.error);
  });

  it('the legacy API_TOKEN still works and is an admin service identity', async () => {
    const me = await api.get('/api/auth/me').set(auth);
    expect(me.body).toMatchObject({ role: 'admin', service: true, username: null });
  });

  it('logout kills the token; a dead token is 401 even on public reads', async () => {
    const t = await tokenFor('vivian');
    expect((await api.post('/api/auth/logout').set(bearer(t))).status).toBe(204);
    const res = await api.get('/api/sites').set(bearer(t));
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/expired or revoked/);
    expect((await api.get('/api/sites')).status).toBe(200); // anonymous reads stay open by default
  });

  it(`locks the account after ${LOCKOUT.maxFailures} failures; admin unlock restores it`, async () => {
    const u = await mkUser('lockme', 'viewer');
    for (let i = 0; i < LOCKOUT.maxFailures; i++) expect((await login('lockme', 'bad-password-xyz')).status).toBe(401);
    expect((await login('lockme')).status).toBe(401); // correct password refused while locked
    const listed = (await api.get('/api/users').set(auth)).body.data.find((x) => x.id === u.id);
    expect(listed.locked_until).not.toBeNull();
    expect((await api.patch(`/api/users/${u.id}`).set(auth).send({ unlock: true })).status).toBe(200);
    expect((await login('lockme')).status).toBe(200);
  });
});

describe('roles', () => {
  it('viewer cannot write (403); editor can, and is recorded as a verified actor', async () => {
    const v = await tokenFor('vivian');
    const denied = await api.post('/api/sites').set(bearer(v)).send({ code: 'RB-1', name: 'x' });
    assertContract(denied, '/api/sites', 'post');
    expect(denied.status).toBe(403);

    const e = await tokenFor('eddie');
    const ok = await api.post('/api/sites').set(bearer(e)).set('X-Actor', 'someone-else').send({ code: 'RB-1', name: 'Role site' });
    expect(ok.status).toBe(201);
    const { rows: [row] } = await ctx.db.query("SELECT actor, actor_verified FROM audit_log WHERE entity = 'site' AND entity_id = $1", [ok.body.id]);
    expect(row).toEqual({ actor: 'eddie', actor_verified: true });
  });

  it('audit log and user management are admin-only', async () => {
    const e = await tokenFor('eddie');
    expect((await api.get('/api/audit').set(bearer(e))).status).toBe(403);
    const u = await api.get('/api/users').set(bearer(e));
    assertContract(u, '/api/users', 'get');
    expect(u.status).toBe(403);
    const b = await tokenFor('boss');
    const list = await api.get('/api/users').set(bearer(b));
    assertContract(list, '/api/users', 'get');
    expect(list.body.data.every((x) => !('password_hash' in x))).toBe(true);
  });

  it('a role change applies to live sessions immediately', async () => {
    const u = await mkUser('promo', 'viewer');
    const t = await tokenFor('promo');
    expect((await api.post('/api/sites').set(bearer(t)).send({ code: 'RB-2', name: 'x' })).status).toBe(403);
    await api.patch(`/api/users/${u.id}`).set(auth).send({ role: 'editor' });
    expect((await api.post('/api/sites').set(bearer(t)).send({ code: 'RB-2', name: 'Promoted' })).status).toBe(201);
  });

  it('admin sessions get the detailed health body; others the public one', async () => {
    expect((await api.get('/health').set(bearer(await tokenFor('boss')))).body.process).toBeDefined();
    expect((await api.get('/health').set(bearer(await tokenFor('eddie')))).body.process).toBeUndefined();
    expect((await api.get('/health').set(bearer('ipam_s_garbage'))).status).toBe(200); // soft: never 401
  });
});

describe('user management', () => {
  it('deactivation revokes sessions; audit snapshots never hold the hash', async () => {
    const u = await mkUser('leaver', 'editor');
    const t = await tokenFor('leaver');
    const res = await api.patch(`/api/users/${u.id}`).set(auth).send({ active: false });
    assertContract(res, '/api/users/{id}', 'patch');
    expect(res.body).toMatchObject({ active: false, active_sessions: 0 });
    expect((await api.get('/api/auth/me').set(bearer(t))).status).toBe(401);
    expect((await login('leaver')).status).toBe(401);
    const { rows } = await ctx.db.query("SELECT before, after FROM audit_log WHERE entity = 'user' AND entity_id = $1", [u.id]);
    expect(JSON.stringify(rows)).not.toMatch(/scrypt|password_hash/);
  });

  it('rejects duplicate usernames case-insensitively and weak passwords', async () => {
    const dup = await api.post('/api/users').set(auth).send({ username: 'BOSS', password: PW, role: 'viewer' });
    assertContract(dup, '/api/users', 'post');
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('username already exists');
    expect((await api.post('/api/users').set(auth).send({ username: 'shorty', password: 'short', role: 'viewer' })).status).toBe(400);
  });

  it('refuses to demote, deactivate or delete the last active admin', async () => {
    const { rows: [b] } = await ctx.db.query("SELECT id FROM users WHERE username = 'boss'");
    for (const send of [{ role: 'editor' }, { active: false }]) {
      const res = await api.patch(`/api/users/${b.id}`).set(auth).send(send);
      assertContract(res, '/api/users/{id}', 'patch');
      expect(res.status).toBe(409);
    }
    const del = await api.delete(`/api/users/${b.id}`).set(auth);
    assertContract(del, '/api/users/{id}', 'delete');
    expect(del.status).toBe(409);
  });

  it('password change needs the current password and ends the other sessions only', async () => {
    const u = await mkUser('rotate', 'viewer');
    const keep = await tokenFor('rotate');
    const other = await tokenFor('rotate');
    const bad = await api.post('/api/auth/password').set(bearer(keep)).send({ current_password: 'nope-nope-nope', new_password: 'brand-new-password-2' });
    assertContract(bad, '/api/auth/password', 'post');
    expect(bad.status).toBe(403);
    const ok = await api.post('/api/auth/password').set(bearer(keep)).send({ current_password: PW, new_password: 'brand-new-password-2' });
    expect(ok.status).toBe(204);
    expect((await api.get('/api/auth/me').set(bearer(keep))).status).toBe(200);
    expect((await api.get('/api/auth/me').set(bearer(other))).status).toBe(401);
    expect((await login('rotate', 'brand-new-password-2')).status).toBe(200);
    const del = await api.delete(`/api/users/${u.id}`).set(auth);
    expect(del.status).toBe(204);
    expect((await api.get('/api/auth/me').set(bearer(keep))).status).toBe(401); // sessions cascade
  });

  it('cli create-admin bootstraps and is idempotent (re-run resets password and promotes)', async () => {
    expect((await createAdmin(ctx.db, { username: 'root-admin', password: PW })).created).toBe(true);
    expect((await login('root-admin')).body.user.role).toBe('admin');
    const again = await createAdmin(ctx.db, { username: 'EDDIE', password: 'reset-by-cli-password' });
    expect(again.created).toBe(false);
    expect((await login('eddie', 'reset-by-cli-password')).body.user.role).toBe('admin');
    await expect(createAdmin(ctx.db, { username: 'x', password: PW })).rejects.toThrow(/username/);
  });
});

describe('READS_REQUIRE_AUTH', () => {
  let c2, a2;
  beforeAll(async () => { c2 = await setup({ config: { readsRequireAuth: true } }); a2 = request(c2.app); });
  afterAll(() => c2.close());

  it('closes anonymous reads; any signed-in role or the service token may read', async () => {
    const anon = await a2.get('/api/sites');
    expect(anon.status).toBe(401);
    expect((await a2.get('/api/sites').set(auth)).status).toBe(200);
    await createAdmin(c2.db, { username: 'reader-admin', password: PW });
    const t = (await a2.post('/api/auth/login').send({ username: 'reader-admin', password: PW })).body.token;
    expect((await a2.get('/api/sites').set(bearer(t))).status).toBe(200);
    expect((await a2.get('/health')).status).toBe(200); // probes unaffected
  });
});

describe('browser cookie sessions', () => {
  const cookieLogin = (username) => api.post('/api/auth/login').send({ username, password: PW, session: 'cookie' });
  beforeAll(() => mkUser('cookie-ed', 'editor'));
  const sessionCookie = (res) => (res.headers['set-cookie'] || []).find((c) => c.startsWith('ipam_session='));

  it('sets an httpOnly SameSite=Strict cookie and never returns the token to script', async () => {
    const res = await cookieLogin('cookie-ed');
    assertContract(res, '/api/auth/login', 'post');
    expect(res.body.token).toBeUndefined();
    const c = sessionCookie(res);
    expect(c).toMatch(/^ipam_session=ipam_s_[\w-]{43};/);
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/SameSite=Strict/);
    expect(c).toMatch(/Path=\//);
    const cookie = c.split(';')[0];
    const me = await api.get('/api/auth/me').set('Cookie', cookie);
    expect(me.body).toMatchObject({ username: 'cookie-ed', role: 'editor', service: false });
  });

  it('refuses cookie-authenticated writes without X-Requested-With (CSRF), accepts them with it', async () => {
    const cookie = sessionCookie(await cookieLogin('cookie-ed')).split(';')[0];
    const forged = await api.post('/api/sites').set('Cookie', cookie).send({ code: 'CK-1', name: 'csrf' });
    expect(forged.status).toBe(403);
    expect(forged.body.error).toMatch(/CSRF/);
    const ok = await api.post('/api/sites').set('Cookie', cookie).set('X-Requested-With', 'ipam').send({ code: 'CK-1', name: 'cookie site' });
    expect(ok.status).toBe(201);
    const { rows: [a] } = await ctx.db.query("SELECT actor, actor_verified FROM audit_log WHERE entity = 'site' AND entity_id = $1", [ok.body.id]);
    expect(a).toMatchObject({ actor: 'cookie-ed', actor_verified: true });
  });

  it('logout clears the cookie and a dead cookie degrades to anonymous with X-Session: expired', async () => {
    const cookie = sessionCookie(await cookieLogin('vivian')).split(';')[0];
    const out = await api.post('/api/auth/logout').set('Cookie', cookie).set('X-Requested-With', 'ipam');
    expect(out.status).toBe(204);
    expect(sessionCookie(out)).toMatch(/Expires=Thu, 01 Jan 1970/);
    const read = await api.get('/api/sites').set('Cookie', cookie); // public read still works
    expect(read.status).toBe(200);
    expect(read.headers['x-session']).toBe('expired');
    expect(sessionCookie(read)).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect((await api.get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    const junk = await api.get('/api/sites').set('Cookie', 'ipam_session=garbage; other=1');
    expect(junk.status).toBe(200);
    expect(junk.headers['x-session']).toBe('expired');
  });

  it('an Authorization header takes precedence over the cookie', async () => {
    const cookie = sessionCookie(await cookieLogin('vivian')).split(';')[0];
    const me = await api.get('/api/auth/me').set('Cookie', cookie).set(auth);
    expect(me.body).toMatchObject({ role: 'admin', service: true });
  });
});

describe('login abuse controls', () => {
  let c3, a3;
  const from = (ip, username, password = PW) => a3.post('/api/auth/login').set('X-Forwarded-For', ip).send({ username, password });
  beforeAll(async () => {
    c3 = await setup({ config: { trustProxy: true, loginIpMaxFailures: 15 } });
    a3 = request(c3.app);
    await createAdmin(c3.db, { username: 'owner', password: PW });
  });
  afterAll(() => c3.close());

  it('a stranger cannot lock the owner out from the owner\'s last sign-in address', async () => {
    expect((await from('10.0.0.5', 'owner')).status).toBe(200); // owner's usual address
    for (let i = 0; i < LOCKOUT.maxFailures; i++) expect((await from('203.0.113.9', 'owner', 'guess-guess-guess')).status).toBe(401);
    const { rows: [u] } = await c3.db.query("SELECT locked_until, host(last_login_ip) AS ip FROM users WHERE username = 'owner'");
    expect(u.locked_until).not.toBeNull();
    expect(u.ip).toBe('10.0.0.5');
    expect((await from('198.51.100.7', 'owner')).status).toBe(401); // locked for any other address, even with the password
    expect((await from('10.0.0.5', 'owner')).status).toBe(200); // the owner still gets in
  });

  it('throttles one address after LOGIN_IP_MAX_FAILURES failures across any usernames, with Retry-After', async () => {
    for (let i = 0; i < 15; i++) expect((await from('192.0.2.50', `nobody${i}`, 'x-x-x-x-x-x')).status).toBe(401);
    const blocked = await from('192.0.2.50', 'owner'); // even the right password
    assertContract(blocked, '/api/auth/login', 'post');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await from('192.0.2.51', 'owner', 'wrong-but-allowed')).status).toBe(401); // other addresses unaffected
  });
});

describe('session purge', () => {
  it('deletes only expired sessions', async () => {
    await login('boss'); // guarantees at least one live session
    const { rows: [{ id }] } = await ctx.db.query("SELECT id FROM users WHERE username = 'boss'");
    await ctx.db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (sha256('stale'::bytea), $1, now() - interval '1 hour')", [id]);
    expect(await purgeExpiredSessions(ctx.db)).toBeGreaterThanOrEqual(1);
    const { rows: [n] } = await ctx.db.query('SELECT count(*)::int AS expired, (SELECT count(*)::int FROM sessions) AS total FROM sessions WHERE expires_at < now()');
    expect(n.expired).toBe(0);
    expect(n.total).toBeGreaterThan(0);
  });
});
