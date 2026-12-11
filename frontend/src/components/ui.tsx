import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../api';

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error" role="alert">{error}</div> : null;
}

export function UtilBar({ value }: { value: number }) {
  const level = value >= 90 ? 'crit' : value >= 75 ? 'warn' : 'ok';
  return (
    <div className="util" title={`${value}%`}>
      <div className={`util-fill ${level}`} style={{ width: `${Math.min(100, value)}%` }} />
      <span>{value.toFixed(value < 10 && value > 0 ? 2 : 1)}%</span>
    </div>
  );
}

export function Badge({ value }: { value: string }) {
  return <span className={`badge b-${value}`}>{value.replace('_', ' ')}</span>;
}

export function Pager({ total, limit, offset, onChange }: { total: number; limit: number; offset: number; onChange: (o: number) => void }) {
  if (total <= limit) return <div className="pager muted">{total} total</div>;
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.ceil(total / limit);
  return (
    <div className="pager">
      <button disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>‹ Prev</button>
      <span className="muted">Page {page} / {pages} · {total} total</span>
      <button disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>Next ›</button>
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} className="modal" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header><h2>{title}</h2><button className="ghost" aria-label="Close" onClick={onClose}>✕</button></header>
      {children}
    </dialog>
  );
}

export type Field = {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'date' | 'select' | 'textarea' | 'password';
  options?: { value: string | number; label: string }[];
  required?: boolean;
  placeholder?: string;
  numeric?: boolean; // select whose values are ids
  min?: number;
  max?: number;
};
export type Values = Record<string, string | number | null>;

/** Converts raw input strings into API values: '' -> null, numeric fields -> number. */
export function toApiValues(fields: Field[], raw: Record<string, string>): Values {
  const out: Values = {};
  for (const f of fields) {
    const v = (raw[f.name] ?? '').trim();
    if (v === '') out[f.name] = null;
    else out[f.name] = f.type === 'number' || f.numeric ? Number(v) : v;
  }
  return out;
}

export function FormModal({ title, fields, initial, submitLabel = 'Save', onSubmit, onClose }: {
  title: string;
  fields: Field[];
  initial?: object;
  submitLabel?: string;
  onSubmit: (values: Values) => Promise<void>;
  onClose: () => void;
}) {
  const [raw, setRaw] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => {
      const v = (initial as Record<string, unknown> | undefined)?.[f.name];
      return [f.name, v == null ? '' : String(v)];
    })),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(toApiValues(fields, raw));
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.summary : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="form">
        {fields.map((f) => {
          const common = {
            id: `f-${f.name}`, name: f.name, required: f.required, value: raw[f.name],
            onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
              setRaw((r) => ({ ...r, [f.name]: e.target.value })),
          };
          return (
            <label key={f.name} htmlFor={common.id}>
              <span>{f.label}{f.required && ' *'}</span>
              {f.type === 'select' ? (
                <select {...common}>
                  {!f.required && <option value="">—</option>}
                  {f.required && raw[f.name] === '' && <option value="" disabled>Select…</option>}
                  {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : f.type === 'textarea' ? (
                <textarea {...common} rows={3} maxLength={2000} placeholder={f.placeholder} />
              ) : (
                <input {...common} type={f.type ?? 'text'} min={f.min} max={f.max} placeholder={f.placeholder} />
              )}
            </label>
          );
        })}
        <ErrorBox error={error} />
        <footer>
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
        </footer>
      </form>
    </Modal>
  );
}

/** Runs a destructive action after confirm(), surfacing API errors to the caller's error slot. */
export async function confirmAndRun(message: string, action: () => Promise<void>, onError: (msg: string) => void): Promise<boolean> {
  if (!window.confirm(message)) return false;
  try {
    await action();
    return true;
  } catch (err) {
    onError(err instanceof ApiError ? err.summary : String(err));
    return false;
  }
}
