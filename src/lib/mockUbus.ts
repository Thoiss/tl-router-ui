// Dev-only mock ubus backend.
//
// When enabled, `call()` in ubus.ts routes here instead of doing a real
// POST /ubus — so the UI can be driven without an OpenWRT router. It returns
// the same `[status, data]` shapes the real router does (ubus status 0 = OK),
// so callers and the net.ts normalizers are exercised exactly as in prod.
//
// Enabled only when BOTH hold:
//   • Vite dev, or the demo build (`npm run build:demo`); never a normal build
//   • VITE_MOCK !== 'false' (so you can opt out with VITE_MOCK=false npm run dev
//                            to hit a real router through the /ubus proxy)
// This file is tree-shaken out of production builds since the guard is a
// compile-time constant there.

import { mockDeco } from './mockDeco';

// Dev-only: `?wan=10.122.5.9` on the URL simulates a CGNAT/private WAN address.
const MOCK_WAN_IP = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('wan')) || '203.0.113.47';

/** A static build that runs on the mock data only, to try the UI without a router. */
export const DEMO = import.meta.env.MODE === 'demo';
export const MOCK_ENABLED =
  (import.meta.env.DEV || DEMO) && import.meta.env.VITE_MOCK !== 'false';

// ---- seed: ~31 devices spread realistically across bands -------------------
// band tags map to net.ts radioBand()/assoclist expectations:
//   5 GHz / 2.4 GHz come from iwinfo assoclist (with a signal in dBm),
//   wired devices are simply absent from every assoclist.
type Seed = { name: string; kind: string; band: '5' | '24' | 'wired'; dbm?: number; offline?: boolean };

const SEED: Seed[] = [
  // 5 GHz (12)
  { name: 'Living Room Apple TV', kind: 'tv', band: '5', dbm: -48 },
  { name: "Krish's iPhone 15", kind: 'phone', band: '5', dbm: -52 },
  { name: "Maya's MacBook Pro", kind: 'laptop', band: '5', dbm: -57 },
  { name: 'Office iMac', kind: 'desktop', band: '5', dbm: -45 },
  { name: 'iPad Pro', kind: 'tablet', band: '5', dbm: -61 },
  { name: 'PlayStation 5', kind: 'game', band: '5', dbm: -55 },
  { name: 'Bedroom Roku', kind: 'tv', band: '5', dbm: -66 },
  { name: "Sam's Pixel 8", kind: 'phone', band: '5', dbm: -59 },
  { name: 'Studio Mac mini', kind: 'desktop', band: '5', dbm: -50 },
  { name: 'Galaxy Tab S9', kind: 'tablet', band: '5', dbm: -63 },
  { name: 'Nintendo Switch', kind: 'game', band: '5', dbm: -70, offline: true },
  { name: "Work ThinkPad", kind: 'laptop', band: '5', dbm: -54 },
  // 2.4 GHz (13) — IoT-heavy, weaker signals
  { name: 'Kitchen Echo Dot', kind: 'speaker', band: '24', dbm: -68 },
  { name: 'Bedroom HomePod', kind: 'speaker', band: '24', dbm: -72 },
  { name: 'Sonos One', kind: 'speaker', band: '24', dbm: -65 },
  { name: 'Nest Thermostat', kind: 'generic', band: '24', dbm: -74 },
  { name: 'Front Door Cam', kind: 'generic', band: '24', dbm: -79 },
  { name: 'Backyard Cam', kind: 'generic', band: '24', dbm: -81 },
  { name: 'Garage Door', kind: 'generic', band: '24', dbm: -77 },
  { name: 'Hue Bridge', kind: 'generic', band: '24', dbm: -60 },
  { name: 'Smart Plug Lamp', kind: 'generic', band: '24', dbm: -73 },
  { name: 'Robot Vacuum', kind: 'generic', band: '24', dbm: -76 },
  { name: 'Bathroom Scale', kind: 'generic', band: '24', dbm: -83 },
  { name: 'Old Android Phone', kind: 'phone', band: '24', dbm: -70, offline: true },
  { name: 'Kids Fire Tablet', kind: 'tablet', band: '24', dbm: -75 },
  // Wired (6)
  { name: 'Home Server (NAS)', kind: 'desktop', band: 'wired' },
  { name: 'Living Room TV', kind: 'tv', band: 'wired' },
  { name: 'Office Printer', kind: 'printer', band: 'wired' },
  { name: 'Desktop PC', kind: 'desktop', band: 'wired' },
  { name: 'Xbox Series X', kind: 'game', band: 'wired', offline: true },
  { name: 'Mesh Node (Study)', kind: 'generic', band: 'wired' }
];

function mac(i: number): string {
  const h = (n: number) => n.toString(16).padStart(2, '0');
  return `DE:AD:BE:${h((i >> 8) & 0xff)}:${h(i & 0xff)}:${h((i * 37) & 0xff)}`.toUpperCase();
}
function ip(i: number): string {
  return `10.1.10.${100 + i}`;
}

// Precompute the device table once so IDs/IPs/MACs stay stable across the
// 5-second polling refresh (otherwise the map would reshuffle every tick).
// lan1 to lan3 have one device each; the rest hang off a switch on lan4.
const DEVICES = SEED.map((s, i) => ({
  ...s, mac: mac(i + 1), ip: ip(i + 1),
  ssid: s.band === 'wired' ? '' : s.band === '24' && s.kind === 'generic' ? 'Demo IoT' : 'Demo Home',
  port: s.band === '5' ? 'phy0-ap0' : s.band === '24' ? (s.kind === 'generic' ? 'phy1-ap1' : 'phy1-ap0') : `lan${Math.min(4, i - 24)}`
}));
const gone = new Set<string>();        // removed devices
const present = () => DEVICES.filter((d) => !gone.has(d.mac));
const online = () => present().filter((d) => !d.offline);

const now = Math.floor(Date.now() / 1000);
const UPTIME = 6 * 86400 + 4 * 3600 + 23 * 60; // 6d 4h 23m

// ---- per-object mock responses (return the inner `data`; call() wraps it) --
function board() {
  return {
    model: 'TL Router UI Demo Router (mock)',
    board_name: 'generic/demo',
    hostname: 'tl-router-ui-demo',
    release: { distribution: 'OpenWRT', version: '24.10.0', description: 'OpenWRT 24.10.0 (mock)' }
  };
}

function systemInfo() {
  const total = 512 * 1024 * 1024;
  const free = Math.round(total * 0.38);
  // gentle jitter so the live tiles visibly update each poll
  const jitter = () => 1 + (Math.random() - 0.5) * 0.04;
  return {
    uptime: UPTIME + (Math.floor(Date.now() / 1000) - now),
    load: [Math.round(0.42 * 65536 * jitter()), Math.round(0.37 * 65536), Math.round(0.3 * 65536)],
    memory: { total, free: Math.round(free * jitter()), available: Math.round(free * jitter()) }
  };
}

// /proc/stat "cpu" line whose counters grow on every read, at ~20 % busy
// with some jitter, so the CPU tile shows a plausible live value.
let mockCpuBusy = 0, mockCpuIdle = 0;
function procStat() {
  const busy = Math.round(20 * (1 + (Math.random() - 0.5) * 0.5));
  mockCpuBusy += busy;
  mockCpuIdle += 100 - busy;
  return { data: `cpu  ${mockCpuBusy} 0 0 ${mockCpuIdle} 0 0 0 0 0 0\n` };
}

function interfaceDump() {
  return {
    interface: [
      {
        interface: 'wan',
        up: true,
        proto: 'dhcp',
        l3_device: 'eth1',
        device: 'eth1',
        uptime: UPTIME,
        'ipv4-address': [{ address: MOCK_WAN_IP, mask: 24 }],
        'dns-server': ['1.1.1.1', '8.8.8.8'],
        route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1' }]
      },
      { interface: 'lan', up: true, proto: 'static', l3_device: 'br-lan', device: 'br-lan', uptime: UPTIME },
      { interface: 'guest', up: true, proto: 'static', l3_device: 'br-guest', device: 'br-guest', uptime: UPTIME },
      { interface: 'loopback', up: true, proto: 'static', l3_device: 'lo', device: 'lo', uptime: UPTIME }
    ]
  };
}

function hostHints() {
  const out: Record<string, { name: string; ipv4: string }> = {};
  for (const d of present()) out[d.mac] = { name: d.name, ipv4: d.ip };
  return out;
}

function dhcpLeases() {
  return {
    dhcp_leases: online().map((d) => ({
      macaddr: d.mac,
      ipaddr: d.ip,
      hostname: d.name,
      expires: 43200
    }))
  };
}

// Two radios; each advertises one interface we can "assoclist".
function wirelessStatus() {
  return {
    radio0: { config: { band: '5g', channel: 36 }, interfaces: [{ ifname: 'phy0-ap0', config: { mode: 'ap', ssid: 'Demo Home' } }] },
    radio1: { config: { band: '2g', channel: 6 }, interfaces: [
      { ifname: 'phy1-ap0', config: { mode: 'ap', ssid: 'Demo Home' } },
      { ifname: 'phy1-ap1', config: { mode: 'ap', ssid: 'Demo IoT' } },
      { section: 'guest', config: { mode: 'ap', ssid: 'Demo Guest', disabled: true } }
    ] }
  };
}

function assoclist(ifname: string) {
  return {
    results: online().filter((d) => d.port === ifname).map((d) => ({ mac: d.mac, signal: d.dbm ?? -60 }))
  };
}

// ---- counters: a smooth pseudo-random load per key, integrated over time ---
function hash(k: string): number {
  let h = 7;
  for (const c of k) h = (h * 31 + c.charCodeAt(0)) % 9973;
  return h;
}
/** Bytes per second at a moment; `scale` is the typical Mbps. */
function load(key: string, t: number, scale: number): number {
  const p = hash(key);
  const w = Math.sin(t / 11 + p) * 0.35 + Math.sin(t / 47 + p * 2) * 0.35 + Math.sin(t / 900 + p) * 0.3;
  return Math.max(0.02, 1 + w) * scale * 125000;
}
const totals = new Map<string, { t: number; bytes: number }>();
function counter(key: string, scale: number): number {
  const t = Date.now() / 1000;
  const c = totals.get(key) ?? { t: t - 1, bytes: scale * 4e9 };
  c.bytes += load(key, t, scale) * (t - c.t);
  c.t = t;
  totals.set(key, c);
  return Math.round(c.bytes);
}
const devScale = (d: { mac: string; kind: string }) =>
  (d.kind === 'tv' || d.kind === 'game' ? 9 : d.kind === 'generic' ? 0.05 : 1.6) * (0.4 + (hash(d.mac) % 10) / 8);

function deviceStatus() {
  const dev = (name: string, down: number, extra: object = {}) => ({
    up: true, carrier: true, type: 'Network device', ...extra,
    statistics: { rx_bytes: down ? counter(name + ':rx', down) : 0, tx_bytes: down ? counter(name + ':tx', down * 0.4) : 0 }
  });
  return {
    lo: dev('lo', 0.01),
    eth0: dev('eth0', 60, { devtype: 'ethernet', speed: '2500F' }),
    eth1: dev('eth1', 48, { devtype: 'ethernet', speed: '2500F' }),
    'br-lan': dev('br-lan', 20, { type: 'bridge', 'bridge-members': ['lan1', 'lan2', 'lan3', 'lan4', 'lan5', 'phy0-ap0', 'phy1-ap0', 'phy1-ap1'] }),
    lan1: dev('lan1', 6, { devtype: 'dsa', speed: '1000F' }),
    lan2: dev('lan2', 9, { devtype: 'dsa', speed: '1000F' }),
    lan3: dev('lan3', 0.2, { devtype: 'dsa', speed: '100F' }),
    lan4: dev('lan4', 3, { devtype: 'dsa', speed: '1000F' }),
    lan5: dev('lan5', 0, { devtype: 'dsa', speed: '-1F', carrier: false }),
    'phy0-ap0': dev('phy0-ap0', 34, { devtype: 'wlan' }),
    'phy1-ap0': dev('phy1-ap0', 4, { devtype: 'wlan' }),
    'phy1-ap1': dev('phy1-ap1', 0.6, { devtype: 'wlan' }),
    wg0: { ...dev('wg0', 0), up: false, carrier: false }
  };
}

// The tl-router-ui-devices service.
function tracked() {
  const t = Math.floor(Date.now() / 1000);
  const out: Record<string, object> = {};
  for (const d of present()) {
    const shared = d.port === 'lan4';   // several devices behind one port
    const live = !d.offline && !shared && !isBlocked(d.mac);
    out[d.mac.toLowerCase()] = {
      first: now - 86400 * (1 + (hash(d.mac) % 90)) - (hash(d.mac) % 80000), last: d.offline ? now - 7200 * (1 + (hash(d.mac) % 40)) : t,
      net: d.ssid, band: d.band, port: d.port, ip: d.ip, name: d.name, online: !d.offline,
      down: live ? counter(d.mac + ':down', devScale(d)) : null,
      up: live ? counter(d.mac + ':up', devScale(d) * 0.15) : null
    };
  }
  return { now: t, devices: out };
}
function throughput(minutes: number) {
  const end = Math.floor(Date.now() / 60000) * 60;
  const t = Array.from({ length: Math.min(1440, minutes || 1440) }, (_, i) => end - (Math.min(1440, minutes || 1440) - 1 - i) * 60);
  return { now: Math.floor(Date.now() / 1000), step: 60, t, rx: t.map((x) => Math.round(load('wan-rx', x / 9, 48))), tx: t.map((x) => Math.round(load('wan-tx', x / 9, 9))) };
}
// One made-up log line every 2 s, so the System Log screen has something live.
const LOG_LINES: [priority: number, msg: string][] = [
  [30, 'dnsmasq-dhcp[1]: DHCPACK(br-lan) 10.1.10.106 de:ad:be:00:06:de PlayStation-5'],
  [30, 'hostapd: phy1-ap0: STA de:ad:be:00:0e:06 IEEE 802.11: associated (aid 4)'],
  [29, 'netifd: Interface \'guest\' is now up'],
  [6, 'kernel: br-lan: port 3(lan3) entered forwarding state'],
  [28, 'dnsmasq[1]: possible DNS-rebind attack detected: printer.example'],
  [30, 'hostapd: phy0-ap0: STA de:ad:be:00:12:9a WPA: group key handshake completed (RSN)'],
  [27, 'uhttpd[2204]: connection reset by 10.1.10.129']
];
function logRead(lines: number) {
  const now = Math.floor(Date.now() / 2000);
  return { log: Array.from({ length: lines }, (_, i) => {
    const id = now - lines + 1 + i, [priority, msg] = LOG_LINES[hash('log' + id) % LOG_LINES.length];
    return { id: id - 800000000, priority, source: 1, time: id * 2000, msg };
  }) };
}
function removeOrAllow(method: string, macArg: string, refuse: boolean) {
  const m = macArg.toUpperCase();
  const d = DEVICES.find((x) => x.mac === m);
  dropSections('dhcp', (s) => String(s.mac).toUpperCase() === m);
  dropSections('firewall', (s) => String(s.src_mac).toUpperCase() === m);
  const dns = 'untangled_dns_' + m.toLowerCase().replace(/:/g, '');
  dropSections('dhcp', (s) => s['.name'] === dns);
  dropSections('firewall', (s) => String(s['.name']).startsWith(dns));
  if (method === 'allow') { gone.delete(m); return { allowed: true }; }
  gone.add(m);
  if (refuse) {
    addSection('dhcp', 'host', { mac: m, ip: 'ignore', name: d?.name ?? m });
    addSection('firewall', 'rule', { name: `Block: ${d?.name ?? m}`, src_mac: m, enabled: '1' });
  } else {
    setTimeout(() => gone.delete(m), 15000);   // it still knows the password
  }
  return { removed: true, disconnected: true };
}

// Files written by the screens (bandwidth limits, crontab).
const files: Record<string, string> = {};

// A small in-memory UCI for the configs the Devices and LAN screens write.
type UciState = Record<string, Record<string, Record<string, unknown>>>;
let uci: UciState = {
  network: {
    brlan: { '.type': 'device', '.name': 'brlan', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3', 'lan4', 'lan5'] },
    lan: { '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static', ipaddr: '10.1.10.1', netmask: '255.255.255.0' },
    wan: { '.type': 'interface', '.name': 'wan', device: 'eth1', proto: 'dhcp' }
  },
  dhcp: {
    lan: { '.type': 'dhcp', '.name': 'lan', interface: 'lan', start: '100', limit: '150', leasetime: '12h' },
    nas: { '.type': 'host', '.name': 'nas', mac: DEVICES[25].mac, ip: DEVICES[25].ip }
  },
  firewall: {
    defaults: { '.type': 'defaults', '.name': 'defaults' },
    zlan: { '.type': 'zone', '.name': 'zlan', name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
    zwan: { '.type': 'zone', '.name': 'zwan', name: 'wan', network: ['wan'], input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1' },
    fwd: { '.type': 'forwarding', '.name': 'fwd', src: 'lan', dest: 'wan' }
  }
};
const copy = (s: UciState): UciState => JSON.parse(JSON.stringify(s));
let applied = copy(uci), beforeApply = applied;   // what a rollback goes back to
const isBlocked = (mac: string) =>
  Object.values(uci.firewall).some((s) => String(s.name).startsWith('Block:') && String(s.src_mac).toUpperCase() === mac && s.enabled !== '0');
let uciId = 1;
function addSection(config: string, type: string, values: Record<string, unknown>, id = `cfg${uciId++}`): string {
  uci[config][id] = { '.type': type, '.name': id, ...values };
  return id;
}
function dropSections(config: string, hit: (s: Record<string, unknown>) => boolean) {
  for (const [id, s] of Object.entries(uci[config])) if (hit(s)) delete uci[config][id];
}
function mockUci(method: string, p: Record<string, any>): unknown {
  if (method === 'apply') { beforeApply = applied; applied = copy(uci); return {}; }
  if (method === 'rollback') { uci = copy(beforeApply); applied = beforeApply; return {}; }
  const c = uci[p.config];
  if (!c) return {};
  if (method === 'get' && p.section) return c[p.section] ? { values: JSON.parse(JSON.stringify(c[p.section])) } : {};
  if (method === 'get') return { values: JSON.parse(JSON.stringify(c)) };
  if (method === 'add') return { section: addSection(p.config, p.type, p.values ?? {}, p.name) };
  if (method === 'set' && c[p.section]) Object.assign(c[p.section], p.values);
  if (method === 'delete' && p.option) delete c[p.section]?.[p.option];
  else if (method === 'delete') delete c[p.section];
  return {};
}

/** Return the mock `data` for a given ubus object/method, or undefined if we
 *  don't model it (caller then gets an empty object, matching net.ts catches). */
export function mockCall(object: string, method: string, params: Record<string, unknown>): unknown {
  const key = `${object}.${method}`;
  switch (key) {
    case 'session.login':
      return {
        ubus_rpc_session: 'mocksession0000000000000000000000',
        timeout: 3600,
        expires: 3600,
        acls: {},
        data: { username: String(params.username ?? 'root') }
      };
    case 'session.destroy':
      return {};
    case 'system.board':
      return board();
    case 'system.info':
      return systemInfo();
    case 'network.interface.dump':
      return interfaceDump();
    case 'luci-rpc.getHostHints':
      return hostHints();
    case 'luci-rpc.getDHCPLeases':
      return dhcpLeases();
    case 'network.wireless.status':
      return wirelessStatus();
    case 'network.device.status':
      return deviceStatus();
    case 'untangled.devices.list':
      return tracked();
    case 'untangled.devices.history':
      return throughput(Number(params.minutes) || 0);
    case 'untangled.devices.remove':
    case 'untangled.devices.allow':
      return removeOrAllow(method, String(params.mac), !!params.refuse);
    case 'log.read':
      return logRead(Number(params.lines) || 200);
    case 'untangled.devices.cut':
      return { cut: true };
    case 'untangled.deco.status':
    case 'untangled.deco.configure':
    case 'untangled.deco.refresh':
    case 'untangled.deco.forget':
      return mockDeco(method, params);
    case 'uci.get':
    case 'uci.add':
    case 'uci.set':
    case 'uci.delete':
    case 'uci.apply':
    case 'uci.rollback':
      return mockUci(method, params);
    case 'iwinfo.assoclist':
      return assoclist(String(params.device ?? ''));
    case 'file.read':
      return params.path === '/proc/stat' ? procStat() : String(params.path) in files ? { data: files[String(params.path)] } : {};
    case 'file.write':
      files[String(params.path)] = String(params.data);
      return {};
    case 'file.exec':
      return params.command === '/sbin/fw4' ? { code: 0 } : {};
    default:
      // Unknown object: behave like NO_DATA so callers fall back gracefully.
      return {};
  }
}
