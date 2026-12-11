import { useState } from 'react';
import { api, diff, qs } from '../api';
import { useDebounced, useGet } from '../hooks';
import type { Page, Site, Vlan } from '../types';
import { ErrorBox, FormModal, Pager, confirmAndRun, type Field } from '../components/ui';
import { ExportButton } from '../components/CsvTools';

const LIMIT = 50;

export function Vlans({ initialSite }: { initialSite?: string }) {
  const sites = useGet<Page<Site>>('/api/sites?limit=500');
  const [site, setSite] = useState(initialSite ?? '');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q);
  const list = useGet<Page<Vlan>>(`/api/vlans${qs({ site_id: site, q: dq, limit: LIMIT, offset })}`);
  const [editing, setEditing] = useState<Vlan | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const siteOptions = sites.data?.data.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` })) ?? [];
  const fields: Field[] = [
    { name: 'site_id', label: 'Site', type: 'select', numeric: true, required: true, options: siteOptions },
    { name: 'vid', label: 'VLAN ID', type: 'number', required: true, min: 1, max: 4094 },
    { name: 'name', label: 'Name', required: true },
    { name: 'description', label: 'Description', type: 'textarea' },
  ];

  return (
    <section>
      <div className="toolbar">
        <h1>VLANs</h1>
        <select aria-label="Filter by site" value={site} onChange={(e) => { setSite(e.target.value); setOffset(0); }}>
          <option value="">All sites</option>
          {siteOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <input type="search" placeholder="Search name or description" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
        <ExportButton resource="vlans" filters={{ site_id: site, q: dq }} />
        <button data-write className="primary" onClick={() => setEditing('new')}>+ VLAN</button>
      </div>
      <ErrorBox error={list.error ?? error} />
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Site</th><th>VID</th><th>Name</th><th>Description</th><th>Subnets</th><th /></tr></thead>
          <tbody>
            {list.data?.data.map((v) => (
              <tr key={v.id}>
                <td>{v.site_code}</td><td className="mono">{v.vid}</td><td>{v.name}</td><td className="muted">{v.description ?? '—'}</td>
                <td>{v.subnet_count}</td>
                <td className="actions">
                  <button data-write className="ghost" onClick={() => setEditing(v)}>Edit</button>
                  <button data-write className="ghost danger" onClick={() => confirmAndRun(`Delete VLAN ${v.vid} (${v.name})? Its subnets stay, unassigned.`, () => api.del(`/api/vlans/${v.id}`), setError).then((ok) => ok && list.reload())}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.data && <Pager total={list.data.total} limit={LIMIT} offset={offset} onChange={setOffset} />}
      {editing && (
        <FormModal
          title={editing === 'new' ? 'New VLAN' : `Edit VLAN ${editing.vid}`}
          fields={fields}
          initial={editing === 'new' ? { site_id: site } : editing}
          onClose={() => setEditing(null)}
          onSubmit={async (v) => {
            if (editing === 'new') await api.post('/api/vlans', v);
            else {
              const changes = diff(editing, v);
              if (Object.keys(changes).length) await api.patch(`/api/vlans/${editing.id}`, changes);
            }
            setError(null);
            list.reload();
          }}
        />
      )}
    </section>
  );
}
