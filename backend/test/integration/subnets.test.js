import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { setup, auth, assertContract } from '../helpers.js';

let ctx, api, siteId, vlanId;
beforeAll(async () => {
  ctx = await setup();
  api = request(ctx.app);
  siteId = (await api.get('/api/sites?q=DC1')).body.data[0].id;
  vlanId = (await api.get(`/api/vlans?site_id=${siteId}&q=SERVERS`)).body.data[0].id;
});
afterAll(() => ctx.close());

const create = (body) => api.post('/api/subnets').set(auth).send(body);

describe('subnets', () => {
  it('lists seeded subnets with utilization', async () => {
    const res = await api.get('/api/subnets?limit=100');
    assertContract(res, '/api/subnets', 'get');
    expect(res.body.total).toBe(11);
    const guest = res.body.data.find((s) => s.cidr === '172.16.200.0/24');
    expect(guest).toMatchObject({ used: 231, usable: '254', utilization: 90.94 });
    const v6 = res.body.data.find((s) => s.family === 6);
    expect(v6.usable).toBe('18446744073709551615');
  });

  it('filters by site and searches by cidr text', async () => {
    const res = await api.get(`/api/subnets?site_id=${siteId}&q=10.10.2`);
    expect(res.body.data.map((s) => s.cidr)).toEqual(['10.10.20.0/24']);
  });

  it('creates, reads, patches and deletes a subnet', async () => {
    const c = await create({ site_id: siteId, vlan_id: vlanId, cidr: '10.99.0.0/24', gateway: '10.99.0.1', description: 'test' });
    assertContract(c, '/api/subnets', 'post');
    expect(c.status).toBe(201);
    expect(c.headers.location).toBe(`/api/subnets/${c.body.id}`);
    expect(c.body).toMatchObject({ cidr: '10.99.0.0/24', gateway: '10.99.0.1', vid: 20, used: 0, utilization: 0 });

    const p = await api.patch(`/api/subnets/${c.body.id}`).set(auth).send({ description: 'renamed', vlan_id: null });
    assertContract(p, '/api/subnets/{id}', 'patch');
    expect(p.body).toMatchObject({ description: 'renamed', vlan_id: null });

    const d = await api.delete(`/api/subnets/${c.body.id}`).set(auth);
    assertContract(d, '/api/subnets/{id}', 'delete');
    expect(d.status).toBe(204);
    const g = await api.get(`/api/subnets/${c.body.id}`);
    assertContract(g, '/api/subnets/{id}', 'get');
    expect(g.status).toBe(404);
  });

  it('rejects overlapping subnets (DB exclusion constraint)', async () => {
    for (const cidr of ['10.10.20.0/25', '10.10.0.0/16', '10.20.101.0/24']) {
      const res = await create({ site_id: siteId, cidr });
      assertContract(res, '/api/subnets', 'post');
      expect(res.status, cidr).toBe(409);
      expect(res.body.error).toBe('subnet overlaps an existing subnet');
    }
  });

  it('rejects CIDR with host bits, gateway outside subnet, unknown site', async () => {
    const a = await create({ site_id: siteId, cidr: '10.98.0.1/24' });
    expect(a.status).toBe(400);
    const b = await create({ site_id: siteId, cidr: '10.98.0.0/24', gateway: '10.97.0.1' });
    assertContract(b, '/api/subnets', 'post');
    expect(b.status).toBe(422);
    expect(b.body.error).toMatch(/gateway/);
    const c = await create({ site_id: 99999, cidr: '10.98.0.0/24' });
    expect(c.status).toBe(422);
  });

  it('refuses a CIDR change that would orphan addresses', async () => {
    const list = await api.get('/api/subnets?q=10.10.10.0');
    const res = await api.patch(`/api/subnets/${list.body.data[0].id}`).set(auth).send({ cidr: '10.10.10.0/29' });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/orphan/);
  });
});

describe('allocation', () => {
  it('previews and allocates the next free address, filling gaps first', async () => {
    const sn = (await create({ site_id: siteId, cidr: '10.77.0.0/29', gateway: '10.77.0.1' })).body;
    await api.post('/api/ip-addresses').set(auth).send({ subnet_id: sn.id, address: '10.77.0.1', status: 'reserved' });
    await api.post('/api/ip-addresses').set(auth).send({ subnet_id: sn.id, address: '10.77.0.3' });

    const preview = await api.get(`/api/subnets/${sn.id}/next-free`);
    assertContract(preview, '/api/subnets/{id}/next-free', 'get');
    expect(preview.body.address).toBe('10.77.0.2');

    const a = await api.post(`/api/subnets/${sn.id}/allocate`).set(auth).send({ hostname: 'web01', status: 'assigned' });
    assertContract(a, '/api/subnets/{id}/allocate', 'post');
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ address: '10.77.0.2', hostname: 'web01', subnet_cidr: '10.77.0.0/29' });

    const b = await api.post(`/api/subnets/${sn.id}/allocate`).set(auth);
    expect(b.body.address).toBe('10.77.0.4');
  });

  it('serialises concurrent allocations: no duplicates, exact exhaustion', async () => {
    const sn = (await create({ site_id: siteId, cidr: '10.78.0.0/28' })).body; // 14 usable
    const results = await Promise.all(Array.from({ length: 20 }, () => api.post(`/api/subnets/${sn.id}/allocate`).set(auth)));
    const ok = results.filter((r) => r.status === 201).map((r) => r.body.address);
    const exhausted = results.filter((r) => r.status === 409);
    expect(ok).toHaveLength(14);
    expect(new Set(ok).size).toBe(14);
    expect(exhausted).toHaveLength(6);
    exhausted.forEach((r) => assertContract(r, '/api/subnets/{id}/allocate', 'post'));
    expect(exhausted[0].body.error).toMatch(/exhausted/);
    const after = await api.get(`/api/subnets/${sn.id}`);
    expect(after.body).toMatchObject({ used: 14, utilization: 100 });
  });

  it('never allocates an unreserved gateway address', async () => {
    const sn = (await create({ site_id: siteId, cidr: '10.79.0.0/29', gateway: '10.79.0.1' })).body;
    const preview = await api.get(`/api/subnets/${sn.id}/next-free`);
    expect(preview.body.address).toBe('10.79.0.2');
    const a = await api.post(`/api/subnets/${sn.id}/allocate`).set(auth);
    expect(a.body.address).toBe('10.79.0.2');
  });

  it('allocates in IPv6 subnets', async () => {
    const v6 = (await api.get('/api/subnets?q=fd00')).body.data[0];
    const res = await api.post(`/api/subnets/${v6.id}/allocate`).set(auth).send({ hostname: 'v6host' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ family: 6, address: 'fd00:10:20::2' });
  });

  it('404s on unknown subnet and rejects invalid allocate bodies', async () => {
    const a = await api.post('/api/subnets/999999/allocate').set(auth);
    assertContract(a, '/api/subnets/{id}/allocate', 'post');
    expect(a.status).toBe(404);
    const b = await api.post('/api/subnets/1/allocate').set(auth).send({ address: '10.0.0.1' });
    expect(b.status).toBe(400);
  });
});
