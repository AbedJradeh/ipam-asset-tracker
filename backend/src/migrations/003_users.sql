-- 003_users: local accounts with roles, and server-side sessions (revocable instantly, unlike stateless JWTs).
-- The legacy API_TOKEN keeps working as a service credential, so existing deployments need no change.

CREATE TABLE users (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username       text NOT NULL CHECK (username ~ '^[A-Za-z0-9._@-]{3,64}$'),
  password_hash  text NOT NULL CHECK (password_hash LIKE 'scrypt$%'),
  role           text NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  active         boolean NOT NULL DEFAULT true,
  failed_logins  integer NOT NULL DEFAULT 0 CHECK (failed_logins >= 0),
  locked_until   timestamptz,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
-- Case-insensitive uniqueness without citext (keeps PGlite and plain Postgres identical).
CREATE UNIQUE INDEX users_username_lower_uq ON users (lower(username));

CREATE TABLE sessions (
  token_hash    bytea PRIMARY KEY CHECK (length(token_hash) = 32), -- sha256 of the bearer token; the token itself is never stored
  user_id       integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  client_ip     inet,
  user_agent    text CHECK (length(user_agent) <= 256)
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- Account changes are audited like any other mutation (snapshots never contain password_hash).
ALTER TABLE audit_log DROP CONSTRAINT audit_log_entity_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_entity_check
  CHECK (entity IN ('site', 'vlan', 'subnet', 'asset', 'ip_address', 'user'));
