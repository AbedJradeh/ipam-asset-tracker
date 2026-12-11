// Generic CRUD router. Table/column identifiers come only from code constants below, never from requests;
// all values go through bind parameters.
import { Router } from 'express';
import { HttpError, notFound } from './errors.js';
import { idParam } from './schemas.js';
import { AUDIT_ENTITIES, actorOf, recordAudit } from './audit.js';
import { toCsv } from './csv.js';

// shortcut: export buffers up to this many rows in memory; stream with a cursor if inventories outgrow it.
export const CSV_EXPORT_MAX = 50000;

export const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * @param {object} o
 * @param {string} o.table       physical table name
 * @param {string} o.select      SELECT ... FROM <table> t [JOIN ...]  (row alias must be t)
 * @param {object} o.schemas     { create, update } zod schemas
 * @param {object} o.listSchema  zod schema for query string
 * @param {object} o.filters     query key -> SQL column expression for equality filters
 * @param {string[]} o.search    SQL expressions searched by ?q= (ILIKE)
 * @param {string} o.orderBy     ORDER BY clause body
 * @param {string} o.name        human name for 404s
 * @param {string} o.entity      audit_log entity key (one of AUDIT_ENTITIES)
 * @param {string[]} [o.auditOmit] derived columns left out of audit snapshots (counts etc. that
 *                               change without the row changing and would only add diff noise)
 * @param {{columns: string[], filename: string}} [o.csv] enables GET /export.csv (same filters and ?q= as the list)
 */
export function crudRouter(db, o) {
  if (!AUDIT_ENTITIES.includes(o.entity)) throw new Error(`crudRouter: unknown audit entity ${o.entity}`);
  const r = Router();

  const getById = async (conn, id) => {
    const { rows } = await conn.query(`${o.select} WHERE t.id = $1`, [id]);
    return rows[0];
  };

  const filterOf = (qs) => {
    const where = [];
    const params = [];
    for (const [key, col] of Object.entries(o.filters || {})) {
      if (qs[key] !== undefined) { params.push(qs[key]); where.push(`${col} = $${params.length}`); }
    }
    if (qs.q && o.search?.length) {
      params.push(`%${escapeLike(qs.q)}%`);
      where.push(`(${o.search.map((c) => `${c} ILIKE $${params.length}`).join(' OR ')})`);
    }
    return { where, params };
  };

  if (o.csv) {
    // Registered before /:id. Same filters as the list, no paging; the header row is the import format.
    r.get('/export.csv', async (req, res) => {
      const { limit: _l, offset: _o, ...query } = req.query;
      const qs = o.listSchema.parse(query);
      const { where, params } = filterOf(qs);
      params.push(CSV_EXPORT_MAX + 1);
      const { rows } = await db.query(`${o.select} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY ${o.orderBy} LIMIT $${params.length}`, params);
      if (rows.length > CSV_EXPORT_MAX) throw new HttpError(413, `export exceeds ${CSV_EXPORT_MAX} rows: narrow it with filters`);
      res.type('text/csv; charset=utf-8')
        .attachment(`${o.csv.filename}-${new Date().toISOString().slice(0, 10)}.csv`)
        .send(toCsv(o.csv.columns, rows));
    });
  }

  r.get('/', async (req, res) => {
    const qs = o.listSchema.parse(req.query);
    const { where, params } = filterOf(qs);
    params.push(qs.limit, qs.offset);
    // Window count is evaluated before LIMIT, so one round trip yields page + total.
    const sql = `${o.select.replace(/^SELECT /, 'SELECT count(*) OVER()::int AS _total, ')}
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ${o.orderBy} LIMIT $${params.length - 1} OFFSET $${params.length}`;
    const { rows } = await db.query(sql, params);
    const total = rows[0]?._total ?? (qs.offset > 0 ? (await countAll(db, o, where, params.slice(0, -2))) : 0);
    res.json({ data: rows.map(({ _total, ...row }) => (o.decorate ? o.decorate(row) : row)), total, limit: qs.limit, offset: qs.offset });
  });

  r.get('/:id', async (req, res) => {
    const row = await getById(db, idParam.parse(req.params.id));
    if (!row) throw notFound(o.name);
    res.json(o.decorate ? o.decorate(row) : row);
  });

  // Mutations run in one transaction with their audit row: either both commit or neither does.
  const omit = new Set(o.auditOmit || []);
  const snap = (row) => (row ? Object.fromEntries(Object.entries(row).filter(([k]) => !omit.has(k))) : null);
  const audit = (t, req, action, entityId, before, after) =>
    recordAudit(t, req, { action, entity: o.entity, entityId, before: snap(before), after: snap(after) });

  r.post('/', async (req, res) => {
    const body = o.schemas.create.parse(req.body ?? {});
    actorOf(req); // reject a malformed X-Actor before touching the database
    const cols = Object.keys(body);
    const row = await db.tx(async (t) => {
      const { rows } = await t.query(
        `INSERT INTO ${o.table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        cols.map((c) => body[c]),
      );
      const created = await getById(t, rows[0].id);
      await audit(t, req, 'create', created.id, null, created);
      return created;
    });
    res.status(201).location(`${req.baseUrl}/${row.id}`).json(o.decorate ? o.decorate(row) : row);
  });

  r.patch('/:id', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const body = o.schemas.update.parse(req.body ?? {});
    const cols = Object.keys(body);
    if (!cols.length) throw new HttpError(400, 'no updatable fields supplied');
    actorOf(req);
    const row = await db.tx(async (t) => {
      // Row lock: concurrent PATCHes serialise, so each audit "before" is the state that update replaced.
      const { rows: locked } = await t.query(`SELECT id FROM ${o.table} WHERE id = $1 FOR UPDATE`, [id]);
      if (!locked.length) throw notFound(o.name);
      const before = await getById(t, id);
      await t.query(
        `UPDATE ${o.table} SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1}`,
        [...cols.map((c) => body[c]), id],
      );
      const after = await getById(t, id);
      await audit(t, req, 'update', id, before, after);
      return after;
    });
    res.json(o.decorate ? o.decorate(row) : row);
  });

  r.delete('/:id', async (req, res) => {
    const id = idParam.parse(req.params.id);
    actorOf(req);
    await db.tx(async (t) => {
      const { rows: locked } = await t.query(`SELECT id FROM ${o.table} WHERE id = $1 FOR UPDATE`, [id]);
      if (!locked.length) throw notFound(o.name);
      const before = await getById(t, id);
      await t.query(`DELETE FROM ${o.table} WHERE id = $1`, [id]);
      await audit(t, req, 'delete', id, before, null);
    });
    res.status(204).end();
  });

  return r;
}

// Only hit when paging past the end: window count is unavailable on an empty page.
async function countAll(db, o, where, params) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM (${o.select} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}) x`, params);
  return rows[0].n;
}
