// Mirrors backend/src/openapi.yaml component schemas.
export const IP_STATUSES = ['reserved', 'assigned', 'dhcp', 'deprecated'] as const;
export const ASSET_TYPES = ['router', 'switch', 'firewall', 'server', 'access_point', 'ups', 'other'] as const;
export const ASSET_STATUSES = ['in_service', 'spare', 'rma', 'retired'] as const;
export type IpStatus = (typeof IP_STATUSES)[number];
export type AssetType = (typeof ASSET_TYPES)[number];
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export interface Page<T> { data: T[]; total: number; limit: number; offset: number }

export interface Site {
  id: number; code: string; name: string; address: string | null; created_at: string;
  vlan_count: number; subnet_count: number; asset_count: number;
}
export interface Vlan {
  id: number; site_id: number; site_code: string; vid: number; name: string;
  description: string | null; created_at: string; subnet_count: number;
}
export interface Subnet {
  id: number; site_id: number; site_code: string; vlan_id: number | null; vid: number | null;
  vlan_name: string | null; cidr: string; family: 4 | 6; gateway: string | null; description: string | null;
  created_at: string; used: number; usable: string; utilization: number;
}
export interface IpAddress {
  id: number; subnet_id: number; subnet_cidr: string; address: string; family: 4 | 6; status: IpStatus;
  hostname: string | null; asset_id: number | null; asset_tag: string | null; interface: string | null;
  description: string | null; created_at: string; updated_at: string;
}
export interface Asset {
  id: number; asset_tag: string; hostname: string | null; type: AssetType; status: AssetStatus;
  vendor: string; model: string; serial: string | null; site_id: number; site_code: string;
  purchased_on: string | null; warranty_until: string | null; warranty_expired: boolean; notes: string | null;
  addresses: { id: number; address: string; interface: string | null; status: IpStatus }[];
  created_at: string; updated_at: string;
}
export interface Stats {
  counts: Record<'sites' | 'vlans' | 'subnets' | 'assets' | 'ip_addresses', number>;
  assets_by_status: Partial<Record<AssetStatus, number>>;
  top_utilized_subnets: { id: number; cidr: string; site_code: string; description: string | null; used: number; usable: string; utilization: number }[];
  warranty_attention: { id: number; asset_tag: string; hostname: string | null; warranty_until: string }[];
}
export interface Health {
  status: 'ok' | 'degraded'; version: string; timestamp?: string;
  // Detail fields are present only for token holders (operator view).
  process?: { status: string; uptime_s: number; pid: number; node: string; rss_mb: number; heap_used_mb: number };
  database: { status: string; latency_ms?: number | null; pending_migrations?: string[]; error?: string };
}

export type AuditAction = 'create' | 'update' | 'delete';
export type AuditEntity = 'site' | 'vlan' | 'subnet' | 'asset' | 'ip_address' | 'user';
export interface UserAccount {
  id: number; username: string; role: 'viewer' | 'editor' | 'admin'; active: boolean; locked_until: string | null;
  last_login_at: string | null; created_at: string; updated_at: string; active_sessions: number;
}
export interface AuditEntry {
  id: number; at: string; action: AuditAction; entity: AuditEntity; entity_id: number;
  actor: string | null; actor_verified: boolean; client_ip: string | null; request_id: string | null;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null;
}
