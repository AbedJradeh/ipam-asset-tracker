-- Anonymized demo dataset. All names, serials and addresses are fictitious (RFC1918 / RFC4193 space).

INSERT INTO sites (code, name, address) VALUES
  ('DC1',   'Primary Datacenter',  'Unit 4, Example Business Park'),
  ('HQ',    'Head Office',         '1 Sample Street, Floor 3'),
  ('BR-01', 'Branch Office North', '22 Placeholder Road');

INSERT INTO vlans (site_id, vid, name, description)
SELECT s.id, v.vid, v.name, v.description
FROM (VALUES
  ('DC1',   10, 'MGMT',      'Out-of-band management'),
  ('DC1',   20, 'SERVERS',   'Production server farm'),
  ('DC1',   30, 'STORAGE',   'iSCSI / NFS backend'),
  ('DC1',  999, 'TRANSIT',   'Uplink transit /30s'),
  ('HQ',    10, 'MGMT',      'Switch and AP management'),
  ('HQ',   100, 'USERS',     'Staff workstations'),
  ('HQ',   110, 'VOICE',     'VoIP handsets'),
  ('HQ',   200, 'GUEST',     'Isolated guest Wi-Fi'),
  ('BR-01', 10, 'MGMT',      'Branch management'),
  ('BR-01',100, 'USERS',     'Branch staff')
) AS v(site_code, vid, name, description)
JOIN sites s ON s.code = v.site_code;

INSERT INTO subnets (site_id, vlan_id, cidr, gateway, description)
SELECT s.id, vl.id, n.cidr::cidr, n.gw::inet, n.description
FROM (VALUES
  ('DC1',   10,  '10.10.10.0/24',   '10.10.10.1',   'DC management'),
  ('DC1',   20,  '10.10.20.0/24',   '10.10.20.1',   'Server farm'),
  ('DC1',   30,  '10.10.30.0/26',   NULL,           'Storage (L2 only)'),
  ('DC1',  999,  '10.255.0.0/30',   '10.255.0.1',   'Uplink to ISP-A (anonymized)'),
  ('DC1',   20,  'fd00:10:20::/64', 'fd00:10:20::1','Server farm IPv6'),
  ('HQ',    10,  '10.20.10.0/24',   '10.20.10.1',   'HQ management'),
  ('HQ',   100,  '10.20.100.0/23',  '10.20.100.1',  'HQ users'),
  ('HQ',   110,  '10.20.110.0/24',  '10.20.110.1',  'HQ voice'),
  ('HQ',   200,  '172.16.200.0/24', '172.16.200.1', 'Guest Wi-Fi'),
  ('BR-01', 10,  '10.30.10.0/27',   '10.30.10.1',   'Branch management'),
  ('BR-01',100,  '10.30.100.0/25',  '10.30.100.1',  'Branch users')
) AS n(site_code, vid, cidr, gw, description)
JOIN sites s ON s.code = n.site_code
JOIN vlans vl ON vl.site_id = s.id AND vl.vid = n.vid;

INSERT INTO assets (asset_tag, hostname, type, status, vendor, model, serial, site_id, purchased_on, warranty_until, notes)
SELECT a.tag, a.hostname, a.type::asset_type, a.status::asset_status, a.vendor, a.model, a.serial, s.id, a.purchased::date, a.warranty::date, a.notes
FROM (VALUES
  ('DC1-RTR-001', 'dc1-core-rtr1',  'router',       'in_service', 'MikroTik', 'CCR2004-16G-2S+', 'SN-DEMO-0001', 'DC1',   '2023-02-14', '2026-02-14', 'Core edge router'),
  ('DC1-RTR-002', 'dc1-core-rtr2',  'router',       'in_service', 'MikroTik', 'CCR2004-16G-2S+', 'SN-DEMO-0002', 'DC1',   '2023-02-14', '2026-02-14', 'VRRP peer'),
  ('DC1-SW-001',  'dc1-agg-sw1',    'switch',       'in_service', 'MikroTik', 'CRS326-24S+2Q+',  'SN-DEMO-0003', 'DC1',   '2023-03-01', '2027-03-01', NULL),
  ('DC1-FW-001',  'dc1-fw1',        'firewall',     'in_service', 'Generic',  'FW-1000',         'SN-DEMO-0004', 'DC1',   '2022-11-20', '2025-11-20', 'Warranty expired - renewal pending'),
  ('DC1-SRV-001', 'dc1-hv01',       'server',       'in_service', 'Generic',  '1U-Compute-G5',   'SN-DEMO-0005', 'DC1',   '2024-01-10', '2029-01-10', 'Hypervisor node'),
  ('DC1-SRV-002', 'dc1-hv02',       'server',       'in_service', 'Generic',  '1U-Compute-G5',   'SN-DEMO-0006', 'DC1',   '2024-01-10', '2029-01-10', 'Hypervisor node'),
  ('DC1-UPS-001', NULL,             'ups',          'in_service', 'Generic',  'UPS-3000-RM',     'SN-DEMO-0007', 'DC1',   '2021-06-01', '2024-06-01', 'Battery replaced 2025'),
  ('HQ-RTR-001',  'hq-gw1',         'router',       'in_service', 'MikroTik', 'RB5009UG+S+IN',   'SN-DEMO-0101', 'HQ',    '2024-05-05', '2026-05-05', NULL),
  ('HQ-SW-001',   'hq-acc-sw1',     'switch',       'in_service', 'MikroTik', 'CRS328-24P-4S+',  'SN-DEMO-0102', 'HQ',    '2024-05-05', '2027-05-05', 'PoE access floor 3'),
  ('HQ-AP-001',   'hq-ap-01',       'access_point', 'in_service', 'MikroTik', 'cAP ax',          'SN-DEMO-0103', 'HQ',    '2024-06-12', '2026-06-12', NULL),
  ('HQ-AP-002',   'hq-ap-02',       'access_point', 'in_service', 'MikroTik', 'cAP ax',          'SN-DEMO-0104', 'HQ',    '2024-06-12', '2026-06-12', NULL),
  ('HQ-SW-002',   NULL,             'switch',       'spare',      'MikroTik', 'CRS328-24P-4S+',  'SN-DEMO-0105', 'HQ',    '2024-05-05', '2027-05-05', 'Cold spare'),
  ('BR1-RTR-001', 'br1-gw1',        'router',       'in_service', 'MikroTik', 'hEX S',           'SN-DEMO-0201', 'BR-01', '2022-09-09', '2024-09-09', NULL),
  ('BR1-AP-001',  'br1-ap-01',      'access_point', 'rma',        'MikroTik', 'cAP ac',          'SN-DEMO-0202', 'BR-01', '2022-09-09', '2024-09-09', 'Radio failure, RMA #DEMO-77'),
  ('BR1-SW-001',  'br1-sw1',        'switch',       'retired',    'Generic',  'SW-8P',           'SN-DEMO-0203', 'BR-01', '2018-01-01', '2021-01-01', 'Replaced by br1-gw1 ports')
) AS a(tag, hostname, type, status, vendor, model, serial, site_code, purchased, warranty, notes)
JOIN sites s ON s.code = a.site_code;

-- Gateways are reserved.
INSERT INTO ip_addresses (subnet_id, address, status, hostname, description)
SELECT id, gateway, 'reserved', NULL, 'Default gateway'
FROM subnets WHERE gateway IS NOT NULL;

INSERT INTO ip_addresses (subnet_id, address, status, hostname, asset_id, interface, description)
SELECT sn.id, x.addr::inet, x.status::ip_status, x.hostname, a.id, x.iface, x.description
FROM (VALUES
  ('10.10.10.0/24',   '10.10.10.2',   'assigned', 'dc1-core-rtr1', 'DC1-RTR-001', 'ether1',   NULL),
  ('10.10.10.0/24',   '10.10.10.3',   'assigned', 'dc1-core-rtr2', 'DC1-RTR-002', 'ether1',   NULL),
  ('10.10.10.0/24',   '10.10.10.4',   'assigned', 'dc1-agg-sw1',   'DC1-SW-001',  'mgmt0',    NULL),
  ('10.10.10.0/24',   '10.10.10.5',   'assigned', 'dc1-fw1',       'DC1-FW-001',  'mgmt',     NULL),
  ('10.10.10.0/24',   '10.10.10.11',  'assigned', 'dc1-hv01-ipmi', 'DC1-SRV-001', 'ipmi',     NULL),
  ('10.10.10.0/24',   '10.10.10.12',  'assigned', 'dc1-hv02-ipmi', 'DC1-SRV-002', 'ipmi',     NULL),
  ('10.10.10.0/24',   '10.10.10.250', 'reserved', NULL,            NULL,          NULL,       'Reserved for OOB console server'),
  ('10.10.20.0/24',   '10.10.20.11',  'assigned', 'dc1-hv01',      'DC1-SRV-001', 'bond0',    NULL),
  ('10.10.20.0/24',   '10.10.20.12',  'assigned', 'dc1-hv02',      'DC1-SRV-002', 'bond0',    NULL),
  ('10.10.20.0/24',   '10.10.20.50',  'deprecated','old-app01',    NULL,          NULL,       'Decommissioned VM, release after 2026-12-31'),
  ('10.10.30.0/26',   '10.10.30.11',  'assigned', 'dc1-hv01-san',  'DC1-SRV-001', 'ens4f0',   NULL),
  ('10.10.30.0/26',   '10.10.30.12',  'assigned', 'dc1-hv02-san',  'DC1-SRV-002', 'ens4f0',   NULL),
  ('10.255.0.0/30',   '10.255.0.2',   'assigned', 'dc1-core-rtr1', 'DC1-RTR-001', 'sfp-sfpplus1', 'Customer side of /30'),
  ('fd00:10:20::/64', 'fd00:10:20::11','assigned','dc1-hv01',      'DC1-SRV-001', 'bond0',    NULL),
  ('10.20.10.0/24',   '10.20.10.2',   'assigned', 'hq-acc-sw1',    'HQ-SW-001',   'bridge',   NULL),
  ('10.20.10.0/24',   '10.20.10.21',  'assigned', 'hq-ap-01',      'HQ-AP-001',   'ether1',   NULL),
  ('10.20.10.0/24',   '10.20.10.22',  'assigned', 'hq-ap-02',      'HQ-AP-002',   'ether1',   NULL),
  ('10.20.100.0/23',  '10.20.100.10', 'reserved', NULL,            NULL,          NULL,       'Printer pool start'),
  ('10.30.10.0/27',   '10.30.10.2',   'assigned', 'br1-ap-01',     'BR1-AP-001',  'ether1',   'Device in RMA')
) AS x(cidr, addr, status, hostname, tag, iface, description)
JOIN subnets sn ON sn.cidr = x.cidr::cidr
LEFT JOIN assets a ON a.asset_tag = x.tag;

-- DHCP pools represented as a sample of leased addresses.
INSERT INTO ip_addresses (subnet_id, address, status, description)
SELECT sn.id, (host(network(sn.cidr))::inet + g), 'dhcp', 'DHCP lease'
FROM subnets sn, generate_series(100, 179) AS g
WHERE sn.cidr = '10.20.100.0/23'::cidr;

INSERT INTO ip_addresses (subnet_id, address, status, description)
SELECT sn.id, (host(network(sn.cidr))::inet + g), 'dhcp', 'DHCP lease'
FROM subnets sn, generate_series(10, 239) AS g
WHERE sn.cidr = '172.16.200.0/24'::cidr;
