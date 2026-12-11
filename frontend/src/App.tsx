import { useEffect, useState } from 'react';
import { AUTH_EVENT, ApiError, actorStore, authApi, authEvents, hasRole, tokenStore, type Me } from './api';
import { useHashRoute } from './hooks';
import { Dashboard } from './views/Dashboard';
import { Sites } from './views/Sites';
import { Vlans } from './views/Vlans';
import { Subnets } from './views/Subnets';
import { SubnetDetail } from './views/SubnetDetail';
import { Assets } from './views/Assets';
import { Audit } from './views/Audit';
import { Users } from './views/Users';
import { Modal } from './components/ui';
import { GlobalSearch } from './components/GlobalSearch';

const NAV = [
  ['', 'Overview'], ['subnets', 'Subnets'], ['vlans', 'VLANs'], ['assets', 'Assets'], ['sites', 'Sites'], ['audit', 'Audit'], ['users', 'Users'],
] as const;

function params(): URLSearchParams {
  const i = window.location.hash.indexOf('?');
  return new URLSearchParams(i >= 0 ? window.location.hash.slice(i + 1) : '');
}

const errText = (err: unknown) => (err instanceof ApiError ? err.summary : String(err));

function SignInDialog({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'account' | 'token'>('account');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [value, setValue] = useState(tokenStore.get().startsWith('ipam_s_') ? '' : tokenStore.get());
  const [actor, setActor] = useState(actorStore.get());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signIn = async () => {
    setBusy(true); setError(null);
    try { await authApi.login(username, password); onClose(); } catch (err) { setError(errText(err)); setPassword(''); } finally { setBusy(false); }
  };
  return (
    <Modal title="Sign in" onClose={onClose}>
      <div className="tabs">
        <button type="button" className={mode === 'account' ? 'active' : 'ghost'} onClick={() => setMode('account')}>Account</button>
        <button type="button" className={mode === 'token' ? 'active' : 'ghost'} onClick={() => setMode('token')}>API token</button>
      </div>
      {mode === 'account' ? (
        <form className="form" onSubmit={(e) => { e.preventDefault(); void signIn(); }}>
          {error && <div className="error">{error}</div>}
          <label htmlFor="user"><span>Username</span><input id="user" required autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
          <label htmlFor="pass"><span>Password</span><input id="pass" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <footer><button type="submit" className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button></footer>
        </form>
      ) : (
        <form className="form" onSubmit={(e) => { e.preventDefault(); tokenStore.set(value); actorStore.set(actor); authEvents.dispatchEvent(new Event(AUTH_EVENT)); onClose(); }}>
          <p className="muted small">For automation and break-glass access: the server's shared <code>API_TOKEN</code> acts as admin. It is kept in this browser's local storage. Prefer a personal account so the audit log names you verifiably.</p>
          <label htmlFor="tok"><span>Token</span><input id="tok" type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} /></label>
          <label htmlFor="actor"><span>Your name (audit log, unverified)</span><input id="actor" maxLength={64} placeholder="e.g. jdoe" value={actor} onChange={(e) => setActor(e.target.value)} /></label>
          <footer><button type="submit" className="primary">Save</button></footer>
        </form>
      )}
    </Modal>
  );
}

function AccountDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const change = async () => {
    try { await authApi.changePassword(current, next); setCurrent(''); setNext(''); setMsg({ ok: true, text: 'Password changed; your other sessions were signed out.' }); } catch (err) { setMsg({ ok: false, text: errText(err) }); }
  };
  return (
    <Modal title={me.service ? 'Shared API token' : `Signed in as ${me.username}`} onClose={onClose}>
      <p className="muted small">Role: <strong>{me.role}</strong>{me.service ? ' (shared token: audit actor comes from X-Actor, unverified)' : ''}</p>
      {!me.service && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); void change(); }}>
          {msg && <div className={msg.ok ? 'muted small' : 'error'}>{msg.text}</div>}
          <label htmlFor="cur"><span>Current password</span><input id="cur" type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
          <label htmlFor="new"><span>New password (12–128)</span><input id="new" type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
          <footer><button type="submit" className="ghost">Change password</button></footer>
        </form>
      )}
      <footer><button type="button" className="warn-btn" onClick={() => { void authApi.logout().finally(onClose); }}>{me.service ? 'Forget token' : 'Sign out'}</button></footer>
    </Modal>
  );
}

export function App() {
  const route = useHashRoute();
  const [head = '', id] = route;
  const section = head.split('?')[0];
  const [dialog, setDialog] = useState<'signin' | 'account' | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  // Resolve who the stored credential is on load and whenever it changes (sign-in, sign-out, a dead session).
  useEffect(() => {
    let ctl = new AbortController();
    const load = () => {
      ctl.abort(); ctl = new AbortController();
      authApi.me(ctl.signal).then(setMe, (err: unknown) => { if ((err as Error).name !== 'AbortError') setMe(null); });
    };
    load();
    authEvents.addEventListener(AUTH_EVENT, load);
    return () => { ctl.abort(); authEvents.removeEventListener(AUTH_EVENT, load); };
  }, []);
  const p = params();
  const key = window.location.hash; // remount views when query params change via links

  let view;
  switch (section) {
    case 'subnets': view = id ? <SubnetDetail key={id} id={id.split('?')[0]} /> : <Subnets key={key} initialSite={p.get('site') ?? undefined} />; break;
    case 'vlans': view = <Vlans key={key} initialSite={p.get('site') ?? undefined} />; break;
    case 'assets': view = <Assets key={key} initialSite={p.get('site') ?? undefined} initialQ={p.get('q') ?? undefined} />; break;
    case 'sites': view = <Sites />; break;
    case 'audit': view = <Audit key={key} />; break;
    case 'users': view = <Users me={me} />; break;
    default: view = <Dashboard />;
  }

  return (
    <div className={hasRole(me, 'editor') ? 'shell' : 'shell read-only'}>
      <header className="topbar">
        <a href="#/" className="brand">IPAM<span>&amp; Assets</span></a>
        <nav>
          {NAV.filter(([path]) => (path === 'users' || path === 'audit' ? hasRole(me, 'admin') : true)).map(([path, label]) => (
            <a key={path} href={`#/${path}`} className={section === path ? 'active' : ''}>{label}</a>
          ))}
        </nav>
        <GlobalSearch />
        {me ? (
          <button className="ghost" onClick={() => setDialog('account')} title="Account">{me.service ? '🔑 API token' : `👤 ${me.username}`} · {me.role}</button>
        ) : (
          <button className="warn-btn" onClick={() => setDialog('signin')} title="Sign in for write access">🔒 Sign in</button>
        )}
      </header>
      <main>{view}</main>
      {dialog === 'signin' && <SignInDialog onClose={() => setDialog(null)} />}
      {dialog === 'account' && me && <AccountDialog me={me} onClose={() => setDialog(null)} />}
    </div>
  );
}
