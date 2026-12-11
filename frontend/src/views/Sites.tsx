import { useState } from 'react';
import { api, diff } from '../api';
import { useGet } from '../hooks';
import type { Page, Site } from '../types';
import { ErrorBox, FormModal, confirmAndRun, type Field } from '../components/ui';
import { ExportButton } from '../components/CsvTools';

const fields: Field[] = [
  { name: 'code', label: 'Code', required: true, placeholder: 'DC2' },
  { name: 'name', label: 'Name', required: true },
  { name: 'address', label: 'Address' },
];

export function Sites() {
  const list = useGet<Page<Site>>('/api/sites?limit=500');
  const [editing, setEditing] = useState<Site | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <section>
      <div className="toolbar"><h1>Sites</h1><ExportButton resource="sites" /><button data-write className="primary" onClick={() => setEditing('new')}>+ Site</button></div>
      <ErrorBox error={list.error ?? error} />
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Code</th><th>Name</th><th>Address</th><th>VLANs</th><th>Subnets</th><th>Assets</th><th /></tr></thead>
          <tbody>
            {list.data?.data.map((s) => (
              <tr key={s.id}>
                <td className="mono">{s.code}</td><td>{s.name}</td><td className="muted">{s.address ?? '—'}</td>
                <td><a href={`#/vlans?site=${s.id}`}>{s.vlan_count}</a></td>
                <td><a href={`#/subnets?site=${s.id}`}>{s.subnet_count}</a></td>
                <td><a href={`#/assets?site=${s.id}`}>{s.asset_count}</a></td>
                <td className="actions">
                  <button data-write className="ghost" onClick={() => setEditing(s)}>Edit</button>
                  <button data-write className="ghost danger" onClick={() => confirmAndRun(`Delete site ${s.code}?`, () => api.del(`/api/sites/${s.id}`), setError).then((ok) => ok && list.reload())}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <FormModal
          title={editing === 'new' ? 'New site' : `Edit ${editing.code}`}
          fields={fields}
          initial={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSubmit={async (v) => {
            if (editing === 'new') await api.post('/api/sites', v);
            else {
              const changes = diff(editing, v);
              if (Object.keys(changes).length) await api.patch(`/api/sites/${editing.id}`, changes);
            }
            setError(null);
            list.reload();
          }}
        />
      )}
    </section>
  );
}
