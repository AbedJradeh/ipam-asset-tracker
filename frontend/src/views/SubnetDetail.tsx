import { useState } from 'react';
import { api, diff, qs } from '../api';
import { useDebounced, useGet } from '../hooks';
import { IP_STATUSES, type Asset, type IpAddress, type Page, type Subnet } from '../types';
import { Badge, ErrorBox, FormModal, Pager, UtilBar, confirmAndRun, type Field } from '../components/ui';
import { fmtUsable, useSubnetFields } from './Subnets';
import { ExportButton } from '../components/CsvTools';

const LIMIT = 100;
const statusOptions = IP_STATUSES.map((s) => ({ value: s, label: s }));

export function SubnetDetail({ id }: { id: string }) {
  const subnet = useGet<Subnet>(`/api/subnets/${id}`);
  const next = useGet<{ address: string | null }>(`/api/subnets/${id}/next-free`);
  const assets = useGet<Page<Asset>>('/api/assets?limit=500');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q);
  const ips = useGet<Page<IpAddress>>(`/api/ip-addresses${qs({ subnet_id: id, q: dq, status, limit: LIMIT, offset })}`);
  const [modal, setModal] = useState<'allocate' | 'manual' | 'edit-subnet' | IpAddress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const { fields: subnetFields } = useSubnetFields(subnet.data?.site_id ?? null);

  const s = subnet.data;
  const refresh = () => { subnet.reload(); next.reload(); ips.reload(); };
  const assetOptions = assets.data?.data.map((a) => ({ value: a.id, label: `${a.asset_tag}${a.hostname ? ` (${a.hostname})` : ''}` })) ?? [];
  const ipFields: Field[] = [
    { name: 'status', label: 'Status', type: 'select', required: true, options: statusOptions },
    { name: 'hostname', label: 'Hostname' },
    { name: 'asset_id', label: 'Asset', type: 'select', numeric: true, options: assetOptions },
    { name: 'interface', label: 'Interface', placeholder: 'ether1' },
    { name: 'description', label: 'Description' },
  ];
  const addressField: Field = { name: 'address', label: 'Address', required: true, placeholder: next.data?.address ?? '' };

  if (subnet.error) return <section><a href="#/subnets">← Subnets</a><ErrorBox error={subnet.error} /></section>;
  if (!s) return <section className="muted">Loading…</section>;

  return (
    <section>
      <a href="#/subnets">← Subnets</a>
      <div className="toolbar">
        <h1 className="mono">{s.cidr}</h1>
        <button data-write onClick={() => setModal('edit-subnet')}>Edit</button>
        <button data-write className="ghost danger" onClick={() => confirmAndRun(`Delete ${s.cidr} and all ${s.used} addresses in it?`, () => api.del(`/api/subnets/${s.id}`), setError).then((ok) => { if (ok) window.location.hash = '#/subnets'; })}>Delete</button>
      </div>
      <div className="card">
        <dl className="kv">
          <dt>Site</dt><dd>{s.site_code}</dd>
          <dt>VLAN</dt><dd>{s.vid != null ? `${s.vid} — ${s.vlan_name}` : '—'}</dd>
          <dt>Gateway</dt><dd className="mono">{s.gateway ?? '—'}</dd>
          <dt>Description</dt><dd>{s.description ?? '—'}</dd>
          <dt>Usage</dt><dd><span className="mono">{s.used} / {fmtUsable(s)}</span> <UtilBar value={s.utilization} /></dd>
          <dt>Next free</dt><dd className="mono">{next.data ? next.data.address ?? <span className="danger">exhausted</span> : '…'}</dd>
        </dl>
        <div className="row">
          <button data-write className="primary" disabled={!next.data?.address} onClick={() => setModal('allocate')}>Allocate next free</button>
          <button data-write onClick={() => setModal('manual')}>Register specific address</button>
        </div>
        {flash && <div className="ok" role="status">{flash}</div>}
      </div>
      <ErrorBox error={error ?? ips.error} />
      <div className="toolbar">
        <h2>Addresses</h2>
        <select aria-label="Filter by status" value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>
          <option value="">All statuses</option>
          {statusOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <input type="search" placeholder="Search address, hostname, description" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
        <ExportButton resource="ip-addresses" filters={{ subnet_id: id, q: dq, status }} />
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Address</th><th>Status</th><th>Hostname</th><th>Asset</th><th>Interface</th><th>Description</th><th /></tr></thead>
          <tbody>
            {ips.data?.data.map((ip) => (
              <tr key={ip.id}>
                <td className="mono">{ip.address}</td><td><Badge value={ip.status} /></td><td>{ip.hostname ?? '—'}</td>
                <td>{ip.asset_tag ? <a href={`#/assets?q=${encodeURIComponent(ip.asset_tag)}`} className="mono">{ip.asset_tag}</a> : '—'}</td>
                <td className="mono">{ip.interface ?? '—'}</td><td className="muted">{ip.description ?? '—'}</td>
                <td className="actions">
                  <button data-write className="ghost" onClick={() => setModal(ip)}>Edit</button>
                  <button data-write className="ghost danger" onClick={() => confirmAndRun(`Release ${ip.address}?`, () => api.del(`/api/ip-addresses/${ip.id}`), setError).then((ok) => ok && refresh())}>Release</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {ips.data?.data.length === 0 && <p className="muted pad">No addresses match.</p>}
      </div>
      {ips.data && <Pager total={ips.data.total} limit={LIMIT} offset={offset} onChange={setOffset} />}

      {modal === 'allocate' && (
        <FormModal title={`Allocate in ${s.cidr}`} submitLabel="Allocate" fields={ipFields} initial={{ status: 'assigned' }} onClose={() => setModal(null)}
          onSubmit={async (v) => {
            const ip = await api.post<IpAddress>(`/api/subnets/${s.id}/allocate`, v);
            setFlash(`Allocated ${ip.address}`);
            refresh();
          }} />
      )}
      {modal === 'manual' && (
        <FormModal title={`Register address in ${s.cidr}`} submitLabel="Register" fields={[addressField, ...ipFields]} initial={{ status: 'assigned', address: next.data?.address ?? '' }} onClose={() => setModal(null)}
          onSubmit={async (v) => {
            const ip = await api.post<IpAddress>('/api/ip-addresses', { ...v, subnet_id: s.id });
            setFlash(`Registered ${ip.address}`);
            refresh();
          }} />
      )}
      {modal === 'edit-subnet' && (
        <FormModal title={`Edit ${s.cidr}`} fields={subnetFields} initial={s} onClose={() => setModal(null)}
          onSubmit={async (v) => {
            const changes = diff(s, v);
            if (Object.keys(changes).length) await api.patch(`/api/subnets/${s.id}`, changes);
            refresh();
          }} />
      )}
      {modal && typeof modal === 'object' && (
        <FormModal title={`Edit ${modal.address}`} fields={[{ ...addressField, placeholder: '' }, ...ipFields]} initial={modal} onClose={() => setModal(null)}
          onSubmit={async (v) => {
            const changes = diff(modal, v);
            if (Object.keys(changes).length) await api.patch(`/api/ip-addresses/${modal.id}`, changes);
            refresh();
          }} />
      )}
    </section>
  );
}
