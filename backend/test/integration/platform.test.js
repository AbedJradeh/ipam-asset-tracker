// Cross-cutting: health probes, auth, docs, error handling, migrations and OpenAPI coverage.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { setup, auth, assertContract, TOKEN } from '../helpers.js';
import { openapiSpec } from '../../src/app.js';
import { migrate, listMigrations } from '../../src/db/migrate.js';

let ctx, api;
beforeAll(async () => { ctx = await setup(); api = request(ctx.app); });
afterAll(() => ctx.close());

describe('health', () => {
  it('anonymous readiness returns status only (no fingerprinting detail)', async () => {
    const res = await api.get('/health');
    assertContract(res, '/health', 'get');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ status: 'ok', version: 'test', database: { status: 'ok' } });
  });

  it('token holders get process, pool and migration detail; a wrong token gets the anonymous body', async () => {
    const res = await api.get('/health').set(auth);
    assertContract(res, '/health', 'get');
    expect(res.body).toMatchObject({ status: 'ok', database: { status: 'ok', pending_migrations: [] }, process: { status: 'ok' } });
    const wrong = await api.get('/health').set('Authorization', 'Bearer nope');
    expect(wrong.status).toBe(200);
    expect(wrong.body.process).toBeUndefined();
  });

  it('liveness never touches the database', async () => {
    const res = await api.get('/health/live');
    assertContract(res, '/health/live', 'get');
    expect(res.status).toBe(200);
  });

  it('reports 503 when migrations are pending', async () => {
    await ctx.db.query("DELETE FROM schema_migrations WHERE version = '001'");
    const anon = await api.get('/health');
    expect(anon.status).toBe(503);
    expect(anon.body.database).toEqual({ status: 'migrations_pending' });
    const res = await api.get('/health').set(auth);
    assertContract(res, '/health', 'get');
    expect(res.status).toBe(503);
    expect(res.body.database).toMatchObject({ status: 'migrations_pending', pending_migrations: ['001_init.sql'] });
    await ctx.db.query("INSERT INTO schema_migrations (version, file) VALUES ('001', '001_init.sql')");
  });

  it('reports 503 when the database is unreachable', async () => {
    const isolated = await setup({ withSeed: false });
    await isolated.db.close();
    const res = await request(isolated.app).get('/health');
    assertContract(res, '/health', 'get');
    expect(res.status).toBe(503);
    expect(res.body.database.status).toBe('unreachable');
  });
});

describe('migrations', () => {
  it('are idempotent', async () => {
    expect(await migrate(ctx.db)).toEqual([]);
    expect((await listMigrations()).map((m) => m.file)).toContain('001_init.sql');
  });
});

describe('auth', () => {
  it('rejects writes without a valid bearer token', async () => {
    for (const headers of [{}, { Authorization: 'Bearer wrong' }, { Authorization: `Basic ${TOKEN}` }]) {
      const res = await api.post('/api/sites').set(headers).send({ code: 'NOPE', name: 'x' });
      assertContract(res, '/api/sites', 'post');
      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toMatch(/Bearer/);
    }
    expect((await api.delete('/api/sites/1')).status).toBe(401);
  });
  it('allows reads anonymously', async () => {
    expect((await api.get('/api/assets')).status).toBe(200);
  });
});

describe('docs', () => {
  it('serves Swagger UI and the raw spec', async () => {
    const ui = await api.get('/api/docs/');
    expect(ui.status).toBe(200);
    expect(ui.text).toMatch(/swagger-ui/i);
    const spec = await api.get('/api/openapi.json');
    expect(spec.body.openapi).toBe('3.1.0');
    expect(spec.body.info.version).toBe('test');
  });
});

describe('error handling', () => {
  it('malformed JSON is a 400 with a clean message', async () => {
    const res = await api.post('/api/sites').set(auth).set('Content-Type', 'application/json').send('{"code":');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('malformed JSON body');
  });
  it('oversized bodies are 413', async () => {
    const res = await api.post('/api/sites').set(auth).send({ code: 'BIG', name: 'x'.repeat(200_000) });
    expect(res.status).toBe(413);
  });
  it('non-numeric ids are 400, unknown routes are JSON 404', async () => {
    expect((await api.get('/api/sites/abc')).status).toBe(400);
    expect((await api.get('/api/sites/1;DROP TABLE sites')).status).toBe(400);
    const nf = await api.get('/api/nope');
    expect(nf.status).toBe(404);
    expect(nf.body.error).toMatch(/no route/);
  });
  it('empty PATCH is a 400', async () => {
    const res = await api.patch('/api/sites/1').set(auth).send({});
    assertContract(res, '/api/sites/{id}', 'patch');
    expect(res.status).toBe(400);
  });
  it('sets security headers and hides the framework', async () => {
    const res = await api.get('/api/sites');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('OpenAPI coverage', () => {
  // Every documented operation must be routed (not fall through to the JSON 404 handler).
  it('every documented operation is implemented', async () => {
    const missing = [];
    for (const [path, ops] of Object.entries(openapiSpec.paths)) {
      for (const method of Object.keys(ops).filter((m) => ['get', 'post', 'patch', 'delete'].includes(m))) {
        const url = path.replace('{id}', '1');
        const res = await api[method](url).set(auth).send(method === 'get' || method === 'delete' ? undefined : {});
        if (res.status === 404 && /no route/.test(res.body?.error ?? '')) missing.push(`${method.toUpperCase()} ${path}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
