// DHCP over IPv4, per network: the `config dhcp` sections of /etc/config/dhcp
// (served by dnsmasq), and the addresses that are handed out or fixed.
import { call, uciGet, uciSet, uciAdd, uciDelete, uciApplyRollback, uciRollback } from './ubus';
import { interfaceAddress } from './lan';
import { isIpv4, isNetmask, isIntIn, isLeaseTime } from './validate';
import { loadReservations } from './devices';

export interface DhcpOption { code: string; value: string; }
export interface DhcpNet {
  name: string;            // network interface: lan, guest, ...
  id: string;              // uci section; '' = the network has none yet
  ipaddr: string; mask: string;   // the router's own address there
  enabled: boolean;
  start: string; limit: string; leasetime: string;
  gateway: string;         // '' = the router itself
  dns: string;             // '' = the router itself, else servers separated by a space
  domain: string; ntp: string;
  custom: DhcpOption[];    // the other DHCP options
  knownOnly: boolean;      // only devices with a fixed address get one
  force: boolean;          // also serve when another DHCP server answers
  netmask: string;         // '' = the mask of the network
  // How the section has it now, to change only what is needed.
  ignore: boolean; knownKey: string;
}

const isOn = (v: unknown, fallback: boolean) => (v == null ? fallback : ['1', 'true', 'on', 'yes', 'enabled'].includes(String(v)));
function options(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  return typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : [];
}
/** "1.1.1.1, 9.9.9.9" or "1.1.1.1 9.9.9.9" as a list, without doubles. */
export const ipList = (s: string): string[] => [...new Set(s.split(/[\s,]+/).filter(Boolean))];

// The options with a field of their own. dnsmasq takes the number or the name.
const FIELDS = { gateway: ['3', 'router'], dns: ['6', 'dns-server'], domain: ['15', 'domain-name'], ntp: ['42', 'ntp-server'] } as const;
type Field = keyof typeof FIELDS;
const FIELD_LABEL: Record<Field, string> = { gateway: 'Gateway', dns: 'DNS servers', domain: 'Search domain', ntp: 'Time servers' };
const fieldOf = (code: string) => (Object.keys(FIELDS) as Field[]).find((f) => code === FIELDS[f][0] || code === 'option:' + FIELDS[f][1]);

function splitOptions(list: string[]): Pick<DhcpNet, Field | 'custom'> {
  const out = { gateway: '', dns: '', domain: '', ntp: '', custom: [] as DhcpOption[] };
  for (const entry of list) {
    const at = entry.indexOf(',');
    const code = (at < 0 ? entry : entry.slice(0, at)).trim(), value = at < 0 ? '' : entry.slice(at + 1).trim();
    const f = fieldOf(code);
    // "3" without a value (send no gateway) or a second gateway has no field.
    if (f && value && (!out[f] || f === 'dns' || f === 'ntp')) {
      out[f] = f === 'dns' || f === 'ntp' ? ipList(out[f] + ' ' + value).join(' ') : value;
    } else out.custom.push({ code, value });
  }
  return out;
}
function joinOptions(c: DhcpNet): string[] {
  return [
    ...(Object.keys(FIELDS) as Field[]).filter((f) => c[f].trim()).map((f) => `${FIELDS[f][0]},${f === 'domain' ? c[f].trim() : ipList(c[f]).join(',')}`),
    ...c.custom.map((o) => (o.value.trim() ? `${o.code.trim()},${o.value.trim()}` : o.code.trim()))
  ];
}

export async function loadDhcp(): Promise<DhcpNet[]> {
  const [n, d, f] = (await Promise.all([uciGet('network'), uciGet('dhcp'), uciGet('firewall').catch(() => null)]))
    .map((r: any) => (r?.values ?? {}) as Record<string, any>);
  // Never offer DHCP on the internet side: the zones that masquerade.
  const outside = new Set(['loopback', 'wan', 'wan6']);
  for (const z of Object.values(f)) if (z['.type'] === 'zone' && isOn(z.masq, false)) options(z.network).forEach((x) => outside.add(x));

  const nets: DhcpNet[] = [];
  for (const [name, s] of Object.entries(n)) {
    // dnsmasq only serves networks where the router has a static address.
    if (s['.type'] !== 'interface' || s.proto !== 'static' || outside.has(name)) continue;
    const { ipaddr, netmask: mask } = interfaceAddress(s);
    if (!isIpv4(ipaddr)) continue;
    const [id, v] = Object.entries(d).find(([, x]) => x['.type'] === 'dhcp' && x.interface === name) ?? ['', null];
    const knownKey = v?.dynamicdhcpv4 != null ? 'dynamicdhcpv4' : 'dynamicdhcp';
    const ignore = isOn(v?.ignore, false);
    nets.push({
      name, id, ipaddr, mask, ignore, knownKey,
      enabled: !!v && !ignore && v.dhcpv4 !== 'disabled',
      start: String(v?.start ?? '100'), limit: String(v?.limit ?? '150'), leasetime: String(v?.leasetime ?? '12h'),
      ...splitOptions(options(v?.dhcp_option)),
      knownOnly: !isOn(v?.[knownKey], true),
      force: isOn(v?.force, false),
      netmask: String(v?.netmask ?? '')
    });
  }
  return nets.sort((a, b) => Number(b.name === 'lan') - Number(a.name === 'lan'));
}

const toInt = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + +o, 0);
const toIp = (n: number) => [24, 16, 8, 0].map((b) => Math.floor(n / 2 ** b) % 256).join('.');
function subnet(ip: string, mask: string) {
  const size = 2 ** 32 - toInt(mask), base = Math.floor(toInt(ip) / size) * size;
  return { base, last: base + size - 1 };
}
export function inNetwork(ip: string, c: DhcpNet): boolean {
  const s = subnet(c.ipaddr, c.mask);
  return isIpv4(ip) && toInt(ip) >= s.base && toInt(ip) <= s.last;
}
/** The addresses that can be handed out, or null when they do not fit. */
export function dhcpRange(c: DhcpNet): { first: string; last: string } | null {
  const mask = c.netmask.trim() || c.mask;
  if (!isNetmask(mask) || !isIntIn(c.start, 1, 2 ** 31) || !isIntIn(c.limit, 1, 2 ** 31)) return null;
  const s = subnet(c.ipaddr, mask), first = s.base + +c.start, last = first + +c.limit - 1;
  return last < s.last ? { first: toIp(first), last: toIp(last) } : null;
}

/** Why this cannot be saved, or '' when it is fine. */
export function dhcpProblem(c: DhcpNet, before: DhcpNet): string {
  if (!c.enabled) return '';
  if (c.netmask.trim() && !isNetmask(c.netmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0)';
  if (!isIntIn(c.start, 1, 2 ** 31)) return 'The first DHCP address must be a number (e.g. 100)';
  if (!isIntIn(c.limit, 1, 2 ** 31)) return 'The number of DHCP addresses must be a number (e.g. 150)';
  if (!dhcpRange(c)) return 'That many addresses do not fit in this network. Lower the first address or the number.';
  if (!isLeaseTime(c.leasetime)) return 'Lease time looks like 12h, 30m or 7d';
  const gw = c.gateway.trim();
  if (gw && gw !== before.gateway && !inNetwork(gw, c)) return `The gateway must be an address in this network, like ${c.ipaddr}`;
  for (const f of ['dns', 'ntp'] as const) {
    const bad = c[f] !== before[f] && ipList(c[f]).find((x) => !isIpv4(x));
    if (bad) return `"${bad}" is not a valid IPv4 address for ${FIELD_LABEL[f]}`;
  }
  if (c.domain.trim() !== before.domain && !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.|$))*$/i.test(c.domain.trim())) return 'A search domain looks like home.lan';
  for (const o of c.custom) {
    // Options that were there already (names, tags) are kept as they are.
    if (before.custom.some((b) => b.code === o.code && b.value === o.value)) continue;
    const f = fieldOf(o.code.trim());
    if (f) return `Use the field ${FIELD_LABEL[f]} for DHCP option ${o.code.trim()}`;
    if (!isIntIn(o.code, 1, 254) && !/^(tag|option):[\w-]+$/.test(o.code.trim())) return 'A DHCP option is a number from 1 to 254';
    if (!o.value.trim()) return `Enter a value for DHCP option ${o.code.trim()}`;
  }
  return '';
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Process ids of dnsmasq, 0 for one that is down; null when the router does not tell. */
async function dnsmasqPids(): Promise<string | null> {
  const r = await call<any>('service', 'list', { name: 'dnsmasq' }).catch(() => null);
  const all = Object.values<any>(r?.dnsmasq?.instances ?? {});
  return all.length ? all.map((i) => (i.running ? i.pid : 0)).join() : null;
}
/** One wrong DHCP option and dnsmasq does not start: no DHCP and no DNS at all.
 *  procd keeps trying, so it then shows up for a moment every few seconds, and a
 *  slow router can restart it twice in a row. So only a process that stays counts
 *  as running, and only one that stays away as refused. */
async function dnsmasqRuns(before: string | null): Promise<boolean> {
  if (before === null) return true;   // cannot tell
  const start = Date.now();
  let last = before, since = start, restarted = 0;
  for (;;) {
    await wait(500);
    const now = await dnsmasqPids(), t = Date.now();
    if (now === null) { if (t - start > 20000) return true; continue; }
    if (now !== last) { last = now; since = t; restarted ||= t; }
    const up = !now.split(',').includes('0');
    if (!restarted) { if (t - start > 10000) return up; }   // nothing to restart for
    else if (up && t - since >= 4000) return true;
    else if ((!up && t - restarted >= 8000) || t - start > 30000) return false;
  }
}

/** Applies with a rollback timer: follow up with startRollbackConfirm(). Answers
 *  false when the DHCP server did not start with it; the change is undone then. */
export async function saveDhcp(c: DhcpNet, before: DhcpNet): Promise<boolean> {
  // With DHCP off the fields are hidden and not checked: leave them alone.
  if (!c.enabled) c = { ...before, enabled: false };
  const v: Record<string, unknown> = {}, gone: string[] = [];
  const isNew = !before.id;
  // dhcpv4 is IPv4 only; `ignore` would switch off the IPv6 service here as well.
  if (c.enabled !== before.enabled) {
    v.dhcpv4 = c.enabled ? 'server' : 'disabled';
    if (c.enabled && before.ignore) gone.push('ignore');
  }
  for (const k of ['start', 'limit', 'leasetime'] as const) if (isNew || c[k] !== before[k]) v[k] = c[k].trim();
  if (c.knownOnly !== before.knownOnly) v[c.knownKey] = c.knownOnly ? '0' : '1';
  if (c.force !== before.force) v.force = c.force ? '1' : '0';
  if (c.netmask.trim() !== before.netmask) { if (c.netmask.trim()) v.netmask = c.netmask.trim(); else gone.push('netmask'); }
  const opts = joinOptions(c);
  if (JSON.stringify(opts) !== JSON.stringify(joinOptions(before))) {
    // Writing an empty list leaves a bogus empty element: remove the option.
    if (opts.length) v.dhcp_option = opts; else gone.push('dhcp_option');
  }
  if (isNew) await uciAdd('dhcp', 'dhcp', c.name, { interface: c.name, ...v });
  else {
    if (Object.keys(v).length) await uciSet('dhcp', before.id, v);
    for (const k of gone) await uciDelete('dhcp', before.id, k);
  }
  const pids = await dnsmasqPids();
  await uciApplyRollback();
  if (await dnsmasqRuns(pids)) return true;
  await uciRollback();
  return false;
}

export interface AddressRow {
  mac: string; name: string;
  ip: string;               // the fixed address, else the one handed out
  leaseIp: string;          // '' = no lease now
  expires: number | null;   // seconds left; null = never or no lease
  fixed: boolean;
  hostId: string | null; dns: string;   // its `host` entry, which can also be there for a name only
}

export async function loadAddresses(): Promise<AddressRow[]> {
  const [leases, hosts] = await Promise.all([call<any>('luci-rpc', 'getDHCPLeases'), loadReservations()]);
  const rows = new Map<string, AddressRow>();
  for (const h of hosts) {
    if (h.ip === 'ignore') continue;   // a refused device
    rows.set(h.mac, { mac: h.mac, name: h.name, ip: h.ip, leaseIp: '', expires: null, fixed: !!h.ip, hostId: h.id, dns: h.dns });
  }
  for (const l of leases?.dhcp_leases ?? []) {
    const mac = String(l.macaddr ?? '').toUpperCase(), leaseIp = String(l.ipaddr ?? '');
    if (!mac || !leaseIp) continue;
    const r = rows.get(mac) ?? { mac, name: '', ip: '', fixed: false, hostId: null, dns: '' };
    rows.set(mac, { ...r, leaseIp, ip: r.ip || leaseIp, name: r.name || String(l.hostname ?? ''), expires: typeof l.expires === 'number' && l.expires >= 0 ? l.expires : null });
  }
  return [...rows.values()].filter((r) => isIpv4(r.ip)).sort((a, b) => toInt(a.ip) - toInt(b.ip));
}
