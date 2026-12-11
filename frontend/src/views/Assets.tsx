import { useState } from 'react';
import { api, diff, qs } from '../api';
import { useDebounced, useGet } from '../hooks';
import { ASSET_STATUSES, ASSET_TYPES, type Asset, type Page, type Site } from '../types';
import { Badge, ErrorBox, FormModal, Pager, confirmAndRun, type Field } from '../components/ui';
import { ExportButton, ImportAssetsDialog } from '../components/CsvTools';

const LIMIT = 50;
const opt = (xs: readonly string[]) => xs.map((x) => ({ value: x, label: x.replace('_', ' ') }));

export function Assets({ initialSite, initialQ }: { initialSite?: string; initialQ?: string }) {
  const sites = useGet<Page<Site>>('/api/sites?limit=500');
  const [site, setSite] = useState(initialSite ?? '');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState(initialQ ?? '');
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q);
  const list = useGet<Page<Asset>>(`/api/assets${qs({ site_id: site, type, status, q: dq, limit: LIMIT, offset })}`);
  const [editing, setEditing] = useState<Asset | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const siteOptions = sites.data?.data.map((s) => ({ value: s.id, label: s.code })) ?? [];
  const fields: Field[] = [
    { name: 'asset_tag', label: 'Asset tag', required: true, placeholder: 'DC1-SW-010' },
    { name: 'hostname', label: 'Hostname' },
    { name: 'type', label: 'Type', type: 'select', required: true, options: opt(ASSET_TYPES) },
    { name: 'status', label: 'Status', type: 'select', required: true, options: opt(ASSET_STATUSES) },
    { name: 'vendor', label: 'Vendor', required: true },
    { name: 'model', label: 'Model', required: true },
    { name: 'serial', label: 'Serial' },
    { name: 'site_id', label: 'Site', type: 'select', numeric: true, required: true, options: siteOptions },
    { name: 'purchased_on', label: 'Purchased on', type: 'date' },
    { name: 'warranty_until', label: 'Warranty until', type: 'date' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ];
  const reset = () => setOffset(0);

  return (
    <section>
      <div className="toolbar">
        <h1>Assets</h1>
        <select aria-label="Filter by site" value={site} onChange={(e) => { setSite(e.target.value); reset(); }}>
          <option value="">All sites</option>
          {siteOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <select aria-label="Filter by type" value={type} onChange={(e) => { setType(e.target.value); reset(); }}>
          <option value="">All types</option>
          {opt(ASSET_TYPES).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <select aria-label="Filter by status" value={status} onChange={(e) => { setStatus(e.target.value); reset(); }}>
          <option value="">All statuses</option>
          {opt(ASSET_STATUSES).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <input type="search" placeholder="Tag, hostname, serial, model, notes" value={q} onChange={(e) => { setQ(e.target.value); reset(); }} />
        <ExportButton resource="assets" filters={{ site_id: site, type, status, q: dq }} />
        <button data-write className="ghost" onClick={() => setImporting(true)}>⇧ Import CSV</button>
        <button data-write className="primary" onClick={() => setEditing('new')}>+ Asset</button>
      </div>
      <ErrorBox error={list.error ?? error} />
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Tag</th><th>Hostname</th><th>Type</th><th>Status</th><th>Vendor / model</th><th>Serial</th><th>Site</th><th>Warranty</th><th>Addresses</th><th /></tr></thead>
          <tbody>
            {list.data?.data.map((a) => (
              <tr key={a.id}>
                <td className="mono">{a.asset_tag}</td><td className="nowrap">{a.hostname ?? '—'}</td><td>{a.type.replace('_', ' ')}</td>
                <td><Badge value={a.status} /></td><td>{a.vendor} {a.model}</td><td className="mono small">{a.serial ?? '—'}</td>
                <td>{a.site_code}</td>
                <td className={a.warranty_expired ? 'danger' : ''}>{a.warranty_until ?? '—'}</td>
                <td className="mono small">{a.addresses.map((ip) => <div key={ip.id}>{ip.address}{ip.interface && <span className="muted"> {ip.interface}</span>}</div>)}</td>
                <td className="actions">
                  <button data-write className="ghost" onClick={() => setEditing(a)}>Edit</button>
                  <button data-write className="ghost danger" onClick={() => confirmAndRun(`Delete ${a.asset_tag}? Its ${a.addresses.length} address(es) stay, unlinked.`, () => api.del(`/api/assets/${a.id}`), setError).then((ok) => ok && list.reload())}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.data?.data.length === 0 && <p className="muted pad">No assets match.</p>}
      </div>
      {list.data && <Pager total={list.data.total} limit={LIMIT} offset={offset} onChange={setOffset} />}
      {editing && (
        <FormModal
          title={editing === 'new' ? 'New asset' : `Edit ${editing.asset_tag}`}
          fields={fields}
          initial={editing === 'new' ? { type: 'router', status: 'in_service', site_id: site } : editing}
          onClose={() => setEditing(null)}
          onSubmit={async (v) => {
            if (editing === 'new') await api.post('/api/assets', v);
            else {
              const changes = diff(editing, v);
              if (Object.keys(changes).length) await api.patch(`/api/assets/${editing.id}`, changes);
            }
            setError(null);
            list.reload();
          }}
        />
      )}
      {importing && <ImportAssetsDialog onClose={() => setImporting(false)} onDone={list.reload} />}
    </section>
  );
}
