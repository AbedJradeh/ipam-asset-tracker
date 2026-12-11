// Audit trail: one row per mutation, written on the mutation's own transaction connection.
import { HttpError } from './errors.js';

export const AUDIT_ENTITIES = ['site', 'vlan', 'subnet', 'asset', 'ip_address', 'user'];
const ACTOR_RE = /^[\x20-\x7E]{1,64}$/; // printable ASCII; blocks control chars / log injection
const AUTH_USER_RE = /^[\x21-\x7E]{1,254}$/; // IdP email / subject: no spaces or control chars

/**
 * Who made this change.
 * - trustAuthUser (OIDC edge): X-Auth-User, set by nginx from the IdP session, wins and is verified;
 *   X-Actor is ignored so a signed-in user cannot pose as someone else.
 * - signed-in user (session token): the account's username, verified; X-Actor is ignored.
 * - otherwise (service token / anonymous): self-declared X-Actor (unverified). Absent -> null; malformed -> 400 (never silently dropped).
 */
export function identityOf(req) {
  if (req.app?.locals?.trustAuthUser) {
    const u = req.get('x-auth-user');
    if (u !== undefined && u !== '') {
      if (!AUTH_USER_RE.test(u)) throw new HttpError(400, 'X-Auth-User from the edge is malformed');
      return { actor: u, verified: true };
    }
  }
  if (req.user && !req.user.service && req.user.username) return { actor: req.user.username, verified: true };
  const raw = req.get('x-actor');
  if (raw === undefined) return { actor: null, verified: false };
  const v = raw.trim();
  if (!v) return { actor: null, verified: false };
  if (!ACTOR_RE.test(v)) throw new HttpError(400, 'X-Actor must be 1-64 printable ASCII characters');
  return { actor: v, verified: false };
}

/** Validate early (before opening a transaction) and return the actor name. */
export const actorOf = (req) => identityOf(req).actor;

/**
 * @param conn transaction connection (must be the same one that performed the change)
 * @param req  express request (actor, client ip, request id)
 */
export async function recordAudit(conn, req, { action, entity, entityId, before = null, after = null }) {
  const { actor, verified } = identityOf(req);
  await conn.query(
    `INSERT INTO audit_log (action, entity, entity_id, actor, actor_verified, client_ip, request_id, before, after)
     VALUES ($1, $2, $3, $4, $5, $6::inet, $7, $8::jsonb, $9::jsonb)`,
    [action, entity, entityId, actor, verified, req.ip || null, req.id === undefined || req.id === null ? null : String(req.id),
      before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null],
  );
}
