import { useState } from 'react';
import { qs, tokenStore } from '../api';
import { useGet } from '../hooks';
import type { AuditEntity, AuditEntry, Page } from '../types';
import { Badge, ErrorBox, Pager } from '../components/ui';

const ENTITIES: AuditEntity[] = ['site', 'vlan', 'subnet', 'asset', 'ip_address'];
const LIMIT = 50;
const IGNORED = new Set(['created_at', 'updated_at']);

/** Field-level change list: only keys whose values differ between before and after. */
export function changes(e: Pick<AuditEntry, 'before' | 'after'>): string {
  const b = e.before ?? {};
  const a = e.after ?? {};
  const fmt = (v: unknown) => (v === null || v === undefined ? '∅' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  if (!e.before) return Object.entries(a).filter(([k, v]) => !IGNORED.has(k) && v !== null && k !== 'id').map(([k, v]) => `${k}=${fmt(v)}`).join(', ');
  if (!e.after) return Object.entries(b).filter(([k, v]) => !IGNORED.has(k) && v !== null && k !== 'id').map(([k, v]) => `${k}=${fmt(v)}`).join(', ');
  return [...new Set([...Object.keys(b), ...Object.keys(a)])]
    .filter((k) => !IGNORED.has(k) && JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .map((k) => `${k}: ${fmt(b[k])} → ${fmt(a[k])}`).join(', ');
}

export function Audit() {
  const [entity, setEntity] = useState('');
  const [offset, setOffset] = useState(0);
  const hasToken = Boolean(tokenStore.get());
  const list = useGet<Page<AuditEntry>>(hasToken ? `/api/audit${qs({ entity, limit: LIMIT, offset })}` : null);

  return (
    <section>
      <div className="toolbar">
        <h1>Audit log</h1>
        <select aria-label="Entity filter" value={entity} onChange={(e) => { setEntity(e.target.value); setOffset(0); }}>
          <option value="">All entities</option>
          {ENTITIES.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
      </div>
      {!hasToken && <p className="muted">The audit log is operator-only. Set the API token (top right) to view it.</p>}
      <ErrorBox error={list.error} />
      {list.data && (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>When</th><th>Action</th><th>Entity</th><th>Actor</th><th>Client</th><th>Change</th></tr></thead>
            <tbody>
              {list.data.data.map((e) => (
                <tr key={e.id}>
                  <td className="mono small" title={e.request_id ?? undefined}>{new Date(e.at).toLocaleString()}</td>
                  <td><Badge value={e.action} /></td>
                  <td className="mono">{e.entity} #{e.entity_id}</td>
                  <td>{e.actor ?? <span className="muted">—</span>}{e.actor && (e.actor_verified
                    ? <span className="small" title="Identity verified by the sign-in gateway"> ✓</span>
                    : <span className="muted small" title="Self-declared via X-Actor"> (self)</span>)}</td>
                  <td className="mono small">{e.client_ip ?? '—'}</td>
                  <td className="small">{changes(e) || <span className="muted">no field changes</span>}</td>
                </tr>
              ))}
              {!list.data.data.length && <tr><td colSpan={6} className="muted">No changes recorded.</td></tr>}
            </tbody>
          </table>
          <Pager total={list.data.total} limit={LIMIT} offset={offset} onChange={setOffset} />
        </div>
      )}
    </section>
  );
}
