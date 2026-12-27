// Bandwidth limits for one device or one network, kept in a single nftables
// file that fw4 includes in its own table. No package is needed. Traffic above
// the limit is dropped, which makes the sender slow down.
//   - Only internet traffic counts: anything between two private addresses
//     (a NAS, another VLAN) is let through first.
//   - A device is recognised by MAC on the way out. The way back only shows an
//     IP, so the addresses it sends from are remembered in a set. That works
//     without a fixed IP and covers IPv6.
//   - Flow offloading hands connections past these rules, so the limits (and
//     Smart Queue) need it off.
// The file is the only place limits are stored. A `# limit` line describes each
// one; the rules below it are written from those lines.
import { call, uciGet, uciSet, firewallApply, UbusError } from './ubus';

const PATH = '/etc/nftables.d/90-untangled-limits.nft';
const NOT_FOUND = 4, NO_DATA = 5;

export interface Limit {
  kind: 'device' | 'network';
  id: string;       // MAC (upper case) or network name
  dev: string;      // network only: the device its rules match on
  down: number;     // Mbit/s, 0 = no limit
  up: number;
}
export interface Network { name: string; dev: string; }

const MAC = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const NAME = /^[\w.-]{1,32}$/;        // UCI section name
const DEV = /^[\w.@-]{1,15}$/;        // Linux interface name
export const MIN_MBPS = 0.1, MAX_MBPS = 10000;
const rateOk = (n: number) => n === 0 || (Number.isFinite(n) && n >= MIN_MBPS && n <= MAX_MBPS);

/** Everything that ends up in the file has to pass here. */
function valid(l: Limit): boolean {
  return rateOk(l.down) && rateOk(l.up) && l.down + l.up > 0 &&
    (l.kind === 'device' ? MAC.test(l.id) : NAME.test(l.id) && DEV.test(l.dev));
}

export function parseLimits(file: string): Limit[] {
  const out: Limit[] = [];
  for (const line of file.split('\n')) {
    const m = line.match(/^# limit (device|network) (\S+) (\S+) down=([\d.]+) up=([\d.]+)$/);
    if (!m) continue;
    const l: Limit = { kind: m[1] as Limit['kind'], id: m[2], dev: m[3] === '-' ? '' : m[3], down: +m[4], up: +m[5] };
    if (valid(l)) out.push(l);
  }
  return out;
}

/** The part of a rule that drops what is above `mbps`. The burst is 0.1 s of
 *  traffic, but never below one 64 KB segment as the kernel hands them over:
 *  a smaller burst would drop every one of those. */
function over(mbps: number): string {
  const rate = Math.round(mbps * 125000);
  return `limit rate over ${rate} bytes/second burst ${Math.max(128000, Math.round(rate / 10))} bytes counter drop`;
}

export function renderLimits(limits: Limit[]): string {
  const head = [
    '# Bandwidth limits, written by TL Router UI (QoS page). Changes made here by',
    '# hand are lost at the next save.'
  ];
  const sets: string[] = [], learn: string[] = [], rules: string[] = [];
  // Devices first, so what they lose does not count towards their network.
  for (const l of [...limits].sort((a, b) => a.kind.localeCompare(b.kind))) {
    if (!valid(l)) throw new Error(`Invalid limit for ${l.id}`);
    head.push(`# limit ${l.kind} ${l.id} ${l.dev || '-'} down=${l.down} up=${l.up}`);
    if (l.kind === 'network') {
      if (l.down) rules.push(`oifname "${l.dev}" ${over(l.down)}`);
      if (l.up) rules.push(`iifname "${l.dev}" ${over(l.up)}`);
      continue;
    }
    const mac = l.id.toLowerCase(), set = `untangled_${mac.replace(/:/g, '')}`;
    if (l.up) rules.push(`ether saddr ${mac} ${over(l.up)}`);
    if (!l.down) continue;
    // IPv4 and IPv6 share one limit: both rules jump to the same chain.
    for (const [v, type, ip] of [['4', 'ipv4_addr', 'ip'], ['6', 'ipv6_addr', 'ip6']]) {
      sets.push(`set ${set}_${v} { type ${type}; flags dynamic,timeout; size 64; timeout 10m; }`);
      learn.push(`ether saddr ${mac} update @${set}_${v} { ${ip} saddr }`);
      rules.push(`${ip} daddr @${set}_${v} jump ${set}_down`);
    }
    sets.push(`chain ${set}_down { ${over(l.down)}; }`);
  }
  if (!rules.length) return head.join('\n') + '\n';
  const lan4 = '{ 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 }', lan6 = 'fc00::/7';
  return [
    ...head, ...sets,
    'chain untangled_limits {',
    ...[
      'type filter hook forward priority 1; policy accept;',
      ...learn,
      `ip saddr ${lan4} ip daddr ${lan4} accept`,
      `ip6 saddr ${lan6} ip6 daddr ${lan6} accept`,
      ...rules
    ].map((r) => '\t' + r),
    '}', ''
  ].join('\n');
}

async function readFile(): Promise<string> {
  try { return (await call<any>('file', 'read', { path: PATH }))?.data ?? ''; }
  catch (e) {
    if (e instanceof UbusError && (e.code === NOT_FOUND || e.code === NO_DATA)) return '';
    throw e;
  }
}
const writeFile = (data: string) => call('file', 'write', { path: PATH, data, mode: 0o644 });

export async function loadLimits(): Promise<{ limits: Limit[]; networks: Network[]; offload: boolean }> {
  const [file, dump, fw] = await Promise.all([
    readFile(),
    call<any>('network.interface', 'dump'),
    uciGet('firewall').catch(() => null) as Promise<any>
  ]);
  const list: any[] = dump?.interface ?? [];
  const internet = (i: any) => /^w?wan/.test(i.interface) ||
    (i.route ?? []).some((r: any) => (r.target === '0.0.0.0' || r.target === '::') && r.mask === 0);
  // An alias (`lan6` on `@lan`) shares its device with the network it belongs to.
  const wanDevs = list.filter(internet).map((i) => i.l3_device || i.device);
  const networks: Network[] = [];
  for (const i of list) {
    const dev = String(i.l3_device || i.device || '');
    if (dev === 'lo' || wanDevs.includes(dev) || internet(i) || !DEV.test(dev) || !NAME.test(i.interface)) continue;
    if (!networks.some((n) => n.dev === dev)) networks.push({ name: i.interface, dev });
  }
  const on = (v: unknown) => v === '1' || v === 'true' || v === 'yes' || v === 'on';
  const offload = Object.values<any>(fw?.values ?? {})
    .some((s) => s?.['.type'] === 'defaults' && (on(s.flow_offloading) || on(s.flow_offloading_hw)));
  return { limits: parseLimits(file), networks, offload };
}

/** Replace the limit for the same device or network, or remove it when both
 *  directions are 0. Returns the limits that are now active. */
export async function saveLimit(limit: Limit): Promise<Limit[]> {
  const old = await readFile();
  const limits = parseLimits(old).filter((l) => l.kind !== limit.kind || l.id !== limit.id);
  if (limit.down || limit.up) limits.push(limit);
  await writeFile(renderLimits(limits));
  // fw4 loads its rules in one go, so an error in this file would leave the
  // router without a firewall after a reboot. Check it, and undo if needed.
  const check = await call<any>('file', 'exec', { command: '/sbin/fw4', params: ['check'] }).catch(() => null);
  if (check?.code !== 0) {
    await writeFile(old || renderLimits([]));
    throw new Error('The router did not accept this limit, so nothing was changed.');
  }
  await call('file', 'exec', { command: '/etc/init.d/firewall', params: ['reload'] });
  return limits;
}

export async function turnOffOffload(): Promise<void> {
  const fw = (await uciGet('firewall') as any)?.values ?? {};
  for (const [id, s] of Object.entries<any>(fw)) {
    if (s?.['.type'] === 'defaults') await uciSet('firewall', id, { flow_offloading: '0', flow_offloading_hw: '0' });
  }
  await firewallApply();
}
