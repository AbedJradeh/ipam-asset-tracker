import { useGet } from '../hooks';
import type { Health, Stats } from '../types';
import { ErrorBox, UtilBar, Badge } from '../components/ui';

const COUNT_LABELS: Record<keyof Stats['counts'], string> = {
  sites: 'Sites', vlans: 'VLANs', subnets: 'Subnets', assets: 'Assets', ip_addresses: 'IP addresses',
};

export function Dashboard() {
  const stats = useGet<Stats>('/api/stats');
  const health = useGet<Health>('/health');
  const s = stats.data;

  return (
    <section>
      <h1>Overview</h1>
      <ErrorBox error={stats.error} />
      {s && (
        <>
          <div className="cards">
            {(Object.keys(COUNT_LABELS) as (keyof Stats['counts'])[]).map((k) => (
              <div className="card stat" key={k}><span className="muted">{COUNT_LABELS[k]}</span><strong>{s.counts[k].toLocaleString()}</strong></div>
            ))}
          </div>
          <div className="grid2">
            <div className="card">
              <h2>Most utilized subnets</h2>
              <table>
                <thead><tr><th>Subnet</th><th>Site</th><th>Used</th><th>Utilization</th></tr></thead>
                <tbody>
                  {s.top_utilized_subnets.map((t) => (
                    <tr key={t.id}>
                      <td><a href={`#/subnets/${t.id}`} className="mono">{t.cidr}</a><div className="muted small">{t.description}</div></td>
                      <td>{t.site_code}</td>
                      <td className="mono">{t.used}/{t.usable}</td>
                      <td><UtilBar value={t.utilization} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card">
              <h2>Warranty attention <span className="muted small">(expired or ≤ 90 days)</span></h2>
              {s.warranty_attention.length === 0 ? <p className="muted">All in-service and spare hardware is covered.</p> : (
                <table>
                  <thead><tr><th>Asset</th><th>Hostname</th><th>Warranty until</th></tr></thead>
                  <tbody>
                    {s.warranty_attention.map((a) => (
                      <tr key={a.id}>
                        <td className="mono">{a.asset_tag}</td><td>{a.hostname ?? '—'}</td>
                        <td className={a.warranty_until < new Date().toISOString().slice(0, 10) ? 'danger' : 'warn'}>{a.warranty_until}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <h2>Assets by status</h2>
              <div className="chips">
                {Object.entries(s.assets_by_status).map(([k, v]) => <span key={k}><Badge value={k} /> {v}</span>)}
              </div>
            </div>
          </div>
        </>
      )}
      <div className="card">
        <h2>Service health</h2>
        <ErrorBox error={health.error && !health.data ? health.error : null} />
        {health.data && (
          <dl className="kv">
            <dt>Status</dt><dd><Badge value={health.data.status} /></dd>
            <dt>Version</dt><dd className="mono">{health.data.version}</dd>
            <dt>Database</dt><dd><Badge value={health.data.database.status} /> {health.data.database.latency_ms != null && `${health.data.database.latency_ms} ms`}</dd>
            {health.data.process
              ? <><dt>Process</dt><dd className="mono">{health.data.process.node} · up {Math.round(health.data.process.uptime_s / 60)} min · {health.data.process.rss_mb} MB RSS</dd></>
              : <><dt>Process</dt><dd className="muted small">detail needs the API token</dd></>}
          </dl>
        )}
        <p className="muted small">Full API reference: <a href="/api/docs/" target="_blank" rel="noreferrer">/api/docs</a></p>
      </div>
    </section>
  );
}
