import { useState } from 'react';
import { ApiError, csvApi, qs, type ImportResult } from '../api';
import { ErrorBox, Modal } from './ui';

const msg = (err: unknown) => (err instanceof ApiError ? err.summary : String(err));

/** Downloads the resource's CSV export with the same filters the table shows. */
export function ExportButton({ resource, filters = {} }: { resource: string; filters?: Record<string, string | number | null | undefined> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try { await csvApi.download(`/api/${resource}/export.csv${qs(filters)}`, resource); } catch (err) { setError(msg(err)); } finally { setBusy(false); }
  };
  return (
    <>
      <button className="ghost" disabled={busy} onClick={() => void run()} title="Download as CSV (filters applied)">⇩ CSV</button>
      {error && <ErrorBox error={error} />}
    </>
  );
}

/** Two-step asset import: a dry run shows what would change (or every bad row), then the same file is committed. */
export function ImportAssetsDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (dryRun: boolean) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const r = await csvApi.importAssets(file, dryRun);
      if (dryRun) setPreview(r);
      else { onDone(); onClose(); }
    } catch (err) {
      setPreview(null);
      setError(err instanceof ApiError && err.details?.length
        ? `${err.message}\n${err.details.slice(0, 20).map((d) => `${d.path}: ${d.message}`).join('\n')}${err.details.length > 20 ? `\n…and ${err.details.length - 20} more` : ''}`
        : msg(err));
    } finally { setBusy(false); }
  };

  return (
    <Modal title="Import assets from CSV" onClose={onClose}>
      <div className="form">
        <p className="muted small">
          Columns as in the CSV export; <code>asset_tag, type, vendor, model, site_code</code> are required. Rows are matched on
          asset_tag: existing assets are updated, new ones created. Nothing is written if any row is invalid.
        </p>
        <label htmlFor="csv-file"><span>CSV file (max 5000 rows, 2 MB)</span>
          <input id="csv-file" type="file" accept=".csv,text/csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPreview(null); setError(null); }} />
        </label>
        {error && <pre className="error import-errors" role="alert">{error}</pre>}
        {preview && (
          <p role="status">Dry run: <strong>{preview.created}</strong> new, <strong>{preview.updated}</strong> to update. Nothing written yet.</p>
        )}
        <footer>
          <button className="ghost" disabled={!file || busy} onClick={() => void run(true)}>Check file</button>
          <button className="primary" disabled={!preview || busy} onClick={() => void run(false)}>Import</button>
        </footer>
      </div>
    </Modal>
  );
}
