// CSV export/import and global search, end to end through the HTTP layer.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { setup, auth, assertContract } from '../helpers.js';
import { parseCsv } from '../../src/lib/csv.js';

const PW = 'long-enough-password-1';
let ctx, api;
beforeAll(async () => {
  ctx = await setup();
  api = request(ctx.app);
  for (const [username, role] of [['viewy', 'viewer'], ['eddy', 'editor']]) {
    expect((await api.post('/api/users').set(auth).send({ username, password: PW, role })).status).toBe(201);
  }
});
afterAll(() => ctx.close());

const importCsv = (csv, q = '') => api.post(`/api/assets/import${q}`).set(auth).set('Content-Type', 'text/csv').send(csv);
const PATH = '/api/assets/import';

describe('CSV export', () => {
  it('exports filtered assets with a dated filename and the import header', async () => {
    const res = await api.get('/api/assets/export.csv?type=router');
    assertContract(res, '/api/assets/export.csv', 'get');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="?assets-\d{4}-\d{2}-\d{2}\.csv"?$/);
    const rows = parseCsv(res.text);
    expect(rows[0]).toEqual(['asset_tag', 'hostname', 'type', 'status', 'vendor', 'model', 'serial', 'site_code', 'purchased_on', 'warranty_until', 'notes']);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.slice(1).every((r) => r[2] === 'router')).toBe(true);
  });
  it('exports every resource that has an export route, ignoring paging params', async () => {
    for (const r of ['sites', 'vlans', 'ip-addresses']) {
      const res = await api.get(`/api/${r}/export.csv?limit=1&offset=0`);
      assertContract(res, `/api/${r}/export.csv`, 'get');
      expect(parseCsv(res.text).length - 1).toBe((await api.get(`/api/${r}?limit=500`)).body.total);
    }
  });
  it('validates filters like the list does', async () => {
    const res = await api.get('/api/assets/export.csv?type=toaster');
    assertContract(res, '/api/assets/export.csv', 'get');
    expect(res.status).toBe(400);
  });
});

describe('CSV import', () => {
  it('round-trips the export unchanged, then applies an edit and a new row with audit entries', async () => {
    const exported = (await api.get('/api/assets/export.csv')).text;
    const same = await importCsv(exported);
    assertContract(same, PATH, 'post');
    expect(same.body).toMatchObject({ created: 0, updated: 0, dry_run: false });
    expect(same.body.unchanged).toBe(parseCsv(exported).length - 1);

    const head = 'asset_tag,type,vendor,model,site_code,notes';
    const csv = `${head}\nDC1-RTR-001,router,MikroTik,CCR2216,DC1,=HYPERLINK("x")\nlab-new-01,server,Dell,R650,HQ,\n`;
    const dry = await importCsv(csv, '?dry_run=true');
    assertContract(dry, PATH, 'post');
    expect(dry.body).toEqual({ created: 1, updated: 1, unchanged: 0, dry_run: true });
    expect((await api.get('/api/assets?q=LAB-NEW-01')).body.total).toBe(0); // dry run wrote nothing

    const res = await importCsv(csv);
    expect(res.body).toEqual({ created: 1, updated: 1, unchanged: 0, dry_run: false });
    const rtr = (await api.get('/api/assets?q=DC1-RTR-001')).body.data[0];
    expect(rtr).toMatchObject({ model: 'CCR2216', notes: '=HYPERLINK("x")', hostname: 'dc1-core-rtr1' }); // omitted column kept
    const audit = (await api.get('/api/audit?entity=asset&limit=5').set(auth)).body.data;
    expect(audit.slice(0, 2).map((a) => a.action).sort()).toEqual(['create', 'update']);
    const upd = audit.find((a) => a.action === 'update');
    expect(upd.before.model).toBe('CCR2004-16G-2S+');
    expect(upd.after).not.toHaveProperty('addresses');

    // Re-export defuses the stored formula for spreadsheet users.
    const again = (await api.get('/api/assets/export.csv?q=DC1-RTR-001')).text;
    expect(again).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it('returns 422 with every bad row and writes nothing', async () => {
    const before = (await api.get('/api/assets')).body.total;
    const res = await importCsv('asset_tag,type,vendor,model,site_code\nOK-0001,switch,V,M,HQ\nx,switch,V,M,HQ\nOK-0002,switch,V,M,ZZ\n');
    assertContract(res, PATH, 'post');
    expect(res.status).toBe(422);
    expect(res.body.errors.map((e) => e.row)).toEqual([3, 4]);
    expect((await api.get('/api/assets')).body.total).toBe(before);
  });

  it('rejects bad headers (400), JSON bodies (415), viewers (403) and cookie writes without the CSRF header', async () => {
    const bad = await importCsv('asset_tag,colour\n');
    assertContract(bad, PATH, 'post');
    expect(bad.status).toBe(400);
    const json = await api.post(PATH).set(auth).send({ a: 1 });
    assertContract(json, PATH, 'post');
    expect(json.status).toBe(415);

    const viewer = (await api.post('/api/auth/login').send({ username: 'viewy', password: PW })).body.token;
    const denied = await api.post(PATH).set('Authorization', `Bearer ${viewer}`).set('Content-Type', 'text/csv').send('asset_tag\n');
    assertContract(denied, PATH, 'post');
    expect(denied.status).toBe(403);

    const login = await api.post('/api/auth/login').send({ username: 'eddy', password: PW, session: 'cookie' });
    const cookie = login.headers['set-cookie'].find((c) => c.startsWith('ipam_session=')).split(';')[0];
    const csrf = await api.post(PATH).set('Cookie', cookie).set('Content-Type', 'text/csv').send('asset_tag,type,vendor,model,site_code\n');
    expect(csrf.status).toBe(403);
    const ok = await api.post(PATH).set('Cookie', cookie).set('X-Requested-With', 'ipam').set('Content-Type', 'text/csv')
      .send('asset_tag,type,vendor,model,site_code\nCK-0001,ups,APC,SMT1500,HQ\n');
    expect(ok.body).toMatchObject({ created: 1 });
    const audit = (await api.get('/api/audit?entity=asset&limit=1').set(auth)).body.data[0];
    expect(audit.actor).toBe('eddy');
  });
});

describe('global search', () => {
  it('finds assets, sites and the subnet containing an IP literal', async () => {
    const res = await api.get('/api/search?q=10.10.10.77');
    assertContract(res, '/api/search', 'get');
    expect(res.body.results).toContainEqual(expect.objectContaining({ kind: 'subnet', label: '10.10.10.0/24' }));

    const tag = await api.get('/api/search?q=rtr-001');
    expect(tag.body.results).toContainEqual(expect.objectContaining({ kind: 'asset', label: 'DC1-RTR-001', href: '#/assets?q=DC1-RTR-001' }));
    const site = await api.get('/api/search?q=dc1');
    expect(site.body.results.some((r) => r.kind === 'site' && r.label === 'DC1')).toBe(true);
    expect(site.body.results.filter((r) => r.kind === 'asset').length).toBeLessThanOrEqual(8);
  });
  it('treats LIKE wildcards literally and validates q', async () => {
    expect((await api.get('/api/search?q=%25%25')).body.results).toEqual([]);
    const short = await api.get('/api/search?q=a');
    assertContract(short, '/api/search', 'get');
    expect(short.status).toBe(400);
  });
});
