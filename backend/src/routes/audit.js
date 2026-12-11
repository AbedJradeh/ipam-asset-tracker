import { Router } from 'express';
import { z } from 'zod';
import { AUDIT_ENTITIES } from '../lib/audit.js';

const listQuery = z.object({
  entity: z.enum(AUDIT_ENTITIES).optional(),
  entity_id: z.coerce.number().int().positive().max(2147483647).optional(),
  action: z.enum(['create', 'update', 'delete']).optional(),
  actor: z.string().trim().min(1).max(254).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}).strict();

// Read-only: the table is append-only (DB trigger) and the API exposes no write path for it.
export function auditRouter(db) {
  const r = Router();
  r.get('/', async (req, res) => {
    const qs = listQuery.parse(req.query);
    const where = [];
    const params = [];
    for (const k of ['entity', 'entity_id', 'action', 'actor']) {
      if (qs[k] !== undefined) { params.push(qs[k]); where.push(`${k} = $${params.length}`); }
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [{ rows }, { rows: [{ n }] }] = await Promise.all([
      db.query(`SELECT id, at, action, entity, entity_id, actor, actor_verified, host(client_ip) AS client_ip, request_id, before, after
        FROM audit_log ${w} ORDER BY at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, qs.limit, qs.offset]),
      db.query(`SELECT count(*)::int AS n FROM audit_log ${w}`, params),
    ]);
    res.set('Cache-Control', 'no-store').json({ data: rows, total: n, limit: qs.limit, offset: qs.offset });
  });
  return r;
}
