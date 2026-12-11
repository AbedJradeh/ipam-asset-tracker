// Authentication and role-based authorisation.
// Credentials: (1) per-user session tokens issued by POST /api/auth/login, stored server-side as sha256 hashes so
// revocation is instant (no JWT cache window); (2) the legacy shared API_TOKEN, kept as an admin-level service
// credential so existing deployments and scripts keep working unchanged.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from './errors.js';

const scrypt = promisify(scryptCb);
export const ROLES = ['viewer', 'editor', 'admin'];
const RANK = { viewer: 1, editor: 2, admin: 3 };
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const SESSION_PREFIX = 'ipam_s_';
// Browser sessions ride in an httpOnly cookie (script cannot read it, so XSS cannot exfiltrate it).
export const SESSION_COOKIE = 'ipam_session';
// CSRF guard for cookie-authenticated writes: a custom header cannot be set cross-site without a CORS preflight,
// which this API never grants. SameSite=Strict on the cookie is the first layer; this is the second.
export const CSRF_HEADER = 'x-requested-with';
const SCRYPT = { N: 32768, r: 8, p: 1 };
const MAXMEM = 64 * 1024 * 1024; // 128*N*r = 32 MiB; headroom over node's 32 MiB default
const TOUCH_EVERY_MS = 5 * 60_000; // last_seen_at write throttle: one UPDATE per session per 5 min, not per request

export const digest = (s) => createHash('sha256').update(s, 'utf8').digest();

/** scrypt$N$r$p$salt$key (base64url). Parameters live in the hash so they can be raised later without a migration. */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, { ...SCRYPT, maxmem: MAXMEM });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  // Bound the cost so a tampered row cannot pin the CPU/memory.
  if (!Number.isInteger(N) || N < 1024 || N > 1 << 20 || (N & (N - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 4) return false;
  const expected = Buffer.from(parts[5], 'base64url');
  if (expected.length < 16) return false;
  const key = await scrypt(password, Buffer.from(parts[4], 'base64url'), expected.length, { N, r, p, maxmem: 256 * N * r });
  return timingSafeEqual(key, expected);
}

// Unknown / inactive / locked accounts still pay one scrypt so response time does not reveal which usernames exist.
let dummyHash;
export async function burnPasswordCheck(password) {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  await verifyPassword(password, await dummyHash);
  return false;
}

export const newSessionToken = () => SESSION_PREFIX + randomBytes(32).toString('base64url');

/** Value of one cookie from the raw Cookie header (no cookie-parser dependency). */
export function readCookie(req, name) {
  for (const part of (req.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

const cookieBase = (req, secureCookies) => ({ httpOnly: true, sameSite: 'strict', path: '/', secure: secureCookies || req.secure });
export function setSessionCookie(req, res, token, expiresAt, secureCookies) {
  res.cookie(SESSION_COOKIE, token, { ...cookieBase(req, secureCookies), expires: new Date(expiresAt) });
}
export function clearSessionCookie(req, res, secureCookies) {
  res.clearCookie(SESSION_COOKIE, cookieBase(req, secureCookies));
}

const unauthorized = (res, msg) => {
  res.set('WWW-Authenticate', 'Bearer realm="ipam"');
  return new HttpError(401, msg);
};

/**
 * Sets req.user = { id, username, role, service, tokenHash } or null (anonymous).
 * A presented but invalid credential is rejected with 401 (the client must learn its session ended),
 * unless `soft` (health probes): then it is treated as anonymous and DB errors never surface.
 * Credential order: Authorization header, else the session cookie. A dead cookie is cleared and the request
 * continues anonymously with `X-Session: expired`, so public reads keep working and the SPA learns it is signed out.
 */
export function authenticator(db, { token, disabled, secureCookies = false }, { soft = false } = {}) {
  const expected = token ? digest(token) : null;
  return async (req, res, next) => {
    req.user = null;
    if (disabled) { req.user = { id: null, username: null, role: 'admin', service: true }; return next(); }
    const header = req.get('authorization');
    const cookie = header ? undefined : readCookie(req, SESSION_COOKIE);
    if (!header && !cookie) return next();
    const reject = (msg) => (soft ? next() : next(unauthorized(res, msg)));
    let presentedRaw;
    if (header) {
      const m = /^Bearer\s+(\S+)$/i.exec(header);
      if (!m) return reject('malformed Authorization header (expected: Bearer <token>)');
      presentedRaw = m[1];
    } else {
      presentedRaw = cookie;
    }
    const dropCookie = () => {
      clearSessionCookie(req, res, secureCookies);
      res.set('X-Session', 'expired');
      return next();
    };
    if (cookie !== undefined && !cookie.startsWith(SESSION_PREFIX)) return dropCookie();
    const presented = digest(presentedRaw);
    if (!presentedRaw.startsWith(SESSION_PREFIX)) {
      return expected && timingSafeEqual(presented, expected)
        ? (req.user = { id: null, username: null, role: 'admin', service: true }, next())
        : reject('invalid bearer token');
    }
    try {
      const { rows: [s] } = await db.query(
        `SELECT u.id, u.username, u.role, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`, [presented]);
      if (!s) return cookie !== undefined ? dropCookie() : reject('session expired or revoked: sign in again');
      if (cookie !== undefined && !SAFE_METHODS.has(req.method) && !req.get(CSRF_HEADER)) {
        return next(soft ? undefined : new HttpError(403, 'CSRF check failed: cookie-authenticated writes need the X-Requested-With header'));
      }
      req.user = { id: s.id, username: s.username, role: s.role, service: false, tokenHash: presented, viaCookie: cookie !== undefined };
      if (Date.now() - new Date(s.last_seen_at).getTime() > TOUCH_EVERY_MS) {
        await db.query('UPDATE sessions SET last_seen_at = now() WHERE token_hash = $1', [presented]);
      }
      next();
    } catch (err) {
      if (soft) { req.user = null; return next(); }
      next(err);
    }
  };
}

export const hasRole = (user, min) => Boolean(user && RANK[user.role] >= RANK[min]);

/** 401 when anonymous, 403 when signed in below `min`. */
export function requireRole(min) {
  return (req, res, next) => {
    if (!req.user) return next(unauthorized(res, 'sign-in or bearer token required'));
    if (!hasRole(req.user, min)) return next(new HttpError(403, `${min} role required`));
    next();
  };
}

/** Writes need editor; reads are open unless readsRequireAuth (then any signed-in role). */
export function requireRoleForMethod({ readsRequireAuth = false } = {}) {
  const editor = requireRole('editor');
  const viewer = requireRole('viewer');
  return (req, res, next) => {
    if (!SAFE_METHODS.has(req.method)) return editor(req, res, next);
    return readsRequireAuth ? viewer(req, res, next) : next();
  };
}
