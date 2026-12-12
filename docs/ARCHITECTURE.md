# Architecture

```
browser ──TLS──> nginx (ipam-web) ──/api/, /health──> Express api (ipam-api) ──> PostgreSQL 17
                    │ serves the React SPA                │  /metrics (bearer, internal network only)
                    │ CSP, HSTS, nosniff                   ▼
                    └─ /metrics is NOT proxied          Prometheus ──> Grafana (127.0.0.1 only)
```

- **Edge:** nginx terminates TLS, redirects HTTP to HTTPS, and sets the security headers once. It proxies only `/api/` and `/health`. Every other path is the SPA, so `/metrics` can't be reached from outside. CI asserts this.
- **API:** Express 5 (ESM).
  - zod validation at the trust boundary.
  - Errors go through one handler that maps them to HTTP status codes.
  - pino JSON logs.
  - OpenAPI spec served at `/api/docs`.
- **DB:** plain SQL migrations (`backend/src/migrations`), run as a one-shot `migrate` container before the api starts.
  - Every write records an audit row in the same transaction.
  - Tests and `dev-lite` use PGlite (in-process Postgres), so the suite needs no Docker.
- **Release:** CI builds immutable `sha-xxxxxxx` images. `deploy/deploy.sh` runs pull, migrate, up, then a health gate, and reverts the tag automatically if the gate fails. `deploy/rehearse.sh` proves that path in CI.

## Trace 1: allocate the next free IP (`POST /api/subnets/:id/allocate`)

1. **SPA:** sends `fetch` with `X-Requested-With`; the session cookie is attached automatically.
2. **nginx:** proxies `/api/` to `api:3000`.
3. **Auth middleware:**
   - reads the `ipam_session` cookie;
   - looks up `sha256(token)` in `sessions` (raw tokens are never stored);
   - requires role `editor` or above;
   - requires the CSRF header on unsafe methods.
4. **Route** ([subnets.js](../backend/src/routes/subnets.js)) runs inside `db.tx`:
   - `SELECT ... FROM subnets WHERE id=$1 FOR UPDATE`: takes a row lock, so two concurrent allocations on the same subnet run one after the other instead of both picking the same "next free" address.
   - Loads the used addresses. `nextFreeAddress()` in [ip.js](../backend/src/lib/ip.js) walks the CIDR and skips the network, broadcast and gateway addresses. IPv6 uses BigInt math.
   - Inserts into `ip_addresses`. `ip_addresses.address` is `inet UNIQUE` and a trigger rejects non-host addresses: the DB is the second line of defence.
   - Inserts the `audit_log` row with the `after` snapshot in the same transaction.
5. **Response:**
   - `201` with a `Location` header;
   - `409` when the subnet is exhausted;
   - `404` for an unknown subnet.
6. **Observability:** the request lands in `ipam_http_request_duration_seconds{route="/api/subnets/:id/allocate"}`. The route is a template, not the raw URL, so ids don't explode cardinality. The next scrape lowers `ipam_subnet_free_addresses` for that subnet.

## Trace 2: sign-in, session, CSRF

1. **Login:** `POST /api/auth/login`.
   - The per-IP throttle runs first ([loginThrottle.js](../backend/src/lib/loginThrottle.js)), then the per-account lockout.
   - The password is checked with scrypt and a constant-time comparison.
   - Unknown users still burn one scrypt call, so response timing doesn't reveal which usernames exist.
2. **Session:**
   - On success the server creates a random token (`ipam_s_` + 32 random bytes) and stores only its sha256 in `sessions`, with an expiry.
   - The token is sent as an `httpOnly; SameSite=Strict; Secure` cookie, so page scripts can't read it and XSS can't steal it.
3. **Each request:**
   - The cookie hash is looked up.
   - `last_seen_at` is written at most once per 5 minutes per session, not on every request.
   - Unsafe methods must carry `X-Requested-With`. A cross-site form cannot set custom headers, and `SameSite=Strict` already drops the cookie on cross-site requests. That gives two independent CSRF layers.
4. **Logout:** deletes the session row and clears the cookie. Changing a password revokes every other session of that user.
5. **Automation:** `Authorization: Bearer $API_TOKEN` acts as admin and skips the CSRF check, since it isn't a cookie. `/metrics` uses its own `METRICS_TOKEN`; the API token is rejected there. Both comparisons hash the token and use `timingSafeEqual`.

## Monitoring

`docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up` adds Prometheus and Grafana.

- **Prometheus** (`v2.55.1`):
  - scrapes `api:3000/metrics` with the bearer token, mounted as a compose secret;
  - loads [alerts.yml](../monitoring/alerts.yml): api down, DB down, subnet >90% for 10 minutes, subnet exhausted, 5xx >5%, p95 >1s.
- **Alert tests:** [alerts.test.yml](../monitoring/alerts.test.yml) holds the promtool unit tests. CI runs them.
- **Grafana** (`11.3.0`): provisions the datasource and the `ipam-overview` dashboard (13 panels) with no manual clicks.
- **Domain metrics:** subnet utilization and free addresses, assets by status, and warranties expiring.
  - These are recomputed from the DB on every scrape, so restarting the api loses nothing.
  - Subnet series are capped at 1000. Drops are counted in `ipam_subnet_series_dropped`.
