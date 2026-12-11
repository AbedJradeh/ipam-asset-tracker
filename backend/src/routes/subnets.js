import { actorOf, recordAudit } from '../lib/audit.js';
import { crudRouter } from '../lib/crud.js';
import { HttpError, notFound } from '../lib/errors.js';
import { nextFreeAddress, parseCidr, usableCount } from '../lib/ip.js';
import * as S from '../lib/schemas.js';

const SELECT = `SELECT t.id, t.site_id, st.code AS site_code, t.vlan_id, v.vid, v.name AS vlan_name,
  t.cidr::text AS cidr, family(t.cidr) AS family, host(t.gateway) AS gateway, t.description, t.created_at,
  (SELECT count(*)::int FROM ip_addresses i WHERE i.subnet_id = t.id) AS used
  FROM subnets t JOIN sites st ON st.id = t.site_id LEFT JOIN vlans v ON v.id = t.vlan_id`;

/** Adds usable host count (string: IPv6 exceeds 2^53) and utilization percentage. */
export function withUtilization(row) {
  const c = parseCidr(row.cidr);
  const usable = c ? usableCount(c) : 0n;
  const pct = usable === 0n ? 0 : Number((BigInt(row.used) * 10000n) / usable) / 100;
  return { ...row, usable: usable.toString(), utilization: pct };
}

// The gateway is never handed out, even when no ip_addresses row reserves it.
const occupied = (subnet, rows) => [...rows.map((u) => u.a), ...(subnet.gateway ? [subnet.gateway] : [])];

export function subnetsRouter(db) {
  const r = crudRouter(db, {
    name: 'subnet',
    entity: 'subnet',
    auditOmit: ['used'],
    table: 'subnets',
    select: SELECT,
    schemas: S.subnet,
    listSchema: S.listQuery.subnets,
    filters: { site_id: 't.site_id', vlan_id: 't.vlan_id' },
    search: ['t.cidr::text', 't.description', 'v.name'],
    orderBy: 't.cidr',
    decorate: withUtilization,
  });

  // Next free address, concurrency-safe: the subnet row lock serialises allocators on the same subnet;
  // the UNIQUE(address) index is the backstop.
  r.post('/:id/allocate', async (req, res) => {
    const id = S.idParam.parse(req.params.id);
    const body = S.allocate.parse(req.body ?? {});
    actorOf(req);
    const created = await db.tx(async (t) => {
      const { rows: sn } = await t.query('SELECT id, cidr::text AS cidr, host(gateway) AS gateway FROM subnets WHERE id = $1 FOR UPDATE', [id]);
      if (!sn.length) throw notFound('subnet');
      const { rows: used } = await t.query('SELECT host(address) AS a FROM ip_addresses WHERE subnet_id = $1', [id]);
      const address = nextFreeAddress(sn[0].cidr, occupied(sn[0], used));
      if (!address) throw new HttpError(409, `subnet ${sn[0].cidr} is exhausted`);
      const { rows } = await t.query(
        `INSERT INTO ip_addresses (subnet_id, address, status, hostname, asset_id, interface, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, subnet_id, host(address) AS address, family(address) AS family, status, hostname, asset_id, interface, description, created_at, updated_at`,
        [id, address, body.status ?? 'assigned', body.hostname ?? null, body.asset_id ?? null, body.interface ?? null, body.description ?? null],
      );
      await recordAudit(t, req, { action: 'create', entity: 'ip_address', entityId: rows[0].id, after: rows[0] });
      return { ...rows[0], subnet_cidr: sn[0].cidr };
    });
    res.status(201).location(`/api/ip-addresses/${created.id}`).json(created);
  });

  r.get('/:id/next-free', async (req, res) => {
    const id = S.idParam.parse(req.params.id);
    const { rows: sn } = await db.query('SELECT cidr::text AS cidr, host(gateway) AS gateway FROM subnets WHERE id = $1', [id]);
    if (!sn.length) throw notFound('subnet');
    const { rows: used } = await db.query('SELECT host(address) AS a FROM ip_addresses WHERE subnet_id = $1', [id]);
    res.json({ subnet_id: id, cidr: sn[0].cidr, address: nextFreeAddress(sn[0].cidr, occupied(sn[0], used)) });
  });

  return r;
}
