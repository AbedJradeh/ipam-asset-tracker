// RFC 4180 CSV without a dependency: quoted fields, "" escapes, CRLF/LF, embedded newlines.
import { HttpError } from './errors.js';

/**
 * Parses CSV text into an array of row arrays. Throws 400 on an unterminated quote.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // Excel writes a BOM
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i += 1; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') { row.push(field); field = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (quoted) throw new HttpError(400, 'CSV: unterminated quoted field');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === '')); // drop blank lines
}

// Spreadsheet formula injection (CWE-1236): a cell starting with = + - @ TAB CR runs as a formula in Excel/Sheets.
const FORMULA = /^[=+\-@\t\r]/;

/** One CSV cell: null/undefined -> empty, formula-looking text defused with a leading ', quoted when needed. */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (FORMULA.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** @param {string[]} columns @param {object[]} rows */
export const toCsv = (columns, rows) =>
  `${[columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\r\n')}\r\n`;
