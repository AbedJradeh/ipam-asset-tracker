# Operations runbook

All commands run on the deploy host, in `$DEPLOY_PATH`. That directory holds `docker-compose.prod.yml`, `deploy.sh`, `.env` and `certs/`.
Shorthand used below:

```sh
alias dc='docker compose -f docker-compose.prod.yml'
```

## 1. First-time server bootstrap

1. Install Docker Engine with the compose plugin. Create a deploy user in the `docker` group and authorize the CI public key in its `authorized_keys`.
2. `mkdir -p $DEPLOY_PATH/certs && cd $DEPLOY_PATH`
3. Copy `.env.example` to `.env` and fill in the values:
   - `POSTGRES_PASSWORD=$(openssl rand -hex 24)`. Keep it URL-safe; it is embedded in `DATABASE_URL`.
   - `API_TOKEN=$(openssl rand -hex 32)`. At least 24 chars, or the API refuses to start in production.
   - `GHCR_OWNER=<github owner, lowercase>`
   - `HTTP_PORT=80`, `HTTPS_PORT=443`, `HTTPS_REDIRECT_PORT=` (empty on standard ports), `SERVER_NAME=ipam.example.internal`.
   - Run `chmod 600 .env`.
4. Install the TLS certificate (section 6).
5. Add the GitHub repo secrets: `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_PATH`, `DEPLOY_HOST_FINGERPRINT` (`ssh-keyscan -t ed25519 host | ssh-keygen -lf -`), and optionally `DEPLOY_PORT`. Create a `production` environment with required reviewers if you want a manual gate.
6. Push to `main`. CI copies the compose file and `deploy.sh`, then runs the deploy.
   - Without `DEPLOY_HOST`, the deploy job is skipped and emits a notice. A partial secret set fails the job.
7. Optionally load the demo data: `dc run --rm api node src/cli.js seed`. This is a no-op unless the DB is empty.

## 2. Deploy

CI deploys on every push to `main`, tagging images `sha-<7>`. To deploy by hand:

```sh
echo "$GHCR_PAT" | docker login ghcr.io -u <user> --password-stdin   # only if packages are private
./deploy.sh sha-3f2a9c1
```

The script runs these steps in order:
1. Pull the images. If the pull fails, it reverts `IMAGE_TAG` and exits.
2. Run migrations in a one-shot container. If they fail, it reverts the tag and exits; the running containers are untouched.
3. `up -d`.
4. Health gate: poll `https://127.0.0.1:$HTTPS_PORT/health` for 60s.
   - On failure it reverts to the previous tag and restarts.
   - On success it appends a line to `deploy-history.log` and prunes dangling images.

CI's `GITHUB_TOKEN` registry login lasts only for that job. Manual pulls of private packages need a PAT with `read:packages`.

Full post-deploy check (same test CI's `e2e` job runs before any image is pushed). It writes a temporary site, a subnet in 198.18.0.0/15 (RFC 2544 benchmark range) and one IP, then deletes them again, even on failure:

```sh
API_TOKEN=... node scripts/smoke.mjs https://ipam.example.net http://ipam.example.net   # add SMOKE_INSECURE=1 for self-signed certs
```

## 3. Rollback

```sh
tail deploy-history.log        # find the last good tag
./deploy.sh sha-<previous>
```

Image rollback is safe only if the previous image still works against the current schema. That holds as long as migrations follow expand/contract (see [SCHEMA.md](SCHEMA.md#migrations)).

## 4. Migration failure

**Symptom:** the deploy log shows `migration failed for <tag>`.
1. The old containers are still serving, and every migration file runs in its own transaction, so the failed one left nothing behind.
2. Run `dc run --rm migrate node src/cli.js status` to see which migrations are pending.
3. Fix the migration in a new commit. Never edit a migration that has already been applied anywhere; add a new one instead.
4. If a migration was applied and must be undone, write a compensating forward migration (`00N_revert_x.sql`). There are no down-migrations, on purpose.

## 5. Health check failing

| Probe | Meaning |
|---|---|
| `GET /health/live` | Process is up. The container HEALTHCHECK uses it, so a DB outage does not trigger restart loops. |
| `GET /health` | Readiness: a DB ping (2s timeout) plus pending migrations. Returns 503 with `status: degraded` and `database.status` set to `unreachable` or `migrations_pending`. |

Triage:

```sh
curl -sk https://127.0.0.1/health | jq            # which check failed
dc ps                                              # container state / health
dc logs --tail=200 api                             # pino JSON logs
dc exec db pg_isready -U ipam
```

- **`database.status: unreachable`:** check whether `db` is healthy and the disk is not full (`docker system df`, `df -h`).
- **`database.status: migrations_pending`:** the API image is newer than the schema. Run `dc run --rm migrate`.
- **502 from nginx:** the API is down, or `API_UPSTREAM` is wrong. Check `dc logs web`.

## 6. TLS certificates

In production, nginx reads `certs/tls.crt` (full chain) and `certs/tls.key`. The directory is mounted read-only, and the container refuses to start without both files.
The self-signed fallback only works with a writable cert volume, which is the local compose setup.

Install or rotate:

```sh
install -m 644 fullchain.pem certs/tls.crt
install -m 600 privkey.pem  certs/tls.key
openssl x509 -in certs/tls.crt -noout -subject -enddate
dc exec web nginx -t && dc exec web nginx -s reload     # zero-downtime reload
```

The nginx worker runs as uid 101, so the key must be readable by it: `chown 101 certs/tls.key`, or keep it mode 644 inside a 700 directory owned by the deploy user.
For ACME (certbot, lego), add a deploy hook that copies the renewed files and runs the reload line above.

## 7. API token rotation

```sh
sed -i "s/^API_TOKEN=.*/API_TOKEN=$(openssl rand -hex 32)/" .env
dc up -d api          # recreates only the api container (~1-2s of 502s)
```

Clients that use the shared token enter it in the UI (Sign in → API token); it is stored in that browser's localStorage, so every browser must re-enter it. Account sign-ins use an httpOnly cookie instead and never touch localStorage. There is one shared token by design; see the README for the limits that implies.

### User accounts

- First admin, or break-glass recovery (it is idempotent: it re-activates, unlocks and promotes an existing user and ends their sessions): `dc exec -e ADMIN_PASSWORD='<12+ chars>' api node src/cli.js create-admin <username>`. Without the env var it reads the password from stdin.
- Everything else happens in the UI **Users** view (admins only): create, change the role, disable or enable, reset the password, unlock, delete. The same operations are on `/api/users`.
- Roles: `viewer` reads, `editor` also writes, `admin` also manages users and reads the audit log and health detail. A role change applies to live sessions on the next request.
- `SESSION_TTL_HOURS` (default 12, 1-720) sets session lifetime. `READS_REQUIRE_AUTH=true` refuses anonymous reads; `/health` stays open for probes.
- Failed sign-ins: 10 per account lock it for 15 minutes (the IP of the last good sign-in is exempt; an admin can **Unlock** early). 20 per client IP in 15 minutes (`LOGIN_IP_MAX_FAILURES`, 1-10000) return 429 with `Retry-After`; the counter is in memory and resets when the api restarts. Behind a proxy that is not on a private address, set `TRUST_PROXY` or every client shares the proxy's IP.
- Expired sessions are purged at every sign-in and hourly. To end every session now: `dc exec db psql -U ipam -c 'TRUNCATE sessions'`.

### Who changed this?

Use the UI **Audit** view, or `curl -H "Authorization: Bearer $API_TOKEN" "https://HOST/api/audit?entity=subnet&entity_id=42"`. Join `request_id` to the API logs (`dc logs api | grep <request_id>`) for the full request.
Audit rows are append-only: UPDATE, DELETE and TRUNCATE raise an error. A retention purge needs a superuser to `ALTER TABLE audit_log DISABLE TRIGGER USER` first, inside a change window.

### Sign-in with OIDC

1. At your IdP (Entra ID, Google, Keycloak, Okta) register a web app with redirect URI `https://<host>/oauth2/callback`.
2. Add to `.env`: `PUBLIC_URL=https://<host>`, `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OAUTH2_PROXY_COOKIE_SECRET` (generate: `openssl rand -base64 32 | tr -- '+/' '-_'`), optionally `OIDC_EMAIL_DOMAINS=example.com`.
3. `docker compose -f docker-compose.prod.yml -f docker-compose.oidc.yml up -d`. Compose refuses to start if any required value is missing. CI deploys (`deploy/deploy.sh`) add the overlay automatically once `OIDC_ISSUER_URL` is set.
4. Check: an anonymous browser hitting `/` is redirected to the IdP; `curl -k https://<host>/api/sites` returns `401 {"error":"sign-in required..."}`; `/health` stays anonymous; after a change the Audit view shows your email with ✓.

Writes still need an `editor` session or the shared token: OIDC proves *who* at the edge, and the role still decides *whether*. Never publish the API port when `TRUST_AUTH_USER=true`; the API trusts `X-Auth-User` only because nginx is its sole client.

## 8. Backup and restore

Backup (daily cron; ship the file off-host):

```sh
dc exec -T db pg_dump -U ipam -Fc ipam > backups/ipam-$(date +%F).dump
```

Restore (destructive: replaces the database):

```sh
dc stop api
dc exec -T db pg_restore -U ipam -d ipam --clean --if-exists --single-transaction < backups/ipam-YYYY-MM-DD.dump
dc run --rm migrate      # bring the schema forward if the dump is older
dc start api
```

To verify a backup, restore it into a scratch DB:

```sh
dc exec db createdb -U ipam ipam_verify
# ...then run pg_restore with -d ipam_verify, check the row counts, and drop the scratch DB.
```

## 9. Demo data

| Command | Effect |
|---|---|
| `dc run --rm api node src/cli.js seed` | Loads the anonymized dataset into an empty DB only |
| `dc run --rm api node src/cli.js seed --force` | **Truncates all inventory tables** and restarts their ids, then reloads. `audit_log` is kept (it cannot be truncated), so old audit rows may reference reused ids. Never run this on production data. |

## 10. Local development

| Mode | Command | Needs |
|---|---|---|
| Lite (no Postgres) | `cd backend && npm run dev:lite`, then `cd frontend && npm run dev` | Node 26 only. In-memory PGlite, migrated and seeded at boot. Token `dev-lite-token-change-me`. Data is lost on exit. |
| Full stack | `cp .env.example .env` (set secrets), then `docker compose up --build` | Docker. https://localhost:8443 with a self-signed cert. |
| Tests | `cd backend && npm test` | PGlite by default. Set `TEST_DATABASE_URL` to run against real Postgres, as CI does. |
