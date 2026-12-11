#!/usr/bin/env node
// End-to-end smoke test against a running stack. Zero dependencies (Node >= 20 fetch).
//   Through nginx (full checks):  node scripts/smoke.mjs https://localhost:8443 http://localhost:8080
//   API only (e.g. dev-lite):     node scripts/smoke.mjs http://localhost:3000
// Env: API_TOKEN (required for the write checks), SMOKE_INSECURE=1 to accept a self-signed cert.
// Creates its own uniquely named site/subnet/IP and deletes them again, even on failure.
const [base = 'https://localhost:8443', httpBase] = process.argv.slice(2);
const token = process.env.API_TOKEN ?? '';
if (process.env.SMOKE_INSECURE === '1') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const edge = base.startsWith('https://');

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  -> ${detail}`}`);
  if (!ok) failed++;
};
const req = async (path, { method = 'GET', body, auth = false, root = base } = {}) => {
  const headers = { accept: 'application/json' };
  if (body) headers['content-type'] = 'application/json';
  if (auth) headers.authorization = `Bearer ${token}`;
  const res = await fetch(root + path, { method, headers, body: body && JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, headers: res.headers, text, json };
};
// fetch folds repeated headers into "a, b"; a duplicated HSTS/nosniff means two layers both set it.
const single = (h, name) => { const v = h.get(name); return v !== null && !v.includes(','); };

const cleanup = [];
try {
  const health = await req('/health');
  check('GET /health is 200 and ready', health.status === 200 && health.json?.status === 'ok' && health.json?.database?.status === 'ok', `${health.status} ${health.text.slice(0, 200)}`);
  check('anonymous /health hides process detail', health.json && !('process' in health.json) && !('pool' in health.json), Object.keys(health.json ?? {}).join(','));
  const auditAnon = await req('/api/audit?limit=1');
  check('GET /api/audit without token is 401', auditAnon.status === 401, String(auditAnon.status));
  if (token) {
    const auditOk = await req('/api/audit?limit=1', { auth: true });
    check('GET /api/audit with token is 200', auditOk.status === 200 && Array.isArray(auditOk.json?.data), `${auditOk.status} ${auditOk.text.slice(0, 200)}`);
  }
  const live = await req('/health/live');
  check('GET /health/live is 200', live.status === 200, String(live.status));
  const docs = await req('/api/docs/');
  check('GET /api/docs/ serves Swagger UI', docs.status === 200 && /swagger/i.test(docs.text), String(docs.status));

  if (edge) {
    const shell = await req('/');
    const csp = shell.headers.get('content-security-policy') ?? '';
    check('SPA shell is 200 HTML', shell.status === 200 && /<div id="root"/.test(shell.text), String(shell.status));
    check('SPA CSP blocks inline script and framing', /script-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp), csp);
    check('SPA sends exactly one HSTS header', single(shell.headers, 'strict-transport-security'), shell.headers.get('strict-transport-security') ?? 'missing');
    const api = await req('/api/sites?limit=1');
    check('API sends exactly one HSTS header', single(api.headers, 'strict-transport-security'), api.headers.get('strict-transport-security') ?? 'missing');
    check('API sends exactly one nosniff header', single(api.headers, 'x-content-type-options'), api.headers.get('x-content-type-options') ?? 'missing');
    check('nginx version is hidden', !/\d/.test(api.headers.get('server') ?? ''), api.headers.get('server') ?? '');
    if (httpBase) {
      const redir = await req('/health?x=1', { root: httpBase });
      const expected = `${base}/health?x=1`;
      check('HTTP redirects to the HTTPS port (301)', redir.status === 301 && redir.headers.get('location') === expected, `${redir.status} ${redir.headers.get('location')} (want ${expected})`);
    }
  }

  const anon = await req('/api/sites', { method: 'POST', body: { code: 'NOPE', name: 'x' } });
  check('write without token is 401', anon.status === 401, String(anon.status));

  if (!token) {
    check('API_TOKEN set for write checks', false, 'export API_TOKEN to run the write checks');
  } else {
    const code = `SMK-${Date.now().toString(36).slice(-6).toUpperCase()}`;
    const site = await req('/api/sites', { method: 'POST', auth: true, body: { code, name: 'smoke test site' } });
    check('create site is 201', site.status === 201 && site.json?.id, `${site.status} ${site.text.slice(0, 200)}`);
    if (site.json?.id) cleanup.unshift(`/api/sites/${site.json.id}`);
    // 198.18.0.0/15 is the RFC 2544 benchmark range: never in seed data or real use.
    const octet = Math.floor(Math.random() * 250) + 1;
    const cidr = `198.18.${octet}.0/29`;
    const sn = await req('/api/subnets', { method: 'POST', auth: true, body: { site_id: site.json?.id, cidr, gateway: `198.18.${octet}.1` } });
    check('create subnet is 201', sn.status === 201 && sn.json?.id, `${sn.status} ${sn.text.slice(0, 200)}`);
    if (sn.json?.id) {
      cleanup.unshift(`/api/subnets/${sn.json.id}`);
      const overlap = await req('/api/subnets', { method: 'POST', auth: true, body: { site_id: site.json.id, cidr: `198.18.${octet}.0/30` } });
      check('overlapping subnet is 409', overlap.status === 409, `${overlap.status} ${overlap.text.slice(0, 200)}`);
      const nf = await req(`/api/subnets/${sn.json.id}/next-free`);
      check('next-free skips network and gateway', nf.json?.address === `198.18.${octet}.2`, nf.text.slice(0, 200));
      const ip = await req(`/api/subnets/${sn.json.id}/allocate`, { method: 'POST', auth: true, body: { hostname: 'smoke' } });
      check('allocate returns the next free address', ip.status === 201 && ip.json?.address === `198.18.${octet}.2`, `${ip.status} ${ip.text.slice(0, 200)}`);
      if (ip.json?.id) cleanup.unshift(`/api/ip-addresses/${ip.json.id}`);
    }
  }
} catch (err) {
  check('stack reachable', false, err.cause?.code ?? err.message);
} finally {
  for (const path of cleanup) {
    const del = await req(path, { method: 'DELETE', auth: true }).catch((e) => ({ status: e.message }));
    check(`cleanup DELETE ${path}`, del.status === 204, String(del.status));
  }
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;   // not process.exit(): open keep-alive sockets abort libuv on Windows
