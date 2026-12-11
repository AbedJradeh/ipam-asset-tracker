import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { toHttp, HttpError } from '../../src/lib/errors.js';
import { loadConfig } from '../../src/config.js';
import { authenticator, hashPassword, requireRoleForMethod, verifyPassword } from '../../src/lib/auth.js';
import { escapeLike } from '../../src/lib/crud.js';
import * as S from '../../src/lib/schemas.js';
import { withUtilization } from '../../src/routes/subnets.js';

describe('toHttp error mapping', () => {
  const pgErr = (code, extra = {}) => Object.assign(new Error('pg'), { code, ...extra });
  it.each([
    [pgErr('23505', { constraint: 'sites_code_key' }), 409, 'site code already exists'],
    [pgErr('23P01', { constraint: 'subnets_no_overlap' }), 409, 'subnet overlaps an existing subnet'],
    [pgErr('23503', { detail: 'Key (id)=(1) is still referenced from table "vlans".' }), 409, 'resource is still referenced by other records'],
    [pgErr('23503', { detail: 'Key (site_id)=(99) is not present in table "sites".' }), 422, 'referenced record does not exist'],
    [pgErr('23001', { detail: 'Key (id)=(1) is referenced from table "vlans".' }), 409, 'resource is still referenced by other records'],
    [pgErr('23514', { constraint: 'assets_warranty_after_purchase' }), 422, 'warranty_until must be on or after purchased_on'],
    [pgErr('57014'), 503, 'database query timed out'],
    [pgErr('XX000'), 500, 'internal server error'],
    [new Error('boom'), 500, 'internal server error'],
    [new HttpError(404, 'site not found'), 404, 'site not found'],
  ])('maps %#', (err, status, message) => {
    const r = toHttp(err);
    expect(r.status).toBe(status);
    expect(r.body.error).toBe(message);
  });
  it('maps zod errors to 400 with paths', () => {
    const r = toHttp(z.object({ a: z.number() }).safeParse({ a: 'x' }).error);
    expect(r.status).toBe(400);
    expect(r.body.details[0].path).toBe('a');
  });
  it('never leaks internal messages on 500', () => {
    expect(JSON.stringify(toHttp(new Error('password=hunter2')).body)).not.toContain('hunter2');
  });
});

describe('loadConfig', () => {
  const base = { DATABASE_URL: 'postgres://x' };
  it('requires DATABASE_URL', () => expect(() => loadConfig({ API_TOKEN: 'x' })).toThrow(/DATABASE_URL/));
  it('refuses AUTH_DISABLED and short tokens in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', AUTH_DISABLED: 'true' })).toThrow(/AUTH_DISABLED/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', API_TOKEN: 'short' })).toThrow(/24 characters/);
  });
  it('requires a token or explicit opt-out in development', () => {
    expect(() => loadConfig(base)).toThrow(/API_TOKEN/);
    expect(loadConfig({ ...base, AUTH_DISABLED: 'true' }).authDisabled).toBe(true);
  });
  it('accepts a valid production config', () => {
    const c = loadConfig({ ...base, NODE_ENV: 'production', API_TOKEN: 'a'.repeat(32), PORT: '8080' });
    expect(c.port).toBe(8080);
  });
});

describe('role guard', () => {
  const run = (mw, method, user) => {
    const next = vi.fn();
    mw({ method, user }, { set: vi.fn() }, next);
    return next.mock.calls[0][0];
  };
  const mw = requireRoleForMethod();
  it('lets anonymous reads through by default', () => expect(run(mw, 'GET', null)).toBeUndefined());
  it('401 for anonymous writes, 403 for viewers, passes editors', () => {
    expect(run(mw, 'POST', null).status).toBe(401);
    expect(run(mw, 'DELETE', { role: 'viewer' }).status).toBe(403);
    expect(run(mw, 'PATCH', { role: 'editor' })).toBeUndefined();
  });
  it('readsRequireAuth closes anonymous reads', () => {
    expect(run(requireRoleForMethod({ readsRequireAuth: true }), 'GET', null).status).toBe(401);
    expect(run(requireRoleForMethod({ readsRequireAuth: true }), 'GET', { role: 'viewer' })).toBeUndefined();
  });
});

describe('legacy service token', () => {
  const run = async (opts, header) => {
    const next = vi.fn();
    const req = { get: () => header };
    await authenticator({ query: vi.fn() }, opts)(req, { set: vi.fn() }, next);
    return { err: next.mock.calls[0][0], user: req.user };
  };
  it('maps the right token to an admin service identity', async () => {
    expect((await run({ token: 'secret-token' }, 'Bearer secret-token')).user).toMatchObject({ role: 'admin', service: true });
  });
  it('rejects a wrong or malformed credential, and fails closed with no token configured', async () => {
    expect((await run({ token: 'secret-token' }, 'Bearer nope')).err.status).toBe(401);
    expect((await run({ token: 'secret-token' }, 'Basic secret-token')).err.status).toBe(401);
    expect((await run({ token: '' }, 'Bearer x')).err.status).toBe(401);
  });
  it('no header is anonymous, not an error', async () => {
    const r = await run({ token: 'secret-token' }, undefined);
    expect(r.err).toBeUndefined();
    expect(r.user).toBeNull();
  });
});

describe('password hashing', () => {
  it('round-trips, salts, and rejects wrong or tampered input', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(await hashPassword('correct horse battery')).not.toBe(h);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('correct horse batterY', h)).toBe(false);
    expect(await verifyPassword('x', h.replace('$32768$', '$1048577$'))).toBe(false); // cost bound
    expect(await verifyPassword('x', 'plain')).toBe(false);
  });
});

describe('schemas', () => {
  it('normalises site code and rejects unknown fields', () => {
    expect(S.site.create.parse({ code: 'dc-2', name: 'X' }).code).toBe('DC-2');
    expect(() => S.site.create.parse({ code: 'DC2', name: 'X', admin: true })).toThrow();
  });
  it('rejects CIDRs with host bits and invalid hosts', () => {
    expect(() => S.subnet.create.parse({ site_id: 1, cidr: '10.0.0.1/24' })).toThrow(/host bits/);
    expect(() => S.ipAddress.create.parse({ subnet_id: 1, address: '10.0.0.300' })).toThrow();
  });
  it('rejects impossible calendar dates', () => {
    expect(() => S.asset.create.parse({ asset_tag: 'AAA', type: 'router', vendor: 'v', model: 'm', site_id: 1, purchased_on: '2024-02-30' })).toThrow();
  });
  it('bounds list paging', () => {
    expect(() => S.listQuery.sites.parse({ limit: '501' })).toThrow();
    expect(S.listQuery.sites.parse({})).toEqual({ limit: 100, offset: 0 });
  });
  it('escapes LIKE wildcards', () => expect(escapeLike('50%_a\\')).toBe('50\\%\\_a\\\\'));
});

describe('withUtilization', () => {
  it('computes percentage and string usable count', () => {
    expect(withUtilization({ cidr: '10.0.0.0/24', used: 127 })).toMatchObject({ usable: '254', utilization: 50 });
    expect(withUtilization({ cidr: 'fd00::/64', used: 2 })).toMatchObject({ usable: '18446744073709551615', utilization: 0 });
  });
});

describe('login throttle', () => {
  it('blocks an address at the limit, expires with the window, and stays bounded', async () => {
    const { createLoginThrottle } = await import('../../src/lib/loginThrottle.js');
    let t = 0;
    const th = createLoginThrottle({ maxFailures: 3, windowMs: 1000, maxKeys: 2, now: () => t });
    th.fail('a'); th.fail('a');
    expect(th.retryAfter('a')).toBe(0);
    th.fail('a');
    expect(th.retryAfter('a')).toBe(1);
    t = 1000;
    expect(th.retryAfter('a')).toBe(0); // window over
    th.fail('b'); th.fail('c'); th.fail('d');
    expect(th.size).toBeLessThanOrEqual(2);
  });
});
