# IPAM & Asset Tracker

[![CI/CD](https://github.com/OWNER/REPO/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/OWNER/REPO/actions/workflows/ci-cd.yml)

A self-contained IP address management (sites, VLANs, subnets, host addresses) and hardware asset registry.
The stack: a React SPA, an Express REST API and PostgreSQL. It ships as multi-stage Docker images behind an nginx TLS terminator, with a GitHub Actions pipeline that lints, tests, builds, publishes to GHCR and deploys over SSH.

```
browser ──https──▶ web (nginx-unprivileged :8443, TLS, CSP, rate limit)
                     ├── /            static SPA (Vite build)
                     ├── /api/*  ──▶  api (Node 26, Express 5) ──▶ db (PostgreSQL 17)
                     └── /health ──▶  api readiness
```

![Dashboard](docs/img/dashboard.png)

## Features

- **IPAM:** sites, VLANs, subnets (overlap rejected by a Postgres exclusion constraint), host addresses with atomic next-free allocation that never hands out the gateway.
- **Asset registry:** hardware linked to sites and to the IPs it holds, with warranty and lifecycle status.
- **Global search (`/` hotkey):** one box across sites, VLANs, subnets, IPs and assets. Typing an IP finds the subnet that contains it (`cidr >>= inet`).
- **CSV export** on every table, honouring the active filters; cells that start with `= + - @` are defused against spreadsheet formula injection.
- **CSV bulk import** of assets: upsert on `asset_tag`, dry run first, all-or-nothing transaction, per-row errors with file line numbers, unchanged rows skipped, every write audited.
- **Accounts and RBAC:** viewer / editor / admin, scrypt hashes, httpOnly SameSite=Strict cookie sessions with a CSRF header check, per-account and per-IP lockout.
- **Audit log:** before/after snapshots of every create, update and delete, with the verified actor.
- **Delivery:** multi-stage Docker images, nginx TLS edge, GitHub Actions with unit, integration, contract (OpenAPI), browser E2E and container smoke tests, GHCR publishing and SSH deploy.

| Subnet detail | Global search |
|---|---|
| ![Subnet detail](docs/img/subnet-detail.png) | ![Global search](docs/img/global-search.png) |

## Quickstart

**Without Docker** (Node 26; uses in-memory Postgres via PGlite):

```sh
cd backend  && npm ci && npm run dev:lite      # :3000, migrated + seeded, token: dev-lite-token-change-me
cd frontend && npm ci && npm run dev           # :5173, proxies /api to :3000
```

**Full stack:**

```sh
cp .env.example .env    # set POSTGRES_PASSWORD and API_TOKEN (openssl rand -hex 24/32)
docker compose up --build -d
docker compose run --rm api node src/cli.js seed   # optional demo data
```

Open https://localhost:8443 (the cert is self-signed). API docs: https://localhost:8443/api/docs.

## API

- **OpenAPI 3.1 spec:** [`backend/src/openapi.yaml`](backend/src/openapi.yaml). Served at `/api/docs` (Swagger UI) and `/api/openapi.json`.
- **Resources:** `/api/sites`, `/api/vlans`, `/api/subnets`, `/api/ip-addresses`, `/api/assets`. Each supports list (pagination, filters, `q` search), get, create, patch and delete.
- **Subnet extras:** `GET /api/subnets/{id}/next-free` and `POST /api/subnets/{id}/allocate`. Allocation is atomic under concurrency, and the gateway is never handed out.
- **Stats:** `GET /api/stats` returns dashboard counters.
- **Search:** `GET /api/search?q=` (2-100 chars) returns up to 8 hits per kind with a UI link.
- **CSV:** `GET /api/{sites,vlans,assets,ip-addresses}/export.csv` takes the same filters as the list (cap 50,000 rows, else 413). `POST /api/assets/import[?dry_run=true]` takes a `text/csv` body (max 5,000 rows / 2 MB) and returns `{created, updated, unchanged, dry_run}`, or 422 with `errors: [{row, error}]` and nothing written.
- **Health:** `GET /health` is the readiness probe (DB plus migrations; 503 when degraded). `GET /health/live` is liveness. Both are unauthenticated.
- **Auth:** personal accounts (`POST /api/auth/login` returns a session bearer token, or with `"session": "cookie"` sets an httpOnly cookie, which the web UI uses) with roles `viewer` < `editor` < `admin`. Reads are open (or need any role with `READS_REQUIRE_AUTH=true`), writes need `editor`, and the audit log, users and health detail need `admin`. The shared `API_TOKEN` still works and acts as `admin` for automation. A missing or invalid credential returns 401; a role that is too low returns 403.
- **Errors:** responses are JSON `{ error, details? }`.

| Status | Cause |
|---|---|
| 400 | Validation failure |
| 404 | Resource not found |
| 409 | Duplicate, overlapping or still-referenced record |
| 422 | Database rule violated |
| 5xx | Server error; internals are never exposed |

## Repository layout

| Path | Contents |
|---|---|
| `backend/src` | API: `routes/`, `lib/` (validation, auth, IP math, errors), `db/` (pg + PGlite adapters, migrator), `migrations/`, `seeds/demo.sql` |
| `backend/test` | Unit (IP math, config, errors, schemas) and integration suites (every controller, plus a contract check of each response against the OpenAPI schema) |
| `frontend/src` | React 19 + TypeScript SPA. Responsive, so it works on desktop and mobile browsers. |
| `frontend/nginx` | nginx templates, security headers, TLS bootstrap |
| `deploy/deploy.sh` | Server-side deploy, health gate and automatic image rollback |
| `.github/workflows/ci-cd.yml` | Pipeline |
| `docs/` | [ERD](docs/ERD.md), [schema relations](docs/SCHEMA.md), [runbook](docs/RUNBOOK.md) |

## Scripts

Backend: `npm run dev | dev:lite | start | migrate | seed | db:status | lint | test | test:unit | test:integration | test:coverage`.
- Tests run against PGlite by default.
- `TEST_DATABASE_URL=postgres://...` runs the same suites on real Postgres.

Frontend: `npm run dev | build | lint | typecheck | test | e2e`.
- `npm run e2e` starts dev-lite and Vite on their own ports (3100/5180) with a fresh seeded DB and runs Playwright. Locally it drives the installed Microsoft Edge; CI uses Playwright's Chromium.
- `SHOTS=1 npm run e2e -- screenshots` regenerates the README images in `docs/img/`.

Smoke test (any running stack, zero deps): `API_TOKEN=... SMOKE_INSECURE=1 node scripts/smoke.mjs https://localhost:8443 http://localhost:8080`. Against dev-lite: `node scripts/smoke.mjs http://localhost:3000`.

## CI/CD

The workflow is [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml).

| Job | Runs on | Does |
|---|---|---|
| lint | all | eslint (both apps), `tsc`, hadolint on both Dockerfiles |
| test-backend | all | full suite with coverage against a `postgres:17` service; migrate is idempotent (run twice) |
| test-frontend | all | vitest and production build |
| browser-e2e | all, after the test jobs | Playwright in Chromium against the real API: sign-in, read-only UI for anonymous users, IP allocation checked in the audit log, `/` search, CSV export download, CSV import with a rejected and an accepted file. Report uploaded on failure. |
| e2e | all, after the jobs above | `docker compose up --build` of the real stack, then [`scripts/smoke.mjs`](scripts/smoke.mjs) through nginx: TLS, HTTP→HTTPS redirect, single HSTS/nosniff, CSP, `/health`, Swagger, 401 on anonymous writes, 409 on overlap, gateway-safe allocation. Logs dumped on failure. Also validates the monitoring config (`promtool check config`, `promtool test rules`), boots Prometheus + Grafana with the stack, asserts the api target is up, `ipam_db_up == 1`, alert rules loaded, the dashboard provisioned, and that `/metrics` is not reachable through nginx. |
| deploy-rehearsal | all, after the test jobs | [`deploy/rehearse.sh`](deploy/rehearse.sh): pushes a good and a crash-on-boot release to a throwaway registry, runs the real `deploy.sh` against `docker-compose.prod.yml`, and asserts the bad release is rejected, `IMAGE_TAG` is reverted, `/health` recovers and data survives. |
| images | all, after e2e, browser-e2e and deploy-rehearsal | buildx multi-stage builds of `ipam-api` and `ipam-web` for `linux/amd64` and `linux/arm64`. Pushed to GHCR only off-PR, tagged `sha-xxxxxxx`, `latest` (main) and semver (`v*` tags). |
| deploy | push to `main` | scp the compose file and `deploy.sh`, then run them over SSH with pinned host-key fingerprints |

Required secrets for deploy: `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_PATH`, `DEPLOY_HOST_FINGERPRINT`, and optionally `DEPLOY_PORT`.
- If `DEPLOY_HOST` is absent, deploy is skipped and the pipeline stays green.
- Server setup is covered in [docs/RUNBOOK.md](docs/RUNBOOK.md). For a $0 live demo on an Oracle Cloud Always Free arm64 VM, with a Let's Encrypt cert on sslip.io and a nightly data reset, see [docs/LIVE-DEMO.md](docs/LIVE-DEMO.md).

## Monitoring

```powershell
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d
```

- **Setup:** set `METRICS_TOKEN` (24+ chars) and `GRAFANA_ADMIN_PASSWORD` in `.env` first.
- **Prometheus:** `http://127.0.0.1:9090`.
- **Grafana:** `http://127.0.0.1:3001`, dashboard *IPAM / IPAM overview*. Both bind to loopback only.
- **What the api exports:** request rate, latency, and 5xx by route template, DB health, pool usage, per-subnet utilization and free addresses, assets by status, and expiring warranties.
- **Alerts:** see [monitoring/alerts.yml](monitoring/alerts.yml); promtool unit tests live in [monitoring/alerts.test.yml](monitoring/alerts.test.yml).
- **More detail:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the request traces. [docs/INCIDENTS.md](docs/INCIDENTS.md) records the real defects found while building, and the guards that keep them fixed.

## Security model and known limits

- **Local accounts and roles.** Passwords are hashed with scrypt (N=2^15, per-user salt). Session tokens are random 256-bit values stored only as SHA-256 hashes, so a database dump does not hand out live sessions. The role is re-read on every request: disabling a user, deleting them or resetting their password ends their sessions immediately. Ten failed sign-ins lock an account for 15 minutes, except from the IP of its last successful sign-in, so a stranger who knows an admin's username cannot lock that admin out. Each client IP also gets at most `LOGIN_IP_MAX_FAILURES` (default 20) failed sign-ins per 15 minutes across all usernames, then 429 with `Retry-After` (in-process counter: with several API replicas each counts on its own). Unknown users cost the same scrypt time, so usernames cannot be probed through response timing. The API refuses to demote, disable or delete the last active admin. Every mutation is recorded in an append-only `audit_log` (before/after JSON, client IP, request id, actor), visible in the **Audit** view. The web UI keeps the session in an `HttpOnly; SameSite=Strict` cookie (`Secure` in production), so injected script cannot read it; cookie-authenticated writes must also carry `X-Requested-With` or get 403 (CSRF check). Viewers and anonymous users do not see write controls. A signed-in user is recorded as a verified actor. The shared `API_TOKEN` falls back to the self-declared `X-Actor`, which attributes a change but does not prove who made it. There is no self-service password reset (no mail dependency): an admin resets it, or `create-admin` on the host does. For real per-user identity, add the OIDC overlay: `docker compose -f docker-compose.prod.yml -f docker-compose.oidc.yml up -d`. nginx then requires an IdP sign-in for everything except `/health`, and audit rows carry the verified email (`actor_verified = true`, shown as ✓ in the Audit view). Setup is in [RUNBOOK](docs/RUNBOOK.md#sign-in-with-oidc).
- **Container hardening:** non-root containers, read-only root filesystem on both API and web (web gets tmpfs for `/tmp`, `/var/cache/nginx` and `/etc/nginx/conf.d`, where envsubst renders its config), `cap_drop: ALL` and `no-new-privileges`.
- **Headers:** a strict CSP for the SPA (no inline scripts), HSTS, and helmet on the API.
- **Rate limit:** 20 r/s per IP on `/api/` at the nginx layer.
- **Health detail:** anonymous `/health` returns only `status`, `version` and `database.status` (same 200/503 semantics). Process, pool and pending-migration detail need an admin session or the shared token.

## License

All rights reserved. Published for portfolio review only; see [LICENSE](LICENSE).
