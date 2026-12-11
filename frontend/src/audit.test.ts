import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { request, tokenStore, actorStore } from './api';
import { changes } from './views/Audit';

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

type Call = [string, RequestInit & { headers: Record<string, string> }];
const headersOf = (f: ReturnType<typeof vi.fn>, i: number) => (f.mock.calls[i] as unknown as Call)[1].headers;

describe('operator reads and actor header', () => {
  it('sends the token on audit/health GETs but not ordinary GETs; X-Actor on writes only', async () => {
    tokenStore.set('secret-token');
    actorStore.set('jdoe');
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', f);
    await request('GET', '/api/audit?limit=50');
    await request('GET', '/health');
    await request('GET', '/api/sites');
    await request('PATCH', '/api/sites/1', { name: 'x' });
    expect(headersOf(f, 0).Authorization).toBe('Bearer secret-token');
    expect(headersOf(f, 1).Authorization).toBe('Bearer secret-token');
    expect(headersOf(f, 2).Authorization).toBeUndefined();
    expect(headersOf(f, 2)['X-Actor']).toBeUndefined();
    expect(headersOf(f, 3)['X-Actor']).toBe('jdoe');
  });

  it('actorStore keeps only what the API accepts', () => {
    actorStore.set('  ján\u0000 ops  ');
    expect(actorStore.get()).toBe('jn ops');
    actorStore.set('x'.repeat(80));
    expect(actorStore.get()).toHaveLength(64);
    actorStore.set('   ');
    expect(actorStore.get()).toBe('');
  });
});

describe('changes', () => {
  it('summarises create, update and delete without timestamps', () => {
    expect(changes({ before: null, after: { id: 1, code: 'A', note: null, created_at: 't' } })).toBe('code=A');
    expect(changes({ before: { name: 'a', updated_at: '1' }, after: { name: 'b', updated_at: '2' } })).toBe('name: a → b');
    expect(changes({ before: { id: 3, name: 'b' }, after: null })).toBe('name=b');
    expect(changes({ before: { tags: ['x'] }, after: { tags: null } })).toBe('tags: ["x"] → ∅');
  });
});
