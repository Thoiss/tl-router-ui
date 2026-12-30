// Networks next to the main LAN, each with its own ports, addresses and firewall
// zone, for example to keep a TV box or smart devices away from your computers.
//
// Every network is a bridge, also with one port: ports can then be moved without
// changing anything else, and Wi-Fi can join it. A port is always in one network;
// what leaves another network goes back to `lan`. Routers that split their ports
// with VLANs are only shown: changing ports there needs the VLAN table as well.
import { call, uciGet, uciSet, uciAdd, uciDelete, firewallApply } from './ubus';
import { interfaceAddress } from './lan';
import { isIpv4, isNetmask } from './validate';

export const MAIN = 'lan';

export interface Access {
  internet: boolean;   // may use the internet connection
  fromMain: boolean;   // devices on `lan` may open connections to it
  toMain: boolean;     // it may open connections to devices on `lan`
}
export interface LanNet extends Access {
  name: string;
  ipaddr: string; netmask: string;
  moreAddresses: string[];               // further addresses set elsewhere, kept
  ports: string[];
  bridge: string;                        // uci section of its bridge; '' = has none yet
  wifi: string[];                        // names of the Wi-Fi networks on it
  zone: string; zoneId: string;          // '' = in no firewall zone
  shares: string[];                      // other networks in the same zone
  dhcp: { start: number; limit: number } | null;
}
export interface LanSetup {
  nets: LanNet[];                        // `lan` first
  ports: { name: string; net: string }[];   // net '' = not used
  locked: '' | 'vlan' | 'switch' | 'bridge';   // why ports cannot be changed here
  elsewhere: { name: string; ipaddr: string; netmask: string }[];   // internet, VPN
  taken: string[];                       // names a new network cannot have
  bridges: Record<string, string>;       // bridge name -> uci section
  mainZone: string; wanZone: string;     // '' = there is none
}
export interface NetForm extends Access {
  name: string; ipaddr: string; netmask: string;
  dhcp: boolean; ports: string[];        // only for a new network
  separate: boolean;                     // leave a zone shared with other networks
}

const on = (v: unknown) => ['1', 'true', 'on', 'yes', 'enabled'].includes(String(v));
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : []);
const toInt = (ip: string) => ip.trim().split('.').reduce((n, o) => n * 256 + +o, 0);
const sizeOf = (mask: string) => 2 ** 32 - toInt(mask);   // addresses in the network
const maskOf = (prefix: number) => [24, 16, 8, 0].map((s) => ((prefix ? (0xffffffff << (32 - prefix)) >>> 0 : 0) >>> s) & 255).join('.');
const prefixOf = (mask: string) => 32 - Math.log2(sizeOf(mask));
type Range = { ipaddr: string; netmask: string };
const overlaps = (a: Range, b: Range) => {
  const size = Math.max(sizeOf(a.netmask), sizeOf(b.netmask));
  return Math.floor(toInt(a.ipaddr) / size) === Math.floor(toInt(b.ipaddr) / size);
};

type Sections = [string, any][];
async function sections(config: string): Promise<Sections> {
  const r: any = await uciGet(config);
  return Object.entries(r?.values ?? {});
}
const ofType = (all: Sections, type: string) => all.filter(([, s]) => s['.type'] === type);
const forwards = (fw: Sections, src: string, dest: string) =>
  ofType(fw, 'forwarding').filter(([, s]) => s.src === src && s.dest === dest && String(s.enabled ?? '1') !== '0');

export async function loadNetworks(): Promise<LanSetup> {
  const [net, dhcp, fw, wifi, devs, dump] = await Promise.all([
    sections('network'),
    sections('dhcp'),
    sections('firewall'),
    sections('wireless').catch(() => [] as Sections),   // a router without Wi-Fi has no such file
    call<Record<string, any>>('network.device', 'status').catch(() => ({}) as Record<string, any>),
    call<any>('network.interface', 'dump').catch(() => null)
  ]);
  const zones = ofType(fw, 'zone');
  const zoneOf = (name: string) => zones.find(([, z]) => list(z.network).includes(name));
  const zoneName = (z?: [string, any]) => (z ? String(z[1].name ?? z[0]) : '');
  // Never the internet side: the zones that masquerade.
  const outside = new Set(['loopback', 'wan', 'wan6', ...zones.filter(([, z]) => on(z.masq)).flatMap(([, z]) => list(z.network))]);
  const mainZone = zoneName(zoneOf(MAIN));
  const wanZone = zoneName(zoneOf('wan') ?? zones.find(([, z]) => on(z.masq)));

  const bridgeSections = ofType(net, 'device').filter(([, d]) => d.type === 'bridge');
  const bridges = Object.fromEntries(bridgeSections.map(([id, d]) => [String(d.name), id]));
  const portsOf = (bridge: string) => list(bridgeSections.find(([id]) => id === bridge)?.[1].ports);

  const nets: LanNet[] = [];
  for (const [name, s] of ofType(net, 'interface')) {
    if (s.proto !== 'static' || outside.has(name)) continue;
    const { ipaddr, netmask } = interfaceAddress(s);
    if (!isIpv4(ipaddr) || !isNetmask(netmask)) continue;
    const device = String(s.device ?? ''), bridge = bridges[device] ?? '';
    const z = zoneOf(name), zone = zoneName(z);
    const pool = ofType(dhcp, 'dhcp').find(([, d]) => d.interface === name)?.[1];
    nets.push({
      name, ipaddr, netmask, bridge, zone, zoneId: z?.[0] ?? '',
      moreAddresses: Array.isArray(s.ipaddr) ? s.ipaddr.slice(1).map(String) : [],
      ports: bridge ? portsOf(bridge) : /^(br-|@)/.test(device) || devs[device]?.devtype === 'wlan' ? [] : list(device),
      wifi: ofType(wifi, 'wifi-iface').filter(([, w]) => list(w.network).includes(name)).map(([, w]) => String(w.ssid ?? '')),
      shares: z ? list(z[1].network).filter((n) => n !== name) : [],
      internet: !!zone && forwards(fw, zone, wanZone).length > 0,
      fromMain: !!zone && (zone === mainZone || forwards(fw, mainZone, zone).length > 0),
      toMain: !!zone && (zone === mainZone || forwards(fw, zone, mainZone).length > 0),
      dhcp: pool && !on(pool.ignore) && pool.dhcpv4 !== 'disabled' ? { start: +(pool.start ?? 100), limit: +(pool.limit ?? 150) } : null
    });
  }
  nets.sort((a, b) => Number(b.name === MAIN) - Number(a.name === MAIN));

  // Ports nobody uses. Behind a built-in switch the `ethernet` devices are the
  // inside of the router, so there only the ports of the switch itself count.
  const used = new Set(net.flatMap(([, s]) =>
    [...list(s.device), ...list(s.ports), ...list(s.ifname)].flatMap((d) => [d, d.replace(/[.:].*$/, '')])));
  const kind = Object.values(devs).some((d) => d?.devtype === 'dsa') ? 'dsa' : 'ethernet';
  const free = Object.keys(devs).filter((d) => devs[d]?.devtype === kind && d !== 'lo' && !used.has(d));
  const ports = [...nets.flatMap((n) => n.ports.map((name) => ({ name, net: n.name }))), ...free.map((name) => ({ name, net: '' }))]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  const main = nets.find((n) => n.name === MAIN);
  const locked = net.some(([, s]) => /^switch/.test(s['.type'])) ? 'switch'
    : ofType(net, 'bridge-vlan').length || bridgeSections.some(([, d]) => on(d.vlan_filtering)) || ports.some((p) => p.name.includes('.')) ? 'vlan'
    : main?.bridge ? '' : 'bridge';

  const elsewhere = (dump?.interface ?? []).filter((i: any) => i.interface !== 'loopback' && !nets.some((n) => n.name === i.interface))
    .flatMap((i: any) => (i['ipv4-address'] ?? []).map((a: any) => ({ name: String(i.interface), ipaddr: String(a.address), netmask: maskOf(+a.mask) })))
    .filter((r: Range) => isIpv4(r.ipaddr) && isNetmask(r.netmask));
  const taken = [...new Set([...net.map(([id]) => id), ...dhcp.map(([id]) => id), ...zones.map((z) => zoneName(z)), 'lan', 'wan', 'wan6', 'loopback'])];
  return { nets, ports, locked, elsewhere, taken, bridges, mainZone, wanZone };
}

/** A free 192.168.x.1 for a new network. */
export function freeAddress(s: LanSetup): string {
  const used = [...s.nets, ...s.elsewhere];
  for (const n of [20, 30, 40, 50, 60, 70, 80, 90, ...Array.from({ length: 253 }, (_, i) => i + 2)]) {
    const r = { ipaddr: `192.168.${n}.1`, netmask: '255.255.255.0' };
    if (!used.some((u) => overlaps(r, u))) return r.ipaddr;
  }
  return '';
}

/** Why the router cannot have this address on network `name`, or ''. */
export function addressProblem(s: LanSetup, name: string, a: Range): string {
  if (!isIpv4(a.ipaddr)) return 'Enter a valid router address (e.g. 192.168.20.1)';
  if (!isNetmask(a.netmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0)';
  const size = sizeOf(a.netmask), host = toInt(a.ipaddr) % size;
  if (size < 8) return 'This network is too small. Use 255.255.255.0.';
  if (host === 0 || host === size - 1) return `The ${host ? 'last' : 'first'} address of a network cannot be used by a device. Use the one ${host ? 'before' : 'after'} ${a.ipaddr}.`;
  const clash = [...s.nets.filter((n) => n.name !== name), ...s.elsewhere].find((n) => overlaps(a, n));
  if (clash) return `These addresses are already used by ${clash.name} (${clash.ipaddr}). Choose another range, like ${freeAddress(s)}.`;
  const pool = s.nets.find((n) => n.name === name)?.dhcp;
  if (pool && pool.start + pool.limit > size) return 'The DHCP addresses do not fit in this network. Change them on the DHCP page first.';
  return '';
}

/** Why this cannot be saved, or ''. `before` is the network being edited. */
export function networkProblem(s: LanSetup, f: NetForm, before?: LanNet): string {
  if (!before) {
    // Bridge and firewall names are built from it, and those have a short limit.
    if (!/^[a-z][a-z0-9_]{0,10}$/.test(f.name)) return 'The name can have up to 11 small letters and numbers, and starts with a letter (e.g. iptv)';
    if (s.taken.includes(f.name) || s.bridges[`br-${f.name}`]) return `The name ${f.name} is already in use`;
    const last = lastPort(s, f.ports);
    if (last) return last;
  }
  return addressProblem(s, f.name, f);
}
const lastPort = (s: LanSetup, moved: string[]) => {
  const has = s.ports.filter((p) => p.net === MAIN).map((p) => p.name);
  return has.length && has.every((p) => moved.includes(p)) ? 'Keep at least one port in lan, or you could lose access to the router.' : '';
};
/** Why the ports cannot be divided like this (port -> network), or ''. */
export const portsProblem = (s: LanSetup, to: Record<string, string>): string =>
  (Object.values(to).includes(MAIN) ? '' : lastPort(s, Object.keys(to).filter((p) => to[p] !== MAIN)));

// ---- Staging: nothing below is live until firewallApply() -------------------

async function stageBridge(s: LanSetup, name: string, bridge: string, ports: string[], hadPorts: boolean): Promise<void> {
  const id = bridge || s.bridges[`br-${name}`];
  if (id) {
    // Without a port the bridge has to exist too, or the network goes down.
    await uciSet('network', id, ports.length ? { ports } : { bridge_empty: '1' });
    if (!ports.length && hadPorts) await uciDelete('network', id, 'ports');
  } else {
    await uciAdd('network', 'device', undefined, { type: 'bridge', name: `br-${name}`, bridge_empty: '1', ...(ports.length ? { ports } : {}) });
  }
  if (!bridge) await uciSet('network', name, { device: `br-${name}` });
}

async function stagePorts(s: LanSetup, to: Record<string, string>, leaveOut = ''): Promise<void> {
  const next = s.ports.map((p) => ({ name: p.name, net: to[p.name] ?? p.net }));
  for (const n of s.nets) {
    if (n.name === leaveOut) continue;
    const ports = next.filter((p) => p.net === n.name).map((p) => p.name);
    if ([...ports].sort().join() !== [...n.ports].sort().join()) await stageBridge(s, n.name, n.bridge, ports, n.ports.length > 0);
  }
}

/** A zone that lets nothing in or through, except asking for an address and names. */
async function stageZone(name: string): Promise<void> {
  await uciAdd('firewall', 'zone', undefined, { name, network: [name], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' });
  await uciAdd('firewall', 'rule', undefined, { name: `${name}: DHCP`, src: name, family: 'ipv4', proto: ['udp'], dest_port: '67', target: 'ACCEPT' });
  await uciAdd('firewall', 'rule', undefined, { name: `${name}: DNS`, src: name, proto: ['tcp', 'udp'], dest_port: '53', target: 'ACCEPT' });
}

async function stageAccess(s: LanSetup, fw: Sections, zone: string, before: Access, a: Access): Promise<void> {
  const pairs: [boolean, boolean, string, string][] = [
    [before.internet, a.internet, zone, s.wanZone],
    [before.fromMain, a.fromMain, s.mainZone, zone],
    [before.toMain, a.toMain, zone, s.mainZone]
  ];
  for (const [was, now, src, dest] of pairs) {
    if (was === now || !src || !dest) continue;
    if (now) await uciAdd('firewall', 'forwarding', undefined, { src, dest });
    else for (const [id] of forwards(fw, src, dest)) await uciDelete('firewall', id);
  }
}

async function stageLeaveZone(fw: Sections, n: LanNet): Promise<void> {
  const z = fw.find(([id]) => id === n.zoneId)?.[1];
  if (z) await uciSet('firewall', n.zoneId, { network: list(z.network).filter((x) => x !== n.name) });
}

const NONE: Access = { internet: false, fromMain: false, toMain: false };
const allTo = (ports: string[], net: string) => Object.fromEntries(ports.map((p) => [p, net]));

// Everything below applies with a rollback timer: follow up with startRollbackConfirm().

/** Divide the ports: port -> network. Ports that are not named stay where they are. */
export async function movePorts(s: LanSetup, to: Record<string, string>): Promise<void> {
  await stagePorts(s, to);
  await firewallApply(true);
}

export async function createNetwork(s: LanSetup, f: NetForm): Promise<void> {
  const size = sizeOf(f.netmask);
  await uciAdd('network', 'interface', f.name, { proto: 'static', device: `br-${f.name}`, ipaddr: f.ipaddr, netmask: f.netmask });
  await stagePorts(s, allTo(f.ports, f.name));
  await stageBridge(s, f.name, '', f.ports, false);
  if (f.dhcp) {
    await uciAdd('dhcp', 'dhcp', f.name, {
      interface: f.name, leasetime: '12h',
      ...(size >= 256 ? { start: '100', limit: '150' } : { start: '2', limit: String(size - 3) })
    });
  }
  await stageZone(f.name);
  await stageAccess(s, [], f.name, NONE, f);
  await firewallApply(true);
}

export async function updateNetwork(s: LanSetup, before: LanNet, f: NetForm): Promise<void> {
  if (f.ipaddr !== before.ipaddr || f.netmask !== before.netmask) {
    await uciSet('network', before.name, before.moreAddresses.length
      ? { ipaddr: [`${f.ipaddr}/${prefixOf(f.netmask)}`, ...before.moreAddresses] }
      : { ipaddr: f.ipaddr, netmask: f.netmask });
  }
  const fw = await sections('firewall');
  if (!before.zoneId || (before.shares.length && f.separate)) {
    await stageLeaveZone(fw, before);
    await stageZone(before.name);
    await stageAccess(s, [], before.name, NONE, f);
  } else if (!before.shares.length) {
    await stageAccess(s, fw, before.zone, before, f);
  }
  await firewallApply(true);
}

/** Remove a network with everything that only it uses. Its ports go to `lan`. */
export async function removeNetwork(s: LanSetup, n: LanNet): Promise<void> {
  const [net, dhcp, fw] = await Promise.all([sections('network'), sections('dhcp'), sections('firewall')]);
  if (!s.locked) await stagePorts(s, allTo(n.ports, MAIN), n.name);
  const device = net.find(([id]) => id === n.name)?.[1].device;
  if (n.bridge && !net.some(([id, x]) => id !== n.name && x.device === device)) await uciDelete('network', n.bridge);
  for (const [id, r] of net) if (/^route6?$/.test(r['.type']) && r.interface === n.name) await uciDelete('network', id);
  await uciDelete('network', n.name);
  for (const [id, d] of dhcp) if (d['.type'] === 'dhcp' && d.interface === n.name) await uciDelete('dhcp', id);
  if (n.shares.length) await stageLeaveZone(fw, n);
  else if (n.zoneId) {
    for (const [id, r] of fw) if (r['.type'] !== 'zone' && (r.src === n.zone || r.dest === n.zone)) await uciDelete('firewall', id);
    await uciDelete('firewall', n.zoneId);
  }
  await firewallApply(true);
}
