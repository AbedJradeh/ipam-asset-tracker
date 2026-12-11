import { useState } from 'react';
import { api, type Me, type Role } from '../api';
import { useGet } from '../hooks';
import type { UserAccount } from '../types';
import { Badge, ErrorBox, FormModal, confirmAndRun, type Field } from '../components/ui';

const ROLE_OPTIONS = (['viewer', 'editor', 'admin'] as Role[]).map((r) => ({ value: r, label: r }));
const PW_HINT = '12–128 characters';
const createFields: Field[] = [
  { name: 'username', label: 'Username', required: true, placeholder: 'jdoe' },
  { name: 'password', label: 'Initial password', type: 'password', required: true, placeholder: PW_HINT },
  { name: 'role', label: 'Role', type: 'select', required: true, options: ROLE_OPTIONS },
];
const editFields: Field[] = [
  { name: 'role', label: 'Role', type: 'select', required: true, options: ROLE_OPTIONS },
  { name: 'password', label: 'Reset password (blank = keep)', type: 'password', placeholder: PW_HINT },
];

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

/** Admin-only account management; the API enforces the role and the last-admin guard. */
export function Users({ me }: { me: Me | null }) {
  const list = useGet<{ data: UserAccount[]; total: number }>('/api/users');
  const [editing, setEditing] = useState<UserAccount | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = (msg: string, fn: () => Promise<unknown>) =>
    confirmAndRun(msg, async () => { await fn(); }, setError).then((ok) => { if (ok) { setError(null); list.reload(); } });

  return (
    <section>
      <div className="toolbar"><h1>Users</h1><button className="primary" onClick={() => setEditing('new')}>+ User</button></div>
      <ErrorBox error={list.error ?? error} />
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Username</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Sessions</th><th /></tr></thead>
          <tbody>
            {list.data?.data.map((u) => {
              const locked = Boolean(u.locked_until && new Date(u.locked_until) > new Date());
              const self = me?.id === u.id;
              return (
                <tr key={u.id}>
                  <td className="mono">{u.username}{self && <span className="muted small"> (you)</span>}</td>
                  <td><Badge value={u.role} /></td>
                  <td>{!u.active ? <Badge value="disabled" /> : locked ? <Badge value="locked" /> : <span className="muted">active</span>}</td>
                  <td className="muted">{when(u.last_login_at)}</td>
                  <td>{u.active_sessions}</td>
                  <td className="actions">
                    <button className="ghost" onClick={() => setEditing(u)}>Edit</button>
                    {locked && <button className="ghost" onClick={() => act(`Unlock ${u.username}?`, () => api.patch(`/api/users/${u.id}`, { unlock: true }))}>Unlock</button>}
                    <button className="ghost" onClick={() => act(`${u.active ? 'Disable' : 'Enable'} ${u.username}?${u.active ? ' Their sessions end now.' : ''}`, () => api.patch(`/api/users/${u.id}`, { active: !u.active }))}>
                      {u.active ? 'Disable' : 'Enable'}
                    </button>
                    <button className="ghost danger" onClick={() => act(`Delete user ${u.username}? Audit history keeps the name.`, () => api.del(`/api/users/${u.id}`))}>Delete</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editing && (
        <FormModal
          title={editing === 'new' ? 'New user' : `Edit ${editing.username}`}
          fields={editing === 'new' ? createFields : editFields}
          initial={editing === 'new' ? { role: 'viewer' } : { role: editing.role }}
          submitLabel={editing === 'new' ? 'Create' : 'Save'}
          onClose={() => setEditing(null)}
          onSubmit={async (v) => {
            if (editing === 'new') await api.post('/api/users', v);
            else {
              const body: Record<string, unknown> = {};
              if (v.role !== editing.role) body.role = v.role;
              if (v.password) body.password = v.password;
              if (Object.keys(body).length) await api.patch(`/api/users/${editing.id}`, body);
            }
            setError(null);
            list.reload();
          }}
        />
      )}
    </section>
  );
}
