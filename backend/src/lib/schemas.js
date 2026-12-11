import { z } from 'zod';
import { parseIp, parseCidr } from './ip.js';

const trimmed = (max) => z.string().trim().min(1).max(max);
const optText = (max) => z.string().trim().max(max).nullable().optional().transform((v) => (v === '' ? null : v));
const id = z.number().int().positive().max(2_147_483_647);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), 'invalid calendar date');

export const hostIp = z.string().trim().refine((s) => parseIp(s) !== null, 'invalid IPv4/IPv6 host address')
  .transform((s) => s.toLowerCase());
export const cidr = z.string().trim().superRefine((s, ctx) => {
  const c = parseCidr(s);
  if (!c) ctx.addIssue({ code: 'custom', message: 'invalid CIDR (expected e.g. 10.0.0.0/24)' });
  else if (c.hostBitsSet) ctx.addIssue({ code: 'custom', message: 'CIDR has host bits set; use the network address' });
}).transform((s) => s.toLowerCase());

export const ASSET_TYPES = ['router', 'switch', 'firewall', 'server', 'access_point', 'ups', 'other'];
export const ASSET_STATUSES = ['in_service', 'spare', 'rma', 'retired'];
export const IP_STATUSES = ['reserved', 'assigned', 'dhcp', 'deprecated'];

export const idParam = z.string().regex(/^\d{1,10}$/, 'id must be a positive integer').transform(Number).pipe(id);

export const site = {
  create: z.object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,16}$/, 'code: 2-16 chars A-Z, 0-9, -'),
    name: trimmed(120),
    address: optText(300),
  }).strict(),
};
site.update = site.create.partial().strict();

export const vlan = {
  create: z.object({
    site_id: id,
    vid: z.number().int().min(1).max(4094),
    name: trimmed(64),
    description: optText(500),
  }).strict(),
};
vlan.update = vlan.create.partial().strict();

export const subnet = {
  create: z.object({
    site_id: id,
    vlan_id: id.nullable().optional(),
    cidr,
    gateway: hostIp.nullable().optional(),
    description: optText(500),
  }).strict(),
};
subnet.update = subnet.create.partial().strict();

export const asset = {
  create: z.object({
    asset_tag: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,32}$/, 'asset_tag: 3-32 chars A-Z, 0-9, -'),
    hostname: z.string().trim().regex(/^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/, 'invalid hostname').nullable().optional(),
    type: z.enum(ASSET_TYPES),
    status: z.enum(ASSET_STATUSES).optional(),
    vendor: trimmed(80),
    model: trimmed(120),
    serial: optText(80),
    site_id: id,
    purchased_on: isoDate.nullable().optional(),
    warranty_until: isoDate.nullable().optional(),
    notes: optText(2000),
  }).strict(),
};
asset.update = asset.create.partial().strict();

export const ipAddress = {
  create: z.object({
    subnet_id: id,
    address: hostIp,
    status: z.enum(IP_STATUSES).optional(),
    hostname: optText(253),
    asset_id: id.nullable().optional(),
    interface: optText(64),
    description: optText(500),
  }).strict(),
};
ipAddress.update = ipAddress.create.omit({ subnet_id: true }).partial().strict();

export const allocate = z.object({
  status: z.enum(IP_STATUSES).optional(),
  hostname: optText(253),
  asset_id: id.nullable().optional(),
  interface: optText(64),
  description: optText(500),
}).strict();

const limit = z.coerce.number().int().min(1).max(500).default(100);
const offset = z.coerce.number().int().min(0).max(1_000_000).default(0);
const optId = z.string().regex(/^\d{1,10}$/).transform(Number).pipe(id).optional();
const q = z.string().trim().max(100).optional();

export const listQuery = {
  sites: z.object({ limit, offset, q }).strict(),
  vlans: z.object({ limit, offset, site_id: optId, q }).strict(),
  subnets: z.object({ limit, offset, site_id: optId, vlan_id: optId, q }).strict(),
  assets: z.object({ limit, offset, site_id: optId, type: z.enum(ASSET_TYPES).optional(), status: z.enum(ASSET_STATUSES).optional(), q }).strict(),
  ipAddresses: z.object({ limit, offset, subnet_id: optId, asset_id: optId, status: z.enum(IP_STATUSES).optional(), q }).strict(),
};
