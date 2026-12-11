# Entity-relationship diagram

Source of truth: [`backend/src/migrations/001_init.sql`](../backend/src/migrations/001_init.sql).

```mermaid
erDiagram
    sites ||--o{ vlans        : "site_id (RESTRICT)"
    sites ||--o{ subnets      : "site_id (RESTRICT)"
    sites ||--o{ assets       : "site_id (RESTRICT)"
    vlans |o--o{ subnets      : "vlan_id (SET NULL)"
    subnets ||--o{ ip_addresses : "subnet_id (CASCADE)"
    assets |o--o{ ip_addresses  : "asset_id (SET NULL)"

    sites {
        int         id PK
        text        code UK "^[A-Z0-9-]{2,16}$"
        text        name
        text        address
        timestamptz created_at
    }
    vlans {
        int         id PK
        int         site_id FK
        int         vid "1..4094, UNIQUE(site_id, vid)"
        text        name
        text        description
        timestamptz created_at
    }
    subnets {
        int         id PK
        int         site_id FK
        int         vlan_id FK "nullable"
        cidr        cidr "EXCLUDE gist: no overlap"
        inet        gateway "host inside cidr"
        text        description
        timestamptz created_at
    }
    audit_log {
        bigint      id PK
        timestamptz at
        text        action "create|update|delete"
        text        entity "site|vlan|subnet|asset|ip_address"
        int         entity_id "no FK: survives deletes"
        text        actor "X-Actor or IdP identity, nullable"
        boolean     actor_verified "true = vouched for by OIDC edge"
        inet        client_ip
        text        request_id
        jsonb       before
        jsonb       after
    }
    ip_addresses {
        int         id PK
        int         subnet_id FK
        inet        address UK "trigger: usable host of subnet"
        ip_status   status "reserved|assigned|dhcp|deprecated"
        text        hostname
        int         asset_id FK "nullable"
        text        interface
        text        description
        timestamptz created_at
        timestamptz updated_at
    }
    assets {
        int          id PK
        text         asset_tag UK "^[A-Z0-9-]{3,32}$"
        text         hostname
        asset_type   type "router|switch|firewall|server|access_point|ups|other"
        asset_status status "in_service|spare|rma|retired"
        text         vendor
        text         model
        text         serial UK "nullable"
        int          site_id FK
        date         purchased_on
        date         warranty_until ">= purchased_on"
        text         notes
        timestamptz  created_at
        timestamptz  updated_at
    }
    users ||--o{ sessions : "user_id (CASCADE)"
    users {
        bigint      id PK
        text        username UK "lower() unique, ^[A-Za-z0-9._@-]{3,64}$"
        text        password_hash "scrypt$N$r$p$salt$key"
        text        role "admin | editor | viewer"
        boolean     active
        int         failed_logins
        timestamptz locked_until
        inet        last_login_ip "lockout exemption"
        timestamptz last_login_at
    }
    sessions {
        bytea       token_hash PK "sha256(bearer token)"
        bigint      user_id FK
        timestamptz expires_at
        timestamptz last_seen_at
        inet        client_ip
    }
    schema_migrations {
        text        version PK
        text        file
        timestamptz applied_at
    }
```

`schema_migrations` belongs to the migration runner. It has no relation to the domain tables.

See [SCHEMA.md](SCHEMA.md) for constraint semantics and how each database error maps to an HTTP status.
