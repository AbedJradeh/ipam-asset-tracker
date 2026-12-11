import { useState } from 'react';
import { api, qs } from '../api';
import { useDebounced, useGet } from '../hooks';
import type { Page, Site, Subnet, Vlan } from '../types';
import { ErrorBox, FormModal, Pager, UtilBar, type Field } from '../components/ui';

const LIMIT = 50;

/** usable is a decimal string (IPv6 overflows JS numbers); show huge pools as a power of two. */
export function fmtUsable(s: Pick<Subnet, 'usable' | 'cidr' | 'family'>): string {
  if (s.usable.length <= 15) return Number(s.usable).toLocaleString();
  const prefix = Number(s.cidr.split('/')[1]);
  return `≈2^${(s.family === 6 ? 128 : 32) - prefix}`;
}

export function useSubnetFields(siteId: string | number | null) {
  const sites = useGet<Page<Site>>('/api/sites?limit=500');
  const vlans = useGet<Page<Vlan>>(siteId ? `/api/vlans${qs({ site_id: siteId, limit: 500 })}` : '/api/vlans?limit=500');
  const fields: Field[] = [
    { name: 'site_id', label: 'Site', type: 'select', numeric: true, required: true, options: sites.data?.data.map((s) => ({ value: s.id, label: s.code })) ?? [] },
    { name: 'vlan_id', label: 'VLAN', type: 'select', numeric: true, options: vlans.data?.data.map((v) => ({ value: v.id, label: `${v.site_code} / ${v.vid} ${v.name}` })) ?? [] },
    { name: 'cidr', label: 'CIDR', required: true, placeholder: '10.40.0.0/24 or fd00:40::/64' },
    { name: 'gateway', label: 'Gateway', placeholder: '10.40.0.1' },
    { name: 'description', label: 'Description', type: 'textarea' },
  ];
  return { fields, sites: sites.data?.data ?? [] };
}

export function Subnets({ initialSite }: { initialSite?: string }) {
  const [site, setSite] = useState(initialSite ?? '');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q);
  const list = useGet<Page<Subnet>>(`/api/subnets${qs({ site_id: site, q: dq, limit: LIMIT, offset })}`);
  const [creating, setCreating] = useState(false);
  const { fields, sites } = useSubnetFields(site || null);

  return (
    <section>
      <div className="toolbar">
        <h1>Subnets</h1>
        <select aria-label="Filter by site" value={site} onChange={(e) => { setSite(e.target.value); setOffset(0); }}>
          <option value="">All sites</option>
          {sites.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
        </select>
        <input type="search" placeholder="Search CIDR or description" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
        <button data-write className="primary" onClick={() => setCreating(true)}>+ Subnet</button>
      </div>
      <ErrorBox error={list.error} />
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Subnet</th><th>Site</th><th>VLAN</th><th>Gateway</th><th>Used / usable</th><th>Utilization</th></tr></thead>
          <tbody>
            {list.data?.data.map((s) => (
              <tr key={s.id} className="clickable" onClick={() => { window.location.hash = `#/subnets/${s.id}`; }}>
                <td><a href={`#/subnets/${s.id}`} className="mono">{s.cidr}</a><div className="muted small">{s.description}</div></td>
                <td>{s.site_code}</td>
                <td>{s.vid != null ? `${s.vid} ${s.vlan_name}` : <span className="muted">—</span>}</td>
                <td className="mono">{s.gateway ?? '—'}</td>
                <td className="mono">{s.used.toLocaleString()} / {fmtUsable(s)}</td>
                <td><UtilBar value={s.utilization} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.data && <Pager total={list.data.total} limit={LIMIT} offset={offset} onChange={setOffset} />}
      {creating && (
        <FormModal
          title="New subnet"
          fields={fields}
          initial={{ site_id: site }}
          onClose={() => setCreating(false)}
          onSubmit={async (v) => {
            const created = await api.post<Subnet>('/api/subnets', v);
            window.location.hash = `#/subnets/${created.id}`;
          }}
        />
      )}
    </section>
  );
}
