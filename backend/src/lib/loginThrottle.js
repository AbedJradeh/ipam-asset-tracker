// Per-client-IP failed sign-in limiter. Complements the per-account lockout: one address cannot spray passwords
// across many usernames, and a locked account's known address (users.last_login_ip) is still rate-bounded.
// shortcut: in-process memory; with several API replicas each counts alone, move to a shared table/Redis then.
export function createLoginThrottle({ maxFailures = 20, windowMs = 15 * 60_000, maxKeys = 10_000, now = Date.now } = {}) {
  const hits = new Map(); // ip -> { count, resetAt }
  const live = (ip) => {
    const h = hits.get(ip);
    if (h && h.resetAt <= now()) { hits.delete(ip); return undefined; }
    return h;
  };
  return {
    /** Seconds until this address may try again, or 0 when allowed. */
    retryAfter(ip) {
      const h = live(ip ?? '');
      return h && h.count >= maxFailures ? Math.ceil((h.resetAt - now()) / 1000) : 0;
    },
    fail(ip) {
      const key = ip ?? '';
      const h = live(key);
      if (h) { h.count += 1; return; }
      if (hits.size >= maxKeys) {
        for (const [k, v] of hits) if (v.resetAt <= now()) hits.delete(k);
        // Still full: drop the oldest entry (Map keeps insertion order) so memory stays bounded.
        if (hits.size >= maxKeys) hits.delete(hits.keys().next().value);
      }
      hits.set(key, { count: 1, resetAt: now() + windowMs });
    },
    // No reset on success: an attacker holding one valid account must not be able to clear its address's count.
    get size() { return hits.size; },
  };
}
