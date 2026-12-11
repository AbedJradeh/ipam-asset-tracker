// Audit trail: every mutation writes exactly one row, atomically, with before/after and who/where.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { setup, auth, assertContract } from '../helpers.js';

let ctx, api;
beforeAll(async () => { ctx = await setup(); api = request(ctx.app); });
afterAll(() => ctx.close());

const count = async () => (await ctx.db.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
const latest = async (entity, id) =>
  (await api.get(`/api/audit?entity=${entity}&entity_id=${id}`).set(auth)).body.data;

describe('audit log', () => {
  it('is operator-only', async () => {
    const res = await api.get('/api/audit');
    assertContract(res, '/api/audit', 'get');
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/Bearer/);
  });

  it('seeded data produces no audit rows (seed is not an API mutation)', async () => {
    expect(await count()).toBe(0);
  });

  it('records create, update and delete with before/after, actor, client ip and request id', async () => {
    const c = await api.post('/api/sites').set(auth).set('X-Actor', 'jdoe').set('X-Request-Id', 'req-abc-1')
      .send({ code: 'AUD-1', name: 'Audit site' });
    expect(c.status).toBe(201);
    expect(c.headers['x-request-id']).toBe('req-abc-1');
    const id = c.body.id;

    const u = await api.patch(`/api/sites/${id}`).set(auth).set('X-Actor', 'jdoe').send({ name: 'Renamed' });
    expect(u.status).toBe(200);
    const d = await api.delete(`/api/sites/${id}`).set(auth).send();
    expect(d.status).toBe(204);

    const res = await api.get(`/api/audit?entity=site&entity_id=${id}`).set(auth);
    assertContract(res, '/api/audit', 'get');
    expect(res.headers['cache-control']).toBe('no-store');
    const [del, upd, cre] = res.body.data;
    expect(res.body.total).toBe(3);
    expect(cre).toMatchObject({ action: 'create', actor: 'jdoe', request_id: 'req-abc-1', before: null, after: { code: 'AUD-1', name: 'Audit site' } });
    expect(cre.client_ip).toMatch(/127\.0\.0\.1|::1/);
    expect(upd).toMatchObject({ action: 'update', before: { name: 'Audit site' }, after: { name: 'Renamed' } });
    expect(del).toMatchObject({ action: 'delete', actor: null, before: { name: 'Renamed' }, after: null });
    expect(del.request_id).toMatch(/^[0-9a-f-]{36}$/); // minted when the caller sends none
    for (const k of ['vlan_count', 'subnet_count', 'asset_count']) expect(del.before).not.toHaveProperty(k);
  });

  it('audits subnet allocation as an ip_address create', async () => {
    const sn = await api.post('/api/subnets').set(auth).send({ site_id: 1, cidr: '198.51.100.0/29', gateway: '198.51.100.1' });
    const a = await api.post(`/api/subnets/${sn.body.id}/allocate`).set(auth).set('X-Actor', 'netops').send({ hostname: 'aud-host' });
    expect(a.status).toBe(201);
    const [row] = await latest('ip_address', a.body.id);
    expect(row).toMatchObject({ action: 'create', actor: 'netops', after: { address: '198.51.100.2', hostname: 'aud-host' } });
  });

  it('a failed mutation writes no audit row (same transaction)', async () => {
    const before = await count();
    const dup = await api.post('/api/sites').set(auth).send({ code: 'DC1', name: 'dup' });
    expect(dup.status).toBe(409);
    const missing = await api.patch('/api/sites/999999').set(auth).send({ name: 'x' });
    expect(missing.status).toBe(404);
    const fk = await api.delete('/api/sites/1').set(auth).send(); // site has VLANs/subnets: FK RESTRICT
    expect(fk.status).toBe(409);
    expect(await count()).toBe(before);
  });

  it('rejects a malformed X-Actor before writing anything', async () => {
    const before = await count();
    const res = await api.post('/api/sites').set(auth).set('X-Actor', 'x'.repeat(65)).send({ code: 'AUD-2', name: 'x' });
    expect(res.status).toBe(400);
    expect((await ctx.db.query("SELECT 1 FROM sites WHERE code = 'AUD-2'")).rows).toHaveLength(0);
    expect(await count()).toBe(before);
  });

  it('is append-only at the database level', async () => {
    await expect(ctx.db.query('UPDATE audit_log SET actor = $1', ['mallory'])).rejects.toThrow(/append-only/);
    await expect(ctx.db.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
    await expect(ctx.db.query('TRUNCATE audit_log')).rejects.toThrow(/append-only/);
  });

  it('validates filters and paginates', async () => {
    expect((await api.get('/api/audit?entity=nope').set(auth)).status).toBe(400);
    expect((await api.get('/api/audit?limit=999').set(auth)).status).toBe(400);
    expect((await api.get('/api/audit?bogus=1').set(auth)).status).toBe(400);
    const p = await api.get('/api/audit?limit=1&offset=1').set(auth);
    expect(p.body).toMatchObject({ limit: 1, offset: 1 });
    expect(p.body.data).toHaveLength(1);
    expect(p.body.total).toBeGreaterThan(1);
    const byActor = await api.get('/api/audit?actor=jdoe').set(auth);
    expect(byActor.body.data.every((e) => e.actor === 'jdoe')).toBe(true);
  });
});

describe('audit identity behind the OIDC edge', () => {
  let c2, a2;
  beforeAll(async () => { c2 = await setup({ config: { trustAuthUser: true } }); a2 = request(c2.app); });
  afterAll(() => c2.close());

  it('stores the edge identity as verified and ignores a client X-Actor', async () => {
    const r = await a2.post('/api/sites').set(auth).set('X-Auth-User', 'alice@example.com').set('X-Actor', 'mallory')
      .send({ code: 'OIDC-1', name: 'Edge site' });
    expect(r.status).toBe(201);
    const res = await a2.get(`/api/audit?entity=site&entity_id=${r.body.id}`).set(auth);
    assertContract(res, '/api/audit', 'get');
    expect(res.body.data[0]).toMatchObject({ actor: 'alice@example.com', actor_verified: true });
  });

  it('falls back to unverified X-Actor when the edge sent no identity', async () => {
    const r = await a2.post('/api/sites').set(auth).set('X-Actor', 'ops').send({ code: 'OIDC-2', name: 'No edge' });
    const [row] = (await a2.get(`/api/audit?entity=site&entity_id=${r.body.id}`).set(auth)).body.data;
    expect(row).toMatchObject({ actor: 'ops', actor_verified: false });
  });

  it('rejects a malformed edge identity before writing', async () => {
    const r = await a2.post('/api/sites').set(auth).set('X-Auth-User', 'a b').send({ code: 'OIDC-3', name: 'Bad' });
    expect(r.status).toBe(400);
    expect((await c2.db.query("SELECT count(*)::int AS n FROM sites WHERE code = 'OIDC-3'")).rows[0].n).toBe(0);
  });
});

describe('audit identity without the edge', () => {
  it('ignores X-Auth-User when TRUST_AUTH_USER is off (direct callers cannot claim verified identity)', async () => {
    const r = await api.post('/api/sites').set(auth).set('X-Auth-User', 'ceo@example.com').send({ code: 'NOEDGE', name: 'x' });
    const [row] = await latest('site', r.body.id);
    expect(row).toMatchObject({ actor: null, actor_verified: false });
  });
});
