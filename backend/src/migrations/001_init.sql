-- 001_init: core IPAM + asset registry schema.

CREATE TABLE sites (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code        text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9-]{2,16}$'),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  address     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vlans (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id     integer NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  vid         integer NOT NULL CHECK (vid BETWEEN 1 AND 4094),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, vid)
);

-- Flat address plan: subnets may never overlap (no supernet containers).
CREATE TABLE subnets (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id     integer NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  vlan_id     integer REFERENCES vlans(id) ON DELETE SET NULL,
  cidr        cidr NOT NULL,
  gateway     inet,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subnets_no_overlap EXCLUDE USING gist (cidr inet_ops WITH &&),
  CONSTRAINT subnets_gateway_inside CHECK (gateway IS NULL OR (gateway << cidr AND masklen(gateway) = (CASE WHEN family(cidr) = 4 THEN 32 ELSE 128 END)))
);

CREATE TYPE asset_type   AS ENUM ('router', 'switch', 'firewall', 'server', 'access_point', 'ups', 'other');
CREATE TYPE asset_status AS ENUM ('in_service', 'spare', 'rma', 'retired');

CREATE TABLE assets (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_tag      text NOT NULL UNIQUE CHECK (asset_tag ~ '^[A-Z0-9-]{3,32}$'),
  hostname       text CHECK (hostname ~ '^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$'),
  type           asset_type NOT NULL,
  status         asset_status NOT NULL DEFAULT 'in_service',
  vendor         text NOT NULL,
  model          text NOT NULL,
  serial         text UNIQUE,
  site_id        integer NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  purchased_on   date,
  warranty_until date,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT assets_warranty_after_purchase CHECK (warranty_until IS NULL OR purchased_on IS NULL OR warranty_until >= purchased_on)
);
CREATE INDEX assets_site_idx ON assets(site_id);

CREATE TYPE ip_status AS ENUM ('reserved', 'assigned', 'dhcp', 'deprecated');

CREATE TABLE ip_addresses (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subnet_id   integer NOT NULL REFERENCES subnets(id) ON DELETE CASCADE,
  address     inet NOT NULL UNIQUE,
  status      ip_status NOT NULL DEFAULT 'assigned',
  hostname    text,
  asset_id    integer REFERENCES assets(id) ON DELETE SET NULL,
  interface   text,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ip_addresses_subnet_idx ON ip_addresses(subnet_id);
CREATE INDEX ip_addresses_asset_idx ON ip_addresses(asset_id);

-- Host address must be a usable host of its subnet (not network/broadcast for IPv4 <= /30).
CREATE FUNCTION ip_addresses_check_subnet() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE net cidr;
BEGIN
  SELECT cidr INTO net FROM subnets WHERE id = NEW.subnet_id;
  IF net IS NULL THEN
    RETURN NEW; -- FK will reject
  END IF;
  IF masklen(NEW.address) <> (CASE WHEN family(NEW.address) = 4 THEN 32 ELSE 128 END) THEN
    RAISE EXCEPTION 'address % must be a host address without prefix', NEW.address USING ERRCODE = '23514';
  END IF;
  IF NOT (NEW.address << net) THEN
    RAISE EXCEPTION 'address % is outside subnet %', host(NEW.address), net USING ERRCODE = '23514';
  END IF;
  IF family(net) = 4 AND masklen(net) <= 30
     AND (host(NEW.address) = host(network(net)) OR host(NEW.address) = host(broadcast(net))) THEN
    RAISE EXCEPTION 'address % is the network or broadcast address of %', host(NEW.address), net USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TRIGGER ip_addresses_check_subnet_trg
  BEFORE INSERT OR UPDATE ON ip_addresses
  FOR EACH ROW EXECUTE FUNCTION ip_addresses_check_subnet();

-- Re-validate hosts if a subnet's CIDR is edited.
CREATE FUNCTION subnets_guard_cidr_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cidr IS DISTINCT FROM OLD.cidr AND EXISTS (
    SELECT 1 FROM ip_addresses WHERE subnet_id = NEW.id AND NOT (address << NEW.cidr)
  ) THEN
    RAISE EXCEPTION 'new cidr % would orphan existing addresses', NEW.cidr USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER subnets_guard_cidr_change_trg
  BEFORE UPDATE ON subnets
  FOR EACH ROW EXECUTE FUNCTION subnets_guard_cidr_change();

CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

CREATE TRIGGER assets_touch_trg BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
