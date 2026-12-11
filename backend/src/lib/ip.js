// IPv4/IPv6 math on BigInt. Pure functions, no DB access.

export function parseIp(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (s.includes(':')) return parseV6(s);
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let v = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255 || (p.length > 1 && p[0] === '0')) return null;
    v = (v << 8n) | BigInt(n);
  }
  return { family: 4, value: v };
}

function parseV6(s) {
  if (!/^[0-9a-fA-F:.]+$/.test(s) || (s.match(/::/g) || []).length > 1) return null;
  let tail = [];
  let str = s;
  // embedded IPv4 suffix (::ffff:10.0.0.1)
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    const v4 = parseIp(m[2]);
    if (!v4) return null;
    tail = [Number(v4.value >> 16n), Number(v4.value & 0xffffn)];
    str = m[1].endsWith('::') ? m[1] : m[1].slice(0, -1);
  }
  const [headStr, tailStr] = str.includes('::') ? str.split('::') : [str, null];
  const head = headStr ? headStr.split(':') : [];
  const mid = tailStr ? tailStr.split(':') : [];
  const groups = [...head, ...mid];
  if (groups.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  const total = groups.length + tail.length;
  if (tailStr === null && total !== 8) return null;
  if (tailStr !== null && total > 7) return null;
  const fill = tailStr === null ? [] : new Array(8 - total).fill('0');
  const all = [...head, ...fill, ...mid].map((g) => parseInt(g, 16)).concat(tail);
  let v = 0n;
  for (const g of all) v = (v << 16n) | BigInt(g);
  return { family: 6, value: v };
}

export function formatIp(family, value) {
  if (family === 4) {
    return [24n, 16n, 8n, 0n].map((sh) => String((value >> sh) & 0xffn)).join('.');
  }
  const groups = [];
  for (let i = 7; i >= 0; i--) groups.push(Number((value >> BigInt(i * 16)) & 0xffffn));
  // RFC 5952: compress the longest run (>=2) of zero groups.
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8;) {
    if (groups[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (best < 0) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

export function parseCidr(str) {
  if (typeof str !== 'string') return null;
  const [addr, lenStr, extra] = str.trim().split('/');
  if (extra !== undefined || lenStr === undefined || !/^\d{1,3}$/.test(lenStr)) return null;
  const ip = parseIp(addr);
  if (!ip) return null;
  const bits = ip.family === 4 ? 32 : 128;
  const prefix = Number(lenStr);
  if (prefix > bits) return null;
  const hostBits = BigInt(bits - prefix);
  const network = (ip.value >> hostBits) << hostBits;
  const size = 1n << hostBits;
  return { family: ip.family, prefix, bits, network, broadcast: network + size - 1n, size, hostBitsSet: network !== ip.value };
}

/** Usable host range [first, last]. IPv4 /31 and /32 (RFC 3021) and IPv6 use every address. */
export function usableRange(c) {
  if (c.family === 4 && c.prefix <= 30) return { first: c.network + 1n, last: c.broadcast - 1n };
  // IPv6: skip the subnet-router anycast address (::0) unless /127 or /128.
  if (c.family === 6 && c.prefix <= 126) return { first: c.network + 1n, last: c.broadcast };
  return { first: c.network, last: c.broadcast };
}

export function usableCount(c) {
  const { first, last } = usableRange(c);
  return last >= first ? last - first + 1n : 0n;
}

/**
 * First free host address in cidr, given the already-used addresses (strings).
 * O(n log n) in used addresses, independent of subnet size (works for IPv6 /64).
 */
export function nextFreeAddress(cidrStr, usedStrs) {
  const c = parseCidr(cidrStr);
  if (!c) throw new Error(`invalid cidr: ${cidrStr}`);
  const { first, last } = usableRange(c);
  const used = usedStrs
    .map((s) => parseIp(s.split('/')[0]))
    .filter((ip) => ip && ip.family === c.family && ip.value >= first && ip.value <= last)
    .map((ip) => ip.value)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let candidate = first;
  for (const u of used) {
    if (u < candidate) continue;
    if (u > candidate) break;
    candidate = u + 1n;
  }
  return candidate <= last ? formatIp(c.family, candidate) : null;
}
