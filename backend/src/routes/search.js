import { Router } from 'express';
import { isIP } from 'node:net';
import { z } from 'zod';
import { escapeLike } from '../lib/crud.js';

export const SEARCH_LIMIT = 8; // per kind, so one noisy kind cannot crowd out the rest

const searchQuery = z.object({ q: z.string().trim().min(2).max(100) }).strict();

/**
 * GET /api/search?q= : one round trip per kind, run in parallel. An IP literal also matches the
 * subnets that contain it (cidr >>= ip), which is the question operators actually ask.
 */
export function searchRouter(db) {
  const r = Router();
  r.get('/', async (req, res) => {
    const { q } = searchQuery.parse(req.query);
    const like = `%${escapeLike(q)}%`;
    const ip = isIP(q) ? q : null;
    const L = SEARCH_LIMIT;
    const [sites, vlans, subnets, ips, assets] = await Promise.all([
      db.query(`SELECT id, code, name FROM sites WHERE code ILIKE $1 OR name ILIKE $1 ORDER BY code LIMIT ${L}`, [like]),
      db.query(`SELECT v.id, v.vid, v.name, v.site_id, s.code AS site_code FROM vlans v JOIN sites s ON s.id = v.site_id
        WHERE v.name ILIKE $1 OR v.vid::text = $2 ORDER BY s.code, v.vid LIMIT ${L}`, [like, q]),
      db.query(`SELECT n.id, n.cidr::text AS cidr, n.description FROM subnets n
        WHERE n.cidr::text ILIKE $1 OR n.description ILIKE $1 ${ip ? 'OR n.cidr >>= $2::inet' : ''}
        ORDER BY masklen(n.cidr) DESC, n.cidr LIMIT ${L}`, ip ? [like, ip] : [like]),
      db.query(`SELECT i.id, host(i.address) AS address, i.hostname, i.subnet_id, i.status FROM ip_addresses i
        WHERE host(i.address) ILIKE $1 OR i.hostname ILIKE $1 ORDER BY i.address LIMIT ${L}`, [like]),
      db.query(`SELECT id, asset_tag, hostname, model FROM assets
        WHERE asset_tag ILIKE $1 OR hostname ILIKE $1 OR serial ILIKE $1 OR model ILIKE $1 ORDER BY asset_tag LIMIT ${L}`, [like]),
    ]);
    const results = [
      ...sites.rows.map((s) => ({ kind: 'site', id: s.id, label: s.code, detail: s.name, href: `#/subnets?site=${s.id}` })),
      ...vlans.rows.map((v) => ({ kind: 'vlan', id: v.id, label: `VLAN ${v.vid} ${v.name}`, detail: v.site_code, href: `#/vlans?site=${v.site_id}` })),
      ...subnets.rows.map((n) => ({ kind: 'subnet', id: n.id, label: n.cidr, detail: n.description ?? '', href: `#/subnets/${n.id}` })),
      ...ips.rows.map((i) => ({ kind: 'ip_address', id: i.id, label: i.address, detail: [i.hostname, i.status].filter(Boolean).join(' · '), href: `#/subnets/${i.subnet_id}` })),
      ...assets.rows.map((a) => ({ kind: 'asset', id: a.id, label: a.asset_tag, detail: [a.hostname, a.model].filter(Boolean).join(' · '), href: `#/assets?q=${encodeURIComponent(a.asset_tag)}` })),
    ];
    res.json({ q, results });
  });
  return r;
}
