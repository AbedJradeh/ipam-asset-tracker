// Prometheus exporter: token gate, bounded route labels, subnet utilization from real rows, DB-outage behaviour.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { setup, auth } from '../helpers.js';

const METRICS_TOKEN = 'metrics-token-0123456789abcdef';
const scrape = (api) => api.get('/metrics').set('Authorization', `Bearer ${METRICS_TOKEN}`);
const sample = (text, name, labels = '') => {
  const line = text.split('\n').find((l) => l.startsWith(`${name}${labels}`) && !l.startsWith('#'));
  return line === undefined ? undefined : Number(line.split(' ').pop());
};

let ctx, api;
beforeAll(async () => { ctx = await setup({ config: { metricsToken: METRICS_TOKEN } }); api = request(ctx.app); });
afterAll(() => ctx.close());

describe('/metrics', () => {
  it('rejects a missing or wrong token, and the API token is not a metrics token', async () => {
    expect((await api.get('/metrics')).status).toBe(401);
    expect((await api.get('/metrics').set('Authorization', 'Bearer wrong')).status).toBe(401);
    expect((await api.get('/metrics').set(auth)).status).toBe(401);
  });

  it('exports subnet utilization that matches the allocations in the database', async () => {
    const { rows: [s] } = await ctx.db.query(`SELECT t.id, t.cidr::text AS cidr, st.code AS site FROM subnets t
      JOIN sites st ON st.id = t.site_id ORDER BY t.id LIMIT 1`);
    const labels = `{subnet="${s.cidr}",site="${s.site}"}`;
    const before = await scrape(api);
    expect(before.status).toBe(200);
    expect(before.headers['content-type']).toMatch(/^text\/plain/);
    const free0 = sample(before.text, 'ipam_subnet_free_addresses', labels);
    expect(free0).toBeGreaterThan(0);

    const alloc = await api.post(`/api/subnets/${s.id}/allocate`).set(auth).send({ hostname: 'metrics-probe' });
    expect(alloc.status).toBe(201);
    const after = (await scrape(api)).text;
    expect(sample(after, 'ipam_subnet_free_addresses', labels)).toBe(free0 - 1);
    const ratio = sample(after, 'ipam_subnet_utilization_ratio', labels);
    expect(ratio).toBeGreaterThan(0);
    expect(ratio).toBeLessThanOrEqual(1);
    expect(sample(after, 'ipam_db_up')).toBe(1);
    expect(sample(after, 'ipam_build_info', '{version="test"}')).toBe(1);
  });

  it('labels latency by route template, so ids never become label values', async () => {
    await api.get('/api/subnets/1');
    await api.get('/api/subnets/2');
    await api.get('/no/such/route');
    const text = (await scrape(api)).text;
    expect(text).toContain('route="/api/subnets/:id"');
    expect(text).not.toMatch(/route="\/api\/subnets\/\d+"/);
    expect(text).toContain('route="unmatched"');
    expect(text).not.toContain('route="/metrics"');
  });

  it('a DB failure flips ipam_db_up to 0 but the scrape still succeeds', async () => {
    const real = ctx.db.query;
    ctx.db.query = async () => { throw new Error('connection refused'); };
    try {
      const res = await scrape(api);
      expect(res.status).toBe(200);
      expect(sample(res.text, 'ipam_db_up')).toBe(0);
    } finally {
      ctx.db.query = real;
    }
  });

  it('is absent (404) when no metrics token is configured', async () => {
    const off = await setup({ withSeed: false });
    try {
      expect((await request(off.app).get('/metrics')).status).toBe(404);
    } finally {
      await off.close();
    }
  });
});
