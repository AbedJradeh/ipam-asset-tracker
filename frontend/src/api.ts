const TOKEN_KEY = 'ipam.apiToken';
const ACTOR_KEY = 'ipam.actor';
/**
 * Account sign-in uses the server's httpOnly `ipam_session` cookie: the token never reaches script, so XSS cannot
 * steal it. localStorage only holds the legacy shared API_TOKEN, or (from older builds) a bearer session token
 * that keeps working until it expires or is signed out.
 */
export const SESSION_PREFIX = 'ipam_s_';
export const AUTH_EVENT = 'ipam:auth';
/** Fires AUTH_EVENT whenever the stored credential changes (sign-in, sign-out, dead session). */
export const authEvents = new EventTarget();
const isSession = (t: string) => t.startsWith(SESSION_PREFIX);
// GET paths whose data is operator-only (client IPs, process detail): the token is sent on these too.
const OPERATOR_READS = ['/health', '/api/audit', '/api/auth', '/api/users'];
// Set once a public read needed the token (READS_REQUIRE_AUTH=true): later reads send it eagerly, saving the
// 401 round trip. Reset whenever the stored credential changes.
let readsNeedToken = false;
const isOperatorRead = (path: string) => OPERATOR_READS.some((p) => path === p || path.startsWith(`${p}?`) || path.startsWith(`${p}/`));

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: { path: string; message: string }[]) {
    super(message);
    this.name = 'ApiError';
  }
  /** One human-readable line, including per-field validation messages. */
  get summary(): string {
    if (!this.details?.length) return this.message;
    return `${this.message}: ${this.details.map((d) => (d.path ? `${d.path}: ${d.message}` : d.message)).join('; ')}`;
  }
}

export const tokenStore = {
  get: (): string => {
    try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; }
  },
  set: (value: string): void => {
    readsNeedToken = false;
    try {
      if (value.trim()) localStorage.setItem(TOKEN_KEY, value.trim());
      else localStorage.removeItem(TOKEN_KEY);
    } catch { /* storage disabled: token lives for this page only */ }
  },
};

/** Operator name recorded in the audit log (X-Actor). Printable ASCII, max 64, as the API enforces. */
export const actorStore = {
  get: (): string => {
    try { return localStorage.getItem(ACTOR_KEY) ?? ''; } catch { return ''; }
  },
  set: (value: string): void => {
    const v = value.trim().replace(/[^\x20-\x7E]/g, '').slice(0, 64);
    try {
      if (v) localStorage.setItem(ACTOR_KEY, v);
      else localStorage.removeItem(ACTOR_KEY);
    } catch { /* storage disabled */ }
  },
};

/** Builds a query string, dropping empty values so the API applies its own defaults. */
export function qs(params: Record<string, string | number | null | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/**
 * anonymous: never send the stored token. quiet: do not announce a server-reported session expiry (used by me()).
 * blob: return the raw body as a Blob (CSV downloads). A Blob request body is sent as-is with its own type.
 */
export interface RequestOptions { signal?: AbortSignal; anonymous?: boolean; quiet?: boolean; blob?: boolean }
const announceAuthChange = () => authEvents.dispatchEvent(new Event(AUTH_EVENT));

export async function request<T>(method: Method, path: string, body?: unknown, opts: RequestOptions | AbortSignal = {}): Promise<T> {
  const { signal, anonymous = false, quiet = false, blob = false } = opts instanceof AbortSignal ? { signal: opts } : opts;
  const raw = body instanceof Blob;
  const token = anonymous ? '' : tokenStore.get();
  // A signed-in session rides on every request (its role decides what reads return when the server
  // closes anonymous reads). The legacy shared token rides only on writes and operator reads; a public
  // read that comes back 401 (READS_REQUIRE_AUTH=true) is retried once with it.
  const send = (withToken: boolean) => {
    // X-Requested-With is the server's CSRF check for cookie-authenticated writes (cannot be sent cross-site).
    const headers: Record<string, string> = { Accept: blob ? 'text/csv, application/json' : 'application/json', 'X-Requested-With': 'ipam' };
    if (body !== undefined) headers['Content-Type'] = raw ? (body.type || 'text/csv') : 'application/json';
    if (withToken) headers.Authorization = `Bearer ${token}`;
    const actor = actorStore.get();
    // A session's username is the verified audit actor; X-Actor is only for the shared token.
    if (method !== 'GET' && actor && !isSession(token)) headers['X-Actor'] = actor;
    return fetch(path, { method, headers, body: body === undefined ? undefined : raw ? body : JSON.stringify(body), signal, credentials: 'same-origin' });
  };
  const eager = Boolean(token) && (isSession(token) || readsNeedToken || method !== 'GET' || isOperatorRead(path));

  let res: Response;
  try {
    res = await send(eager);
    if (res.status === 401 && token && !eager) {
      res = await send(true);
      if (res.ok) readsNeedToken = true;
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'network error: API unreachable');
  }
  // A dead session (expired, revoked, account disabled) is dropped so the app falls back to signed-out.
  if (res.status === 401 && isSession(token) && tokenStore.get() === token) {
    tokenStore.set('');
    announceAuthChange();
  } else if (res.headers.get('X-Session') === 'expired' && !quiet) {
    announceAuthChange(); // the cookie session ended (server already cleared it): App re-reads /me
  }
  if (res.status === 204) return undefined as T;
  if (blob && res.ok) return (await res.blob()) as T;
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!res.ok) {
    const e = (data ?? {}) as { error?: string; details?: { path: string; message: string }[]; errors?: { row: number; error: string }[] };
    const fallback = res.status === 401 ? 'unauthorized: sign in or set a valid API token' : `HTTP ${res.status}`;
    // Bulk import reports per-row problems as errors[]; surface them through the same details channel.
    const details = e.details ?? e.errors?.map((x) => ({ path: `row ${x.row}`, message: x.error }));
    throw new ApiError(res.status, e.error ?? fallback, details);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  del: (path: string) => request<void>('DELETE', path),
};

export interface ImportResult { created: number; updated: number; unchanged: number; dry_run: boolean }
export interface SearchHit { kind: 'site' | 'vlan' | 'subnet' | 'ip_address' | 'asset'; id: number; label: string; detail: string; href: string }

export const csvApi = {
  /** Fetches an export with the caller's credentials (cookie or token) and hands it to the browser as a file. */
  async download(path: string, name: string): Promise<void> {
    const file = await request<Blob>('GET', path, undefined, { blob: true });
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  },
  importAssets: (file: Blob, dryRun: boolean) =>
    request<ImportResult>('POST', `/api/assets/import${dryRun ? '?dry_run=true' : ''}`, file.type ? file : new Blob([file], { type: 'text/csv' })),
  search: (q: string, signal?: AbortSignal) => request<{ q: string; results: SearchHit[] }>('GET', `/api/search${qs({ q })}`, undefined, signal),
};

export type Role = 'viewer' | 'editor' | 'admin';
export interface Me { id: number | null; username: string | null; role: Role; service: boolean }
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 };
export const hasRole = (me: Me | null, min: Role): boolean => (me ? RANK[me.role] >= RANK[min] : false);

export const authApi = {
  /**
   * Signs in with an httpOnly cookie session. Never sends a stale stored token along, and clears any stored
   * token afterwards so the account (not the shared token) is the identity on every request.
   */
  async login(username: string, password: string): Promise<Me> {
    const res = await request<{ user: { id: number; username: string; role: Role } }>(
      'POST', '/api/auth/login', { username, password, session: 'cookie' }, { anonymous: true });
    tokenStore.set('');
    announceAuthChange();
    return { ...res.user, service: false };
  },
  /** Ends the account session (cookie or older bearer session); a stored shared token is just forgotten. */
  async logout(): Promise<void> {
    const t = tokenStore.get();
    try {
      if (!t || isSession(t)) await request<void>('POST', '/api/auth/logout', {}, { quiet: true });
    } catch { /* already signed out or unreachable: the local state is cleared either way */ } finally {
      tokenStore.set('');
      announceAuthChange();
    }
  },
  /** Who the current credential (cookie session or stored token) is; null when anonymous or no longer valid. */
  async me(signal?: AbortSignal): Promise<Me | null> {
    try { return await request<Me>('GET', '/api/auth/me', undefined, { signal, quiet: true }); } catch (err) {
      if (err instanceof ApiError && err.status === 401) return null;
      throw err;
    }
  },
  changePassword: (current_password: string, new_password: string) =>
    request<void>('POST', '/api/auth/password', { current_password, new_password }),
};

/** Only the fields that changed, so PATCH never rewrites untouched columns. */
export function diff<T extends Record<string, unknown>>(before: object, after: T): Partial<T> {
  const prev = before as Record<string, unknown>;
  const out: Partial<T> = {};
  for (const k of Object.keys(after) as (keyof T & string)[]) if (after[k] !== (prev[k] ?? null)) out[k] = after[k];
  return out;
}
