import { describe, it, expect } from 'vitest';
import { parseIp, formatIp, parseCidr, usableRange, usableCount, nextFreeAddress } from '../../src/lib/ip.js';

describe('parseIp / formatIp', () => {
  it.each([
    ['10.0.0.1', 4, 167772161n],
    ['255.255.255.255', 4, 4294967295n],
    ['0.0.0.0', 4, 0n],
    ['::1', 6, 1n],
    ['::', 6, 0n],
    ['fd00:10:20::11', 6, 0xfd000010002000000000000000000011n],
    ['::ffff:10.0.0.1', 6, 0xffff0a000001n],
  ])('parses %s', (s, family, value) => {
    expect(parseIp(s)).toEqual({ family, value });
  });

  it.each(['10.0.0', '10.0.0.256', '010.0.0.1', '1.2.3.4.5', 'abc', '1::2::3', 'gggg::1', '1:2:3:4:5:6:7:8:9', '', null, 42])(
    'rejects %s', (s) => expect(parseIp(s)).toBeNull());

  it('round-trips with RFC 5952 compression', () => {
    for (const s of ['10.20.30.40', 'fd00:10:20::11', '2001:db8::', '::1', '1:0:0:1:0:0:0:1', '2001:db8:0:1:1:1:1:1']) {
      const ip = parseIp(s);
      expect(formatIp(ip.family, ip.value)).toBe(s === '1:0:0:1:0:0:0:1' ? '1:0:0:1::1' : s);
    }
  });
});

describe('parseCidr / usable ranges', () => {
  it('computes network, broadcast, size', () => {
    const c = parseCidr('10.20.100.0/23');
    expect(formatIp(4, c.network)).toBe('10.20.100.0');
    expect(formatIp(4, c.broadcast)).toBe('10.20.101.255');
    expect(c.size).toBe(512n);
    expect(c.hostBitsSet).toBe(false);
  });
  it('flags host bits', () => expect(parseCidr('10.0.0.1/24').hostBitsSet).toBe(true));
  it.each(['10.0.0.0/33', '10.0.0.0', '10.0.0.0/24/1', 'x/24', '::/129'])('rejects %s', (s) => expect(parseCidr(s)).toBeNull());

  it('excludes network/broadcast for IPv4 <= /30, keeps all for /31 and /32', () => {
    expect(usableCount(parseCidr('10.0.0.0/24'))).toBe(254n);
    expect(usableCount(parseCidr('10.0.0.0/30'))).toBe(2n);
    expect(usableCount(parseCidr('10.0.0.0/31'))).toBe(2n);
    expect(usableCount(parseCidr('10.0.0.1/32'))).toBe(1n);
  });
  it('handles IPv6 /64 without overflow', () => {
    expect(usableCount(parseCidr('fd00::/64'))).toBe((1n << 64n) - 1n);
    expect(usableRange(parseCidr('fd00::/127'))).toEqual({ first: parseIp('fd00::').value, last: parseIp('fd00::1').value });
  });
});

describe('nextFreeAddress', () => {
  it('returns the first host on an empty subnet', () => {
    expect(nextFreeAddress('10.0.0.0/24', [])).toBe('10.0.0.1');
  });
  it('fills the first gap regardless of input order', () => {
    expect(nextFreeAddress('10.0.0.0/24', ['10.0.0.3', '10.0.0.1', '10.0.0.2', '10.0.0.5'])).toBe('10.0.0.4');
  });
  it('ignores addresses outside the subnet and duplicates', () => {
    expect(nextFreeAddress('10.0.0.0/24', ['10.0.1.1', '10.0.0.1', '10.0.0.1', '192.168.0.1'])).toBe('10.0.0.2');
  });
  it('returns null when exhausted', () => {
    expect(nextFreeAddress('10.255.0.0/30', ['10.255.0.1', '10.255.0.2'])).toBeNull();
  });
  it('allocates in /31 point-to-point links', () => {
    expect(nextFreeAddress('10.0.0.0/31', ['10.0.0.0'])).toBe('10.0.0.1');
  });
  it('works on IPv6 /64 with a sparse used set', () => {
    expect(nextFreeAddress('fd00:10:20::/64', ['fd00:10:20::1', 'fd00:10:20::2'])).toBe('fd00:10:20::3');
  });
  it('accepts addresses with a /32 suffix as returned by inet', () => {
    expect(nextFreeAddress('10.0.0.0/29', ['10.0.0.1/32'])).toBe('10.0.0.2');
  });
  it('throws on invalid cidr', () => expect(() => nextFreeAddress('nope', [])).toThrow());
});
