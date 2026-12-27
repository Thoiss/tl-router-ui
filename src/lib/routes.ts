// Static routes: the `route` (IPv4) and `route6` (IPv6) sections of
// /etc/config/network, the same ones LuCI edits under Network > Routing.
import { call, uciSet, uciAdd, uciDelete, uciApplyRollback } from './ubus';
import { isIpv4, isIntIn } from './validate';

export interface StaticRoute {
  id: string;          // uci section; '' = not saved yet
  target: string;      // CIDR: 10.0.8.0/24 or fd00:8::/64
  gateway: string;     // '' = directly on the interface
  iface: string;
  metric: string;      // '' = default
  enabled: boolean;
  extra: string[];     // options set elsewhere ("table 100"); kept when saving
  active: boolean | null;   // is the router using it now? null = unknown
}
export interface RouteIface { name: string; up: boolean; nets: string[]; }

const KNOWN = ['target', 'netmask', 'gateway', 'interface', 'metric', 'disabled'];
const truthy = (v: unknown) => v === '1' || v === 1 || v === true;

interface Net { v6: boolean; addr: bigint; len: number; }

function address(s: string): { v6: boolean; addr: bigint } | null {
  if (isIpv4(s)) return { v6: false, addr: s.split('.').reduce((a, o) => (a << 8n) | BigInt(+o), 0n) };
  if (!/^[0-9a-f:.]+$/i.test(s) || !s.includes(':')) return null;
  let host: string;
  try { host = new URL(`http://[${s}]/`).hostname.slice(1, -1); } catch { return null; }
  const [head, tail] = host.split('::').map((p) => (p ? p.split(':') : []));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return { v6: true, addr: groups.reduce((a, g) => (a << 16n) | BigInt('0x' + g), 0n) };
}
/** An address with or without a prefix length; without one it is a single device. */
export function parseNet(s: string): Net | null {
  const m = s.trim().match(/^([^/\s]+)(?:\/(\d{1,3}))?$/);
  const a = m && address(m[1]);
  if (!a) return null;
  const bits = a.v6 ? 128 : 32, len = m![2] === undefined ? bits : +m![2];
  return len <= bits ? { ...a, len } : null;
}
const start = (n: Net) => { const host = BigInt((n.v6 ? 128 : 32) - n.len); return (n.addr >> host) << host; };
const key = (s: string) => { const n = parseNet(s); return n ? `${n.v6 ? 6 : 4} ${start(n)}/${n.len}` : ''; };
const v4 = (a: bigint) => [24n, 16n, 8n, 0n].map((b) => (a >> b) & 255n).join('.');
const inNet = (ip: string, net: string) => {
  const a = parseNet(ip), n = parseNet(net);
  return !!a && !!n && a.v6 === n.v6 && start({ ...a, len: n.len }) === start(n);
};
export const isV6 = (r: StaticRoute) => r.target.includes(':');

function maskToPrefix(mask: string): number {
  return mask.split('.').reduce((n, o) => n + (+o).toString(2).replace(/0/g, '').length, 0);
}
function fullTarget(s: any): string {
  const t = String(s.target ?? '');
  if (t.includes('/') || !t) return t;
  if (s['.type'] === 'route6') return t + '/128';
  return `${t}/${s.netmask ? maskToPrefix(String(s.netmask)) : 32}`;   // the older target + netmask pair
}

export async function loadRoutes(): Promise<{ routes: StaticRoute[]; ifaces: RouteIface[] }> {
  const [cfg, dump] = await Promise.all([
    call<any>('uci', 'get', { config: 'network' }),
    call<any>('network.interface', 'dump').catch(() => null)
  ]);
  const values = cfg?.values ?? {};
  const live: any[] | null = Array.isArray(dump?.interface) ? dump.interface : null;
  const ifaces: RouteIface[] = [];
  const routes: StaticRoute[] = [];
  for (const [id, s] of Object.entries<any>(values)) {
    if (s['.type'] === 'interface' && id !== 'loopback') {
      const l = live?.find((x) => x.interface === id);
      const nets = [...(l?.['ipv4-address'] ?? []), ...(l?.['ipv6-address'] ?? [])].map((a: any) => `${a.address}/${a.mask}`);
      ifaces.push({ name: id, up: !!l?.up, nets });
    }
    if (s['.type'] !== 'route' && s['.type'] !== 'route6') continue;
    const target = fullTarget(s), iface = String(s.interface ?? '');
    const now = live?.find((x) => x.interface === iface)?.route ?? [];
    routes.push({
      id, target, iface,
      gateway: String(s.gateway ?? ''),
      metric: String(s.metric ?? ''),
      enabled: !truthy(s.disabled),
      extra: Object.entries(s).filter(([k]) => !k.startsWith('.') && !KNOWN.includes(k)).map(([k, v]) => `${k} ${v}`),
      active: live ? now.some((x: any) => key(`${x.target}/${x.mask}`) === key(target)) : null
    });
  }
  return { routes, ifaces };
}

/** Why this route cannot work, or '' when it is fine. */
export function routeProblem(r: StaticRoute, others: StaticRoute[]): string {
  const net = parseNet(r.target);
  if (!net) return 'Enter the destination as a network, like 10.0.8.0/24 or fd00:8::/64.';
  if (start(net) !== net.addr) {
    return net.v6
      ? `The part of ${r.target} after the first ${net.len} bits must be zero.`
      : `${r.target} is an address inside a network. Did you mean ${v4(start(net))}/${net.len}?`;
  }
  if (r.gateway) {
    const gw = address(r.gateway);
    if (!gw) return 'The gateway must be an IP address, like 192.168.1.2.';
    if (gw.v6 !== net.v6) return `The gateway must be an ${net.v6 ? 'IPv6' : 'IPv4'} address, like the destination.`;
  }
  if (!r.iface) return 'Choose the interface the route goes through.';
  if (r.metric && !isIntIn(r.metric, 0, 4294967295)) return 'The metric must be a whole number.';
  const table = (x: StaticRoute) => x.extra.find((e) => e.startsWith('table ')) ?? '';
  const same = others.find((o) => o.id !== r.id && key(o.target) === key(r.target) && (+o.metric || 0) === (+r.metric || 0) && table(o) === table(r));
  if (same) return `There is already a route to ${same.target}. Change that one, or give this one another metric.`;
  return '';
}

/** A gateway the interface cannot reach directly makes the router skip the route. */
export function gatewayHint(r: StaticRoute, ifaces: RouteIface[]): string {
  const gw = address(r.gateway), i = ifaces.find((x) => x.name === r.iface);
  if (!gw || !i || r.extra.includes('onlink 1') || (gw.v6 && r.gateway.toLowerCase().startsWith('fe80:'))) return '';
  const nets = i.nets.filter((n) => n.includes(':') === gw.v6);
  return nets.length && !nets.some((n) => inNet(r.gateway, n)) ? `${r.gateway} is not in the network of ${i.name} (${nets.join(', ')}), so this route will probably not work.` : '';
}

/** Applies with a rollback timer: follow up with startRollbackConfirm(). */
export async function saveRoute(r: StaticRoute, before?: StaticRoute): Promise<void> {
  const n = parseNet(r.target)!;
  const values: Record<string, unknown> = {
    interface: r.iface,
    target: r.target.includes('/') ? r.target : `${r.target}/${n.len}`,
    disabled: r.enabled ? '0' : '1'
  };
  if (r.gateway) values.gateway = r.gateway;
  if (r.metric) values.metric = r.metric;
  if (!before) {
    await uciAdd('network', n.v6 ? 'route6' : 'route', undefined, values);
  } else {
    await uciSet('network', r.id, values);
    await uciDelete('network', r.id, 'netmask').catch(() => {});   // now part of the target
    if (!r.gateway && before.gateway) await uciDelete('network', r.id, 'gateway');
    if (!r.metric && before.metric) await uciDelete('network', r.id, 'metric');
  }
  await uciApplyRollback();
}

export async function deleteRoute(id: string): Promise<void> {
  await uciDelete('network', id);
  await uciApplyRollback();
}
