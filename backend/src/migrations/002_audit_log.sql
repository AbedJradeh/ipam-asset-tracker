-- 002_audit_log: append-only change history for every API mutation.
-- Written in the same transaction as the change it records, so a committed change always has its audit row.

CREATE TABLE audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  action      text NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  entity      text NOT NULL CHECK (entity IN ('site', 'vlan', 'subnet', 'asset', 'ip_address')),
  entity_id   integer NOT NULL,
  actor       text CHECK (length(actor) BETWEEN 1 AND 254), -- X-Actor (self-declared, <=64) or IdP identity
  actor_verified boolean NOT NULL DEFAULT false,            -- true only when the OIDC edge vouched for actor
  client_ip   inet,
  request_id  text,
  before      jsonb,
  after       jsonb,
  CHECK ((action = 'create' AND before IS NULL AND after IS NOT NULL)
      OR (action = 'update' AND before IS NOT NULL AND after IS NOT NULL)
      OR (action = 'delete' AND before IS NOT NULL AND after IS NULL))
);

CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id, at DESC);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC);

-- Append-only: history cannot be rewritten through the application role.
CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END $$;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();
