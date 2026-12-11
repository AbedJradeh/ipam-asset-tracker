import { crudRouter } from '../lib/crud.js';
import * as S from '../lib/schemas.js';

/** Export header = import format (POST /api/assets/import). */
export const ASSET_CSV_COLUMNS = ['asset_tag', 'hostname', 'type', 'status', 'vendor', 'model', 'serial', 'site_code',
  'purchased_on', 'warranty_until', 'notes'];

export const sitesRouter = (db) => crudRouter(db, {
  name: 'site',
  entity: 'site',
  auditOmit: ['vlan_count', 'subnet_count', 'asset_count'],
  table: 'sites',
  select: `SELECT t.*,
    (SELECT count(*)::int FROM vlans v WHERE v.site_id = t.id) AS vlan_count,
    (SELECT count(*)::int FROM subnets s WHERE s.site_id = t.id) AS subnet_count,
    (SELECT count(*)::int FROM assets a WHERE a.site_id = t.id) AS asset_count
    FROM sites t`,
  schemas: S.site,
  listSchema: S.listQuery.sites,
  search: ['t.code', 't.name'],
  csv: { filename: 'sites', columns: ['code', 'name', 'address'] },
  orderBy: 't.code',
});

export const vlansRouter = (db) => crudRouter(db, {
  name: 'VLAN',
  entity: 'vlan',
  auditOmit: ['subnet_count'],
  table: 'vlans',
  select: `SELECT t.*, st.code AS site_code,
    (SELECT count(*)::int FROM subnets s WHERE s.vlan_id = t.id) AS subnet_count
    FROM vlans t JOIN sites st ON st.id = t.site_id`,
  schemas: S.vlan,
  listSchema: S.listQuery.vlans,
  filters: { site_id: 't.site_id' },
  search: ['t.name', 't.description', 't.vid::text'],
  csv: { filename: 'vlans', columns: ['site_code', 'vid', 'name', 'description'] },
  orderBy: 'st.code, t.vid',
});

export const assetsRouter = (db) => crudRouter(db, {
  name: 'asset',
  entity: 'asset',
  auditOmit: ['warranty_expired', 'addresses'],
  table: 'assets',
  select: `SELECT t.*, st.code AS site_code,
    (t.warranty_until IS NOT NULL AND t.warranty_until < CURRENT_DATE) AS warranty_expired,
    COALESCE((SELECT json_agg(json_build_object('id', i.id, 'address', host(i.address), 'interface', i.interface, 'status', i.status) ORDER BY i.address)
              FROM ip_addresses i WHERE i.asset_id = t.id), '[]'::json) AS addresses
    FROM assets t JOIN sites st ON st.id = t.site_id`,
  schemas: S.asset,
  listSchema: S.listQuery.assets,
  filters: { site_id: 't.site_id', type: 't.type', status: 't.status' },
  search: ['t.asset_tag', 't.hostname', 't.vendor', 't.model', 't.serial', 't.notes'],
  csv: { filename: 'assets', columns: ASSET_CSV_COLUMNS },
  orderBy: 't.asset_tag',
});

export const ipAddressesRouter = (db) => crudRouter(db, {
  name: 'IP address',
  entity: 'ip_address',
  table: 'ip_addresses',
  select: `SELECT t.id, t.subnet_id, host(t.address) AS address, family(t.address) AS family, t.status, t.hostname,
    t.asset_id, a.asset_tag, t.interface, t.description, t.created_at, t.updated_at, s.cidr::text AS subnet_cidr
    FROM ip_addresses t JOIN subnets s ON s.id = t.subnet_id LEFT JOIN assets a ON a.id = t.asset_id`,
  schemas: S.ipAddress,
  listSchema: S.listQuery.ipAddresses,
  filters: { subnet_id: 't.subnet_id', asset_id: 't.asset_id', status: 't.status' },
  search: ['host(t.address)', 't.hostname', 't.description', 'a.asset_tag'],
  csv: { filename: 'ip-addresses', columns: ['address', 'subnet_cidr', 'status', 'hostname', 'asset_tag', 'interface', 'description'] },
  orderBy: 't.address',
});
