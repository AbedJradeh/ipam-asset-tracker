import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { qs, diff, request, ApiError, tokenStore, actorStore, authApi, hasRole, AUTH_EVENT, authEvents, csvApi } from './api';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

const reply = (status: number, body?: unknown) =>
  vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));

describe('qs', () => {
  it('drops empty values and encodes the rest', () => {
    expect(qs({ a: 1, b: '', c: null, d: undefined, q: 'a b&c' })).toBe('?a=1&q=a+b%26c');
    expect(qs({})).toBe('');
  });
});

describe('diff', () => {
  it('returns only changed fields, treating missing as null', () => {
    expect(diff({ name: 'a', address: null }, { name: 'a', address: null })).toEqual({});
    expect(diff({ name: 'a' }, { name: 'b', address: null })).toEqual({ name: 'b' });
    expect(diff({ name: 'a', address: 'x' }, { name: 'a', address: null })).toEqual({ address: null });
  });
});

describe('request', () => {
  it('sends the token on writes only', async () => {
    tokenStore.set('  secret-token ');
    const f = reply(200, { ok: 1 });
    vi.stubGlobal('fetch', f);
    await request('GET', '/api/sites');
    await request('POST', '/api/sites', { code: 'X' });
    expect((f.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }])[1].headers.Authorization).toBeUndefined();
    expect((f.mock.calls[1] as unknown as [string, RequestInit & { headers: Record<string, string> }])[1].headers.Authorization).toBe('Bearer secret-token');
    expect((f.mock.calls[1] as unknown as [string, RequestInit])[1].body).toBe('{"code":"X"}');
  });

  it('maps API errors with validation details', async () => {
    vi.stubGlobal('fetch', reply(400, { error: 'validation failed', details: [{ path: 'vid', message: 'too big' }] }));
    const err = (await request('POST', '/api/vlans', {}).catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.summary).toBe('validation failed: vid: too big');
  });

  it('handles 204, non-JSON errors and network failure', async () => {
    vi.stubGlobal('fetch', reply(204));
    await expect(request('DELETE', '/api/sites/1')).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>bad gateway</html>', { status: 502 })));
    await expect(request('GET', '/api/sites')).rejects.toMatchObject({ status: 502, message: 'HTTP 502' });
    vi.stubGlobal('fetch', reply(401));
    await expect(request('POST', '/api/sites', {})).rejects.toMatchObject({ message: 'unauthorized: sign in or set a valid API token' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(request('GET', '/api/sites')).rejects.toMatchObject({ status: 0 });
  });

  it('clears the token when set to blank', () => {
    tokenStore.set('abc');
    tokenStore.set('   ');
    expect(tokenStore.get()).toBe('');
  });
});

describe('sessions', () => {
  type Call = [string, RequestInit & { headers: Record<string, string> }];
  const hdr = (f: ReturnType<typeof vi.fn>, i: number) => (f.mock.calls[i] as unknown as Call)[1].headers;

  it('sends a session token on reads and drops X-Actor (the username is the verified actor)', async () => {
    tokenStore.set('ipam_s_abc');
    actorStore.set('spoof');
    const f = reply(200, {});
    vi.stubGlobal('fetch', f);
    await request('GET', '/api/sites');
    await request('POST', '/api/sites', {});
    expect(hdr(f, 0).Authorization).toBe('Bearer ipam_s_abc');
    expect(hdr(f, 1)['X-Actor']).toBeUndefined();
  });

  it('retries a 401 public read once with the legacy token (READS_REQUIRE_AUTH)', async () => {
    tokenStore.set('legacy-token');
    const f = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(new Response('{}', { status: 200 })).mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', f);
    await request('GET', '/api/sites');
    expect(f).toHaveBeenCalledTimes(2);
    expect(hdr(f, 0).Authorization).toBeUndefined();
    expect(hdr(f, 1).Authorization).toBe('Bearer legacy-token');
    // reads are now known to need the token: the next one sends it up front (one request, not two)
    await request('GET', '/api/vlans');
    expect(f).toHaveBeenCalledTimes(3);
    expect(hdr(f, 2).Authorization).toBe('Bearer legacy-token');
    // a new credential resets that knowledge
    tokenStore.set('other-token');
    const g = reply(200, {});
    vi.stubGlobal('fetch', g);
    await request('GET', '/api/sites');
    expect(hdr(g, 0).Authorization).toBeUndefined();
  });

  it('sends the CSRF header and same-origin credentials on every request', async () => {
    const f = reply(201, {});
    vi.stubGlobal('fetch', f);
    await request('POST', '/api/sites', {});
    expect(hdr(f, 0)['X-Requested-With']).toBe('ipam');
    expect((f.mock.calls[0] as unknown as Call)[1].credentials).toBe('same-origin');
  });

  it('announces a server-ended cookie session, except on quiet calls', async () => {
    const seen = vi.fn();
    authEvents.addEventListener(AUTH_EVENT, seen);
    const expired = () => vi.fn(async () => new Response('[]', { status: 200, headers: { 'X-Session': 'expired' } }));
    vi.stubGlobal('fetch', expired());
    await request('GET', '/api/sites');
    expect(seen).toHaveBeenCalledTimes(1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'authentication required' }), { status: 401, headers: { 'X-Session': 'expired' } })));
    await expect(authApi.me()).resolves.toBeNull();
    expect(seen).toHaveBeenCalledTimes(1); // me() is quiet: no AUTH_EVENT -> me() loop
    authEvents.removeEventListener(AUTH_EVENT, seen);
  });

  it('drops a dead session and announces it; keeps a legacy token', async () => {
    const seen = vi.fn();
    authEvents.addEventListener(AUTH_EVENT, seen);
    tokenStore.set('ipam_s_dead');
    vi.stubGlobal('fetch', reply(401, { error: 'session expired or revoked: sign in again' }));
    await expect(request('GET', '/api/sites')).rejects.toMatchObject({ status: 401 });
    expect(tokenStore.get()).toBe('');
    expect(seen).toHaveBeenCalledTimes(1);
    tokenStore.set('legacy-token');
    await expect(request('POST', '/api/sites', {})).rejects.toMatchObject({ status: 401 });
    expect(tokenStore.get()).toBe('legacy-token');
    authEvents.removeEventListener(AUTH_EVENT, seen);
  });

  it('login asks for a cookie session, never sends a stale token and keeps nothing in storage', async () => {
    tokenStore.set('ipam_s_stale');
    const f = reply(200, { expires_at: 'x', user: { id: 1, username: 'jdoe', role: 'editor' } });
    vi.stubGlobal('fetch', f);
    const me = await authApi.login('jdoe', 'pw');
    expect(hdr(f, 0).Authorization).toBeUndefined();
    expect(JSON.parse(String((f.mock.calls[0] as unknown as Call)[1].body))).toEqual({ username: 'jdoe', password: 'pw', session: 'cookie' });
    expect(tokenStore.get()).toBe('');
    expect(me).toEqual({ id: 1, username: 'jdoe', role: 'editor', service: false });
    expect(hasRole(me, 'editor')).toBe(true);
    expect(hasRole(me, 'admin')).toBe(false);
    expect(hasRole(null, 'viewer')).toBe(false);
  });

  it('logout ends a cookie session server-side but only forgets a shared token', async () => {
    const f = reply(204);
    vi.stubGlobal('fetch', f);
    await authApi.logout(); // cookie session: nothing stored
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe('/api/auth/logout');
    tokenStore.set('legacy-token');
    await authApi.logout();
    expect(f).toHaveBeenCalledTimes(1);
    expect(tokenStore.get()).toBe('');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    tokenStore.set('ipam_s_old');
    await expect(authApi.logout()).resolves.toBeUndefined(); // offline sign-out still clears local state
    expect(tokenStore.get()).toBe('');
  });
});

describe('csvApi', () => {
  it('posts a CSV file body untouched with its own content type, never JSON-encoded', async () => {
    const fetchMock = reply(200, { created: 1, updated: 0, unchanged: 0, dry_run: true });
    vi.stubGlobal('fetch', fetchMock);
    const file = new Blob(['asset_tag,type\nA-1,router\n'], { type: 'text/csv' });
    const r = await csvApi.importAssets(file, true);
    expect(r.created).toBe(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/assets/import?dry_run=true');
    expect(init.body).toBe(file);
    expect(new Headers(init.headers).get('Content-Type')).toBe('text/csv');
  });

  it('labels an untyped file as text/csv so the server parser accepts it', async () => {
    const fetchMock = reply(200, { created: 0, updated: 0, unchanged: 0, dry_run: false });
    vi.stubGlobal('fetch', fetchMock);
    await csvApi.importAssets(new Blob(['x']), false);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/assets/import');
    expect(new Headers(init.headers).get('Content-Type')).toBe('text/csv');
  });

  it('maps per-row import errors into ApiError details', async () => {
    vi.stubGlobal('fetch', reply(422, { error: 'CSV has invalid rows', errors: [{ row: 3, error: 'unknown site_code' }] }));
    const err = await csvApi.importAssets(new Blob(['x'], { type: 'text/csv' }), true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).details).toEqual([{ path: 'row 3', message: 'unknown site_code' }]);
    expect((err as ApiError).summary).toContain('row 3: unknown site_code');
  });

  it('returns a blob response as a Blob when asked', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('code,name\r\nHQ,Head\r\n', { status: 200, headers: { 'Content-Type': 'text/csv' } })));
    const b = await request<Blob>('GET', '/api/sites/export.csv', undefined, { blob: true });
    expect(await b.text()).toBe('code,name\r\nHQ,Head\r\n');
  });

  it('search encodes the query and passes the abort signal', async () => {
    const fetchMock = reply(200, { q: '10.0.0.1', results: [] });
    vi.stubGlobal('fetch', fetchMock);
    const ctl = new AbortController();
    await csvApi.search('10.0.0.1 &x', ctl.signal);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/search?q=10.0.0.1+%26x');
    expect(init.signal).toBe(ctl.signal);
  });
});
