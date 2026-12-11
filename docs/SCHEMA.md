# Schema relations and invariants

PostgreSQL 17 is the production target. Tests run against PGlite (embedded Postgres 17) and, in CI, against a real `postgres:17-alpine`.
The database enforces every invariant below. The API's zod validation sits in front of these rules for better error messages; it is not a replacement for them.

## Tables

| Table | Purpose | Natural key |
|---|---|---|
| `sites` | Physical location (DC, office, branch) | `code` |
| `vlans` | 802.1Q VLAN scoped to a site | `(site_id, vid)` |
| `subnets` | IPv4/IPv6 prefix, optionally bound to a VLAN | `cidr` (globally non-overlapping) |
| `ip_addresses` | Single host address inside a subnet | `address` (globally unique) |
| `assets` | Hardware inventory item | `asset_tag`, `serial` |
| `audit_log` | Append-only history of every API mutation | `id` |
| `users` | Local accounts: scrypt hash, role, lockout state, last sign-in IP | `lower(username)` |
| `sessions` | Sign-in sessions, keyed by SHA-256 of the bearer token | `token_hash` |

## Foreign keys and delete behaviour

| FK | On delete | Why |
|---|---|---|
| `vlans.site_id → sites` | RESTRICT | A site cannot disappear while its VLANs still exist |
| `sessions.user_id → users` | CASCADE | Deleting a user ends their sessions |
| `subnets.site_id → sites` | RESTRICT | Same, for address space |
| `assets.site_id → sites` | RESTRICT | Same, for inventory |
| `subnets.vlan_id → vlans` | SET NULL | Deleting a VLAN leaves the prefix allocated but unbound (L3 keeps working) |
| `ip_addresses.subnet_id → subnets` | CASCADE | Deleting a subnet releases all of its addresses |
| `ip_addresses.asset_id → assets` | SET NULL | Retiring an asset releases the binding but keeps the IP record |

A RESTRICT violation (SQLSTATE `23001`, or `23503` on delete) returns **409 Conflict**, and the response names the blocking relation.

## Constraints

- **`subnets_no_overlap`**: `EXCLUDE USING gist (cidr inet_ops WITH &&)`. The address plan is flat: no prefix may overlap any other, including across sites. Supernets and containers are deliberately out of scope. A violation (`23P01`) returns 409.
- **`subnets_gateway_inside`**: the gateway must be a host address (/32 or /128) strictly inside `cidr`.
- **`vlans (site_id, vid)` unique**: VLAN IDs can repeat across sites, but not within one site.
- **`assets_warranty_after_purchase`**: `warranty_until >= purchased_on` whenever both are set.
- **Format checks**: site code, asset tag and hostname are regex-checked in SQL. These checks match the zod schemas in `backend/src/lib/schemas.js`.
- A unique violation (`23505`) returns 409. A check or trigger violation (`23514`) returns 422.

## Triggers

| Trigger | Table | Enforces |
|---|---|---|
| `ip_addresses_check_subnet_trg` | `ip_addresses` BEFORE INSERT/UPDATE | Address is a host address with no prefix, lies inside the subnet, and is not the network or broadcast address of an IPv4 subnet that is /30 or shorter. Also bumps `updated_at`. |
| `subnets_guard_cidr_change_trg` | `subnets` BEFORE UPDATE | A changed CIDR must still contain every address already in the subnet. |
| `assets_touch_trg` | `assets` BEFORE UPDATE | Maintains `updated_at`. |
| `audit_log_no_update`, `audit_log_no_truncate` | `audit_log` BEFORE UPDATE/DELETE/TRUNCATE | Raises `audit_log is append-only`. |

## Audit log

- Every POST/PATCH/DELETE on sites, VLANs, subnets, assets, IPs and users, plus `allocate` and password changes, writes one `audit_log` row **in the same transaction** as the change. A failed mutation (409, 404, 422) leaves no row; a failed audit insert rolls the change back.
- PATCH and DELETE lock the row (`SELECT ... FOR UPDATE`) before reading `before`, so concurrent edits produce a consistent chain of before/after snapshots.
- `actor` is the optional `X-Actor` header (printable ASCII, 1-64 chars; anything else is a 400 before any write). It is **self-declared**: with one shared token it attributes, it does not authenticate. A signed-in session user is recorded by username with `actor_verified = true`, and `X-Actor` is ignored. User snapshots never contain the password hash.
- `actor_verified` is `true` only in OIDC mode (`docker-compose.oidc.yml`): nginx sets `X-Auth-User` from the oauth2-proxy session (the IdP email, up to 254 chars), the API (`TRUST_AUTH_USER=true`) records it and ignores `X-Actor`. Without that flag `X-Auth-User` is ignored, so a direct caller cannot forge a verified row.
- `request_id` matches the `X-Request-Id` response header and the pino log line. nginx mints it at the edge; the API accepts an inbound id only if it matches `^[\w.:-]{1,64}$`.
- `entity_id` has no FK on purpose, so history outlives the deleted row. `seed --force` uses `RESTART IDENTITY`, so after a forced reseed, older audit rows can point at ids that now belong to different objects.
- Read it with `GET /api/audit?entity=&entity_id=&action=&actor=&limit=&offset=` (admin role required, even though it is a GET, because rows hold client IPs).

## Allocation (`POST /api/subnets/{id}/allocate`)

1. `SELECT ... FROM subnets WHERE id=$1 FOR UPDATE` serializes allocators of the same subnet.
2. Walks the sorted occupied set (existing `ip_addresses` rows plus the subnet's `gateway`, even when no row reserves it) and takes the first gap in the usable range. Pure IP arithmetic in `backend/src/lib/ip.js`; O(n log n) in used addresses, so IPv6 /64s are fine.
3. It inserts into `ip_addresses`. The unique index on `address` is the final backstop.
4. If the subnet is full, the call returns 409.

The CI integration suite runs concurrent allocations against real Postgres and asserts that no address is duplicated.

## Migrations

- These are forward-only SQL files in `backend/src/migrations/NNN_name.sql`, applied in lexical order.
- Each file runs in its own transaction under `pg_advisory_xact_lock(4207341)`, so concurrent `migrate` runs (two replicas, or a re-run deploy) are safe and idempotent.
- `schema_migrations` records the applied versions. `node src/cli.js status` exits 1 when migrations are pending.
- Write schema changes **expand/contract**: add first, backfill, switch the code, then drop in a later release. The deploy rolls back images automatically but never rolls back the schema. See [RUNBOOK.md](RUNBOOK.md#migration-failure).

## Seed data

`backend/src/seeds/demo.sql` is a fully anonymized dataset: fictitious names and serials, RFC1918 and RFC4193 address space.
- It loads only into an empty database.
- `seed --force` truncates every table and reloads the data. It is destructive.
