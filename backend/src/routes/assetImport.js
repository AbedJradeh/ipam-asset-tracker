import express, { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { parseCsv } from '../lib/csv.js';
import { asset } from '../lib/schemas.js';
import { actorOf, recordAudit } from '../lib/audit.js';
import { ASSET_CSV_COLUMNS } from './resources.js';

// shortcut: whole import runs in one transaction held in memory; switch to COPY + staging table past ~50k rows.
export const IMPORT_MAX_ROWS = 5000;
const REQUIRED = ['asset_tag', 'type', 'vendor', 'model', 'site_code'];
// Empty cell means "clear" for these; for the rest it means "not supplied" (validation then decides).
const NULLABLE = new Set(['hostname', 'serial', 'purchased_on', 'warranty_until', 'notes']);
const importQuery = z.object({ dry_run: z.enum(['true', 'false']).optional() }).strict();
const SNAP = `SELECT t.*, st.code AS site_code FROM assets t JOIN sites st ON st.id = t.site_id WHERE t.asset_tag = ANY($1)`;

/**
 * Pure: CSV text -> { records, errors }. Row numbers are 1-based file lines incl. the header (row 2 = first data row).
 * @param {string} text
 * @param {Map<string, number>} siteIds site code -> id
 */
export function parseAssetCsv(text, siteIds) {
  const rows = parseCsv(text);
  if (!rows.length) throw new HttpError(400, 'empty CSV: expected a header row');
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const unknown = header.filter((h) => !ASSET_CSV_COLUMNS.includes(h));
  if (unknown.length) throw new HttpError(400, `unknown column(s): ${unknown.join(', ')}`);
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length) throw new HttpError(400, `missing required column(s): ${missing.join(', ')}`);
  if (new Set(header).size !== header.length) throw new HttpError(400, 'duplicate column in header');
  if (rows.length - 1 > IMPORT_MAX_ROWS) throw new HttpError(413, `import is capped at ${IMPORT_MAX_ROWS} rows`);

  const records = [];
  const errors = [];
  const seen = new Map();
  rows.slice(1).forEach((cells, i) => {
    const row = i + 2;
    if (cells.length !== header.length) { errors.push({ row, error: `expected ${header.length} cells, got ${cells.length}` }); return; }
    const raw = {};
    let siteCode = '';
    header.forEach((h, j) => {
      const v = cells[j].trim();
      if (h === 'site_code') siteCode = v.toUpperCase();
      else if (v !== '') raw[h] = v;
      else if (NULLABLE.has(h)) raw[h] = null;
    });
    const siteId = siteIds.get(siteCode);
    if (!siteId) { errors.push({ row, error: `unknown site_code "${siteCode}"` }); return; }
    const parsed = asset.create.safeParse({ ...raw, site_id: siteId });
    if (!parsed.success) {
      errors.push({ row, error: parsed.error.issues.map((x) => `${x.path.join('.') || 'row'}: ${x.message}`).join('; ') });
      return;
    }
    const tag = parsed.data.asset_tag;
    if (seen.has(tag)) { errors.push({ row, error: `asset_tag ${tag} repeats row ${seen.get(tag)}` }); return; }
    seen.set(tag, row);
    records.push(parsed.data);
  });
  return { records, errors };
}

/** POST /api/assets/import[?dry_run=true]: all-or-nothing upsert keyed on asset_tag. Editor role via requireRoleForMethod. */
export function assetImportRouter(db) {
  const r = Router();
  r.post('/', express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }), async (req, res) => {
    const { dry_run: dryRun } = importQuery.parse(req.query);
    if (typeof req.body !== 'string') throw new HttpError(415, 'send the file as text/csv');
    actorOf(req); // reject a malformed X-Actor before touching the database
    const { rows: sites } = await db.query('SELECT id, code FROM sites');
    const { records, errors } = parseAssetCsv(req.body, new Map(sites.map((s) => [s.code, s.id])));
    if (errors.length) return res.status(422).json({ error: `${errors.length} row(s) failed validation; nothing was written`, errors });

    const tags = records.map((x) => x.asset_tag);
    const result = await db.tx(async (t) => {
      const { rows: before } = await t.query(SNAP, [tags]);
      const prev = new Map(before.map((b) => [b.asset_tag, b]));
      const counts = { created: 0, updated: 0, unchanged: 0 };
      if (dryRun === 'true') {
        for (const rec of records) counts[prev.has(rec.asset_tag) ? 'updated' : 'created'] += 1;
        return counts;
      }
      const changed = [];
      for (const rec of records) {
        const cols = Object.keys(rec);
        const old = prev.get(rec.asset_tag);
        if (old && cols.every((c) => String(old[c] ?? '') === String(rec[c] ?? ''))) { counts.unchanged += 1; continue; }
        await t.query(
          `INSERT INTO assets (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
           ON CONFLICT (asset_tag) DO UPDATE SET ${cols.filter((c) => c !== 'asset_tag').map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`,
          cols.map((c) => rec[c]),
        );
        counts[old ? 'updated' : 'created'] += 1;
        changed.push(rec.asset_tag);
      }
      if (changed.length) {
        const { rows: after } = await t.query(SNAP, [changed]);
        for (const a of after) {
          const b = prev.get(a.asset_tag) ?? null;
          await recordAudit(t, req, { action: b ? 'update' : 'create', entity: 'asset', entityId: a.id, before: b, after: a });
        }
      }
      return counts;
    });
    res.json({ ...result, dry_run: dryRun === 'true' });
  });
  return r;
}
