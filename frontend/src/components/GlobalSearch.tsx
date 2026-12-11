import { useEffect, useRef, useState } from 'react';
import { ApiError, csvApi, type SearchHit } from '../api';
import { useDebounced } from '../hooks';

const KIND_LABEL: Record<SearchHit['kind'], string> = { site: 'Site', vlan: 'VLAN', subnet: 'Subnet', ip_address: 'IP', asset: 'Asset' };

/** True when a keystroke belongs to a field the user is typing in, so the "/" hotkey must not steal it. */
export const isTypingTarget = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/** Topbar search across every resource. "/" focuses it, arrows move, Enter opens, Esc closes. */
export function GlobalSearch() {
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const dq = useDebounced(q.trim(), 200);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
      if (document.querySelector('dialog[open]')) return; // a modal owns the keyboard
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (dq.length < 2) { setHits([]); setError(null); return; }
    const ctl = new AbortController();
    csvApi.search(dq, ctl.signal).then(
      (r) => { setHits(r.results); setActive(0); setError(null); },
      (err: unknown) => { if ((err as Error).name !== 'AbortError') setError(err instanceof ApiError ? err.summary : String(err)); },
    );
    return () => ctl.abort();
  }, [dq]);

  const go = (hit: SearchHit | undefined) => {
    if (!hit) return;
    window.location.hash = hit.href.slice(1);
    setOpen(false);
    setQ('');
    input.current?.blur();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); go(hits[active]); }
    else if (e.key === 'Escape') { setOpen(false); input.current?.blur(); }
  };
  const show = open && dq.length >= 2;

  return (
    <div className="gsearch">
      <input
        ref={input}
        type="search"
        role="combobox"
        aria-expanded={show}
        aria-controls="gsearch-list"
        aria-activedescendant={show && hits[active] ? `gs-${active}` : undefined}
        aria-label="Search everything (press /)"
        placeholder="Search…  /"
        maxLength={100}
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {show && (
        <ul id="gsearch-list" role="listbox" className="gsearch-list">
          {error && <li className="error">{error}</li>}
          {!error && hits.length === 0 && <li className="muted">No matches</li>}
          {hits.map((h, i) => (
            <li
              key={`${h.kind}-${h.id}`}
              id={`gs-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseDown={(e) => { e.preventDefault(); go(h); }} // before blur closes the list
              onMouseEnter={() => setActive(i)}
            >
              <span className="kind">{KIND_LABEL[h.kind]}</span>
              <span className="mono">{h.label}</span>
              {h.detail && <span className="muted small">{h.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
