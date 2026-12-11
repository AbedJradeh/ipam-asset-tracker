import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { setup, auth, assertContract } from '../helpers.js';

let ctx, api;
beforeAll(async () => { ctx = await setup(); api = request(ctx.app); });
afterAll(() => ctx.close());

describe('sites', () => {
  it('lists with counts and pages correctly', async () => {
    const res = await api.get('/api/sites');
    assertContract(res, '/api/sites', 'get');
    expect(res.body.data.map((s) => s.code)).toEqual(['BR-01', 'DC1', 'HQ']);
    expect(res.body.data[1]).toMatchObject({ vlan_count: 4, subnet_count: 5, asset_count: 7 });

    const p = await api.get('/api/sites?limit=1&offset=1');
    expect(p.body).toMatchObject({ total: 3, limit: 1, offset: 1 });
    expect(p.body.data[0].code).toBe('DC1');
    const past = await api.get('/api/sites?limit=1&offset=10');
    expect(past.body).toMatchObject({ total: 3, data: [] });
  });

  it('CRUD with normalised code, duplicate and FK protections', async () => {
    const c = await api.post('/api/sites').set(auth).send({ code: 'lab-1', name: 'Lab' });
    assertContract(c, '/api/sites', 'post');
    expect(c.body.code).toBe('LAB-1');
    const dup = await api.post('/api/sites').set(auth).send({ code: 'LAB-1', name: 'Again' });
    assertContract(dup, '/api/sites', 'post');
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('site code already exists');

    const dc1 = (await api.get('/api/sites?q=DC1')).body.data[0];
    const blocked = await api.delete(`/api/sites/${dc1.id}`).set(auth);
    assertContract(blocked, '/api/sites/{id}', 'delete');
    expect(blocked.status).toBe(409);

    const u = await api.patch(`/api/sites/${c.body.id}`).set(auth).send({ name: 'Lab 2', address: '' });
    assertContract(u, '/api/sites/{id}', 'patch');
    expect(u.body).toMatchObject({ name: 'Lab 2', address: null });
    expect((await api.delete(`/api/sites/${c.body.id}`).set(auth)).status).toBe(204);
  });

  it('treats LIKE wildcards literally in search', async () => {
    const res = await api.get('/api/sites?q=%25');
    expect(res.body.total).toBe(0);
  });
});

describe('vlans', () => {
  it('enforces VID range and per-site uniqueness', async () => {
    const hq = (await api.get('/api/sites?q=HQ')).body.data[0];
    const bad = await api.post('/api/vlans').set(auth).send({ site_id: hq.id, vid: 4095, name: 'X' });
    expect(bad.status).toBe(400);
    const dup = await api.post('/api/vlans').set(auth).send({ site_id: hq.id, vid: 100, name: 'DUP' });
    assertContract(dup, '/api/vlans', 'post');
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('VLAN ID already exists at this site');
    const ok = await api.post('/api/vlans').set(auth).send({ site_id: hq.id, vid: 300, name: 'CCTV' });
    assertContract(ok, '/api/vlans', 'post');
    expect(ok.body).toMatchObject({ site_code: 'HQ', vid: 300, subnet_count: 0 });
  });

  it('deleting a VLAN detaches its subnets instead of deleting them', async () => {
    const v = (await api.get('/api/vlans?q=GUEST')).body.data[0];
    expect(v.subnet_count).toBe(1);
    const d = await api.delete(`/api/vlans/${v.id}`).set(auth);
    assertContract(d, '/api/vlans/{id}', 'delete');
    const sn = (await api.get('/api/subnets?q=172.16.200')).body.data[0];
    expect(sn).toMatchObject({ vlan_id: null, used: 231 });
  });

  it('get / patch contract', async () => {
    const v = (await api.get('/api/vlans?limit=1')).body.data[0];
    const g = await api.get(`/api/vlans/${v.id}`);
    assertContract(g, '/api/vlans/{id}', 'get');
    const p = await api.patch(`/api/vlans/${v.id}`).set(auth).send({ description: 'edited' });
    assertContract(p, '/api/vlans/{id}', 'patch');
    expect(p.body.description).toBe('edited');
  });
});

describe('ip-addresses', () => {
  let subnet;
  beforeAll(async () => { subnet = (await api.get('/api/subnets?q=10.30.10.0')).body.data[0]; }); // /27

  it('registers addresses and enforces subnet membership in the database', async () => {
    const ok = await api.post('/api/ip-addresses').set(auth).send({ subnet_id: subnet.id, address: '10.30.10.20', hostname: 'printer' });
    assertContract(ok, '/api/ip-addresses', 'post');
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ address: '10.30.10.20', family: 4, status: 'assigned', subnet_cidr: '10.30.10.0/27' });

    for (const [address, why] of [['10.30.10.40', /outside/], ['10.30.10.0', /network or broadcast/], ['10.30.10.31', /network or broadcast/]]) {
      const res = await api.post('/api/ip-addresses').set(auth).send({ subnet_id: subnet.id, address });
      assertContract(res, '/api/ip-addresses', 'post');
      expect(res.status, address).toBe(422);
      expect(res.body.error).toMatch(why);
    }
    const dup = await api.post('/api/ip-addresses').set(auth).send({ subnet_id: subnet.id, address: '10.30.10.20' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('address is already allocated');
  });

  it('cannot move an address out of its subnet via PATCH', async () => {
    const ip = (await api.get(`/api/ip-addresses?subnet_id=${subnet.id}&q=10.30.10.20`)).body.data[0];
    const res = await api.patch(`/api/ip-addresses/${ip.id}`).set(auth).send({ address: '192.168.1.1' });
    assertContract(res, '/api/ip-addresses/{id}', 'patch');
    expect(res.status).toBe(422);
    const ok = await api.patch(`/api/ip-addresses/${ip.id}`).set(auth).send({ status: 'deprecated', hostname: null });
    expect(ok.body).toMatchObject({ status: 'deprecated', hostname: null });
  });

  it('filters by status, asset and search; orders by address numerically', async () => {
    const dhcp = await api.get('/api/ip-addresses?status=dhcp&limit=5');
    assertContract(dhcp, '/api/ip-addresses', 'get');
    expect(dhcp.body.total).toBe(310);
    expect(dhcp.body.data[0].address).toBe('10.20.100.100');
    const asset = (await api.get('/api/assets?q=DC1-SRV-001')).body.data[0];
    const byAsset = await api.get(`/api/ip-addresses?asset_id=${asset.id}`);
    expect(byAsset.body.data.map((i) => i.address)).toEqual(['10.10.10.11', '10.10.20.11', '10.10.30.11', 'fd00:10:20::11']);
    expect((await api.get('/api/ip-addresses?status=bogus')).status).toBe(400);
  });

  it('get / delete contract', async () => {
    const ip = (await api.get('/api/ip-addresses?limit=1')).body.data[0];
    assertContract(await api.get(`/api/ip-addresses/${ip.id}`), '/api/ip-addresses/{id}', 'get');
    const d = await api.delete(`/api/ip-addresses/${ip.id}`).set(auth);
    assertContract(d, '/api/ip-addresses/{id}', 'delete');
    expect(d.status).toBe(204);
    expect((await api.delete(`/api/ip-addresses/${ip.id}`).set(auth)).status).toBe(404);
  });
});

describe('assets', () => {
  it('lists with filters, addresses and warranty flag', async () => {
    const res = await api.get('/api/assets?type=router&status=in_service');
    assertContract(res, '/api/assets', 'get');
    expect(res.body.data.map((a) => a.asset_tag)).toEqual(['BR1-RTR-001', 'DC1-RTR-001', 'DC1-RTR-002', 'HQ-RTR-001']);
    const rtr = res.body.data.find((a) => a.asset_tag === 'DC1-RTR-001');
    expect(rtr.addresses.map((a) => a.address)).toEqual(['10.10.10.2', '10.255.0.2']);
    expect(rtr.warranty_expired).toBe(true); // 2026-02-14 < today
    const search = await api.get('/api/assets?q=rma%20%23demo');
    expect(search.body.data.map((a) => a.asset_tag)).toEqual(['BR1-AP-001']);
  });

  it('full lifecycle with validation', async () => {
    const site = (await api.get('/api/sites?q=HQ')).body.data[0];
    const body = { asset_tag: 'hq-srv-001', hostname: 'hq-nas1', type: 'server', vendor: 'Generic', model: 'NAS-4', serial: 'SN-T-1', site_id: site.id, purchased_on: '2025-01-01', warranty_until: '2028-01-01' };
    const c = await api.post('/api/assets').set(auth).send(body);
    assertContract(c, '/api/assets', 'post');
    expect(c.body).toMatchObject({ asset_tag: 'HQ-SRV-001', status: 'in_service', warranty_expired: false, addresses: [] });

    const dupSerial = await api.post('/api/assets').set(auth).send({ ...body, asset_tag: 'HQ-SRV-002' });
    expect(dupSerial.status).toBe(409);
    expect(dupSerial.body.error).toBe('serial number already exists');

    const badDates = await api.patch(`/api/assets/${c.body.id}`).set(auth).send({ warranty_until: '2024-01-01' });
    assertContract(badDates, '/api/assets/{id}', 'patch');
    expect(badDates.status).toBe(422);

    const ip = await api.post('/api/ip-addresses').set(auth).send({ subnet_id: (await api.get('/api/subnets?q=10.20.10.0')).body.data[0].id, address: '10.20.10.50', asset_id: c.body.id });
    const g = await api.get(`/api/assets/${c.body.id}`);
    assertContract(g, '/api/assets/{id}', 'get');
    expect(g.body.addresses).toEqual([{ id: ip.body.id, address: '10.20.10.50', interface: null, status: 'assigned' }]);

    const d = await api.delete(`/api/assets/${c.body.id}`).set(auth);
    assertContract(d, '/api/assets/{id}', 'delete');
    const orphan = await api.get(`/api/ip-addresses/${ip.body.id}`);
    expect(orphan.body).toMatchObject({ asset_id: null, address: '10.20.10.50' });
  });

  it('rejects bad enums, strict unknown fields and impossible dates', async () => {
    const site = (await api.get('/api/sites?q=HQ')).body.data[0];
    const base = { asset_tag: 'ZZZ-1', type: 'router', vendor: 'v', model: 'm', site_id: site.id };
    expect((await api.post('/api/assets').set(auth).send({ ...base, type: 'toaster' })).status).toBe(400);
    expect((await api.post('/api/assets').set(auth).send({ ...base, id: 5 })).status).toBe(400);
    const r = await api.post('/api/assets').set(auth).send({ ...base, purchased_on: '2025-13-01' });
    assertContract(r, '/api/assets', 'post');
    expect(r.status).toBe(400);
  });
});

describe('stats', () => {
  it('summarises the registry', async () => {
    const res = await api.get('/api/stats');
    assertContract(res, '/api/stats', 'get');
    expect(res.body.counts.sites).toBeGreaterThanOrEqual(3);
    expect(res.body.top_utilized_subnets[0].cidr).toBe('10.255.0.0/30'); // 2/2 used
    expect(res.body.top_utilized_subnets[0].utilization).toBe(100);
    expect(res.body.warranty_attention.some((a) => a.asset_tag === 'DC1-FW-001')).toBe(true);
  });
});
