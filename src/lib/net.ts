// Network data layer: fetch from ubus/luci-rpc and normalize into UI shapes.
// Field shapes follow OpenWRT 23.05 / 24.10; adjust if your build differs.
import { call, listObjects } from './ubus';
import { getTracked } from './tracker';
import { wanPortOf } from './wanPort';

export type DeviceKind =
  | 'd-phone' | 'd-laptop' | 'd-desktop' | 'd-tv' | 'd-game'
  | 'd-speaker' | 'd-tablet' | 'd-printer' | 'd-router' | 'd-cloud' | 'd-generic';
export type Band = '5' | '24' | '6' | 'wired' | '?';

export interface BoardInfo { model: string; hostname: string; firmware: string; }
// cpuUsedPct is null until two /proc/stat samples exist (or if it can't be read).
export interface SysInfo { uptimeSec: number; cpuUsedPct: number | null; memUsedPct: number; }
export interface WanStatus {
  up: boolean; proto: string; device: string;
  ipv4: string | null; gateway: string | null; dns: string[]; uptimeSec: number;
}
export interface Client {
  id: string; name: string; mac: string; ip: string;
  kind: DeviceKind; band: Band; signal: number;
  online: boolean | null;   // null: the router cannot tell (no tl-router-ui-devices service)
  ssid: string;             // Wi-Fi network it is on, or was last on; '' for a cable or unknown
  port: string;             // LAN port or Wi-Fi interface, when known
  first: number | null;     // epoch seconds, when the router first saw it; null = unknown
}

const num = (x: unknown): number => (typeof x === 'number' ? x : 0);

export async function getBoard(): Promise<BoardInfo> {
  const b = await call<any>('system', 'board');
  const rel = b?.release ?? {};
  const firmware =
    rel.description ||
    [rel.distribution, rel.version].filter(Boolean).join(' ') ||
    b?.kernel || 'OpenWRT';
  return { model: b?.model || b?.board_name || 'Router', hostname: b?.hostname || 'openwrt', firmware };
}

export async function getSysInfo(): Promise<SysInfo> {
  const [s, cpuUsedPct] = await Promise.all([call<any>('system', 'info'), getCpuUsedPct()]);
  const mem = s?.memory ?? {};
  const total = num(mem.total);
  const avail = num(mem.available ?? mem.free);
  const memUsedPct = total ? Math.round(((total - avail) / total) * 100) : 0;
  return { uptimeSec: num(s?.uptime), cpuUsedPct, memUsedPct };
}

// ---- CPU usage from /proc/stat ---------------------------------------------
// The first line of /proc/stat holds the time all CPUs together have spent in
// each state since boot: "cpu  user nice system idle iowait irq softirq steal …".
// Usage is the share of non-idle time between two reads, so the first call
// only stores a sample and returns null.
type CpuSample = { busy: number; total: number };
let prevCpu: CpuSample | null = null;

async function readCpuSample(): Promise<CpuSample | null> {
  try {
    const r = await call<{ data?: string }>('file', 'read', { path: '/proc/stat' });
    const cpuLine = (r?.data ?? '').split('\n').find((line) => line.startsWith('cpu '));
    if (!cpuLine) return null;
    const times = cpuLine.trim().split(/\s+/).slice(1, 9).map(Number);
    const total = times.reduce((sum, t) => sum + t, 0);
    const idle = times[3] + (times[4] ?? 0); // idle + iowait
    return { busy: total - idle, total };
  } catch {
    return null;
  }
}

async function getCpuUsedPct(): Promise<number | null> {
  const cur = await readCpuSample();
  const prev = prevCpu;
  prevCpu = cur;
  if (!cur || !prev || cur.total <= prev.total) return null;
  const pct = ((cur.busy - prev.busy) / (cur.total - prev.total)) * 100;
  return Math.round(Math.min(100, Math.max(0, pct)));
}

/** RFC1918 or CGNAT (100.64/10) address → the router sits behind another NAT. */
export function isPrivateIp(ip: string | null | undefined): boolean {
  if (!ip) return false;
  const m = ip.match(/^(\d+)\.(\d+)\./);
  if (!m) return false;
  const a = +m[1], b = +m[2];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

let publicIpCache: { ip: string | null; at: number } | null = null;
/**
 * The address the internet sees. The router cannot know this behind carrier
 * NAT, so the *browser* asks a public echo service (nothing goes through the
 * router's own software). Cached for 10 minutes; null when offline/blocked.
 */
export async function getPublicIp(): Promise<string | null> {
  if (publicIpCache && Date.now() - publicIpCache.at < 600_000) return publicIpCache.ip;
  let ip: string | null = null;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch('https://api.ipify.org?format=json', { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(t);
    const j = await r.json();
    if (typeof j?.ip === 'string' && /^[0-9a-f.:]+$/i.test(j.ip)) ip = j.ip;
  } catch { /* offline, blocked, or no CORS — leave null */ }
  publicIpCache = { ip, at: Date.now() };
  return ip;
}

/** The entry of `network.interface dump` that is the internet connection. */
export function pickWan(list: any[]): any {
  // Prefer the literal `wan` only while it is up: on a travel router the live
  // uplink is often a Wi-Fi client iface (trm_wwan/wwan) or USB tether while
  // the wired wan sits dark — the uplink is whoever holds the default route.
  const byName = list.find((i) => i.interface === 'wan');
  return (
    (byName?.up ? byName : null) ||
    list.find((i) => i.up && Array.isArray(i.route) && i.route.some((r: any) => r.target === '0.0.0.0' || r.target === '::')) ||
    // A down `wan` still beats "any up iface": otherwise an unplugged wan
    // falls through to `lan` and reads as online (and QoS would shape br-lan).
    byName ||
    list.find((i) => i.interface !== 'loopback' && i.up)
  );
}

export async function getWan(): Promise<WanStatus> {
  const dump = await call<any>('network.interface', 'dump');
  const w = pickWan(dump?.interface ?? []);
  if (!w) return { up: false, proto: '?', device: '', ipv4: null, gateway: null, dns: [], uptimeSec: 0 };
  return {
    up: !!w.up,
    proto: w.proto || '?',
    device: w.l3_device || w.device || '',
    ipv4: w['ipv4-address']?.[0]?.address ?? null,
    gateway: (w.route ?? []).find((r: any) => r.target === '0.0.0.0')?.nexthop ?? null,
    dns: w['dns-server'] ?? [],
    uptimeSec: num(w.uptime)
  };
}

const NAME_RULES: [RegExp, DeviceKind][] = [
  [/iphone|galaxy|pixel|phone|oneplus|xiaomi|redmi/i, 'd-phone'],
  [/ipad|tablet|\btab\b/i, 'd-tablet'],
  [/macbook|laptop|thinkpad|notebook/i, 'd-laptop'],
  [/imac|desktop|workstation|\bpc\b/i, 'd-desktop'],
  [/\btv\b|roku|firetv|chromecast|appletv|bravia|shield/i, 'd-tv'],
  [/playstation|\bps[45]\b|xbox|nintendo|switch/i, 'd-game'],
  [/echo|alexa|homepod|sonos|speaker/i, 'd-speaker'],
  [/printer|epson|canon|brother/i, 'd-printer']
];
export function guessKind(name: string): DeviceKind {
  for (const [re, k] of NAME_RULES) if (re.test(name)) return k;
  return 'd-generic';
}

// Resolve a radio's band from the `network.wireless status` object. OpenWRT
// reports it as `config.band` = "2g"/"5g"/"6g" on 21.02+, older builds use
// `config.hwmode` (11a/11g/…), and as a last resort we infer from the channel.
function radioBand(radio: any): Band {
  const cfg = radio?.config ?? {};
  const b = String(cfg.band ?? '').toLowerCase();
  if (b.includes('6')) return '6';
  if (b.includes('5')) return '5';
  if (b.includes('2')) return '24';
  const hw = String(cfg.hwmode ?? '').toLowerCase();
  if (hw.includes('a')) return '5'; // 11a/11ac/11ax-5
  if (hw.includes('g') || hw.includes('b')) return '24';
  const ch = num(cfg.channel);
  if (ch >= 36) return '5';
  if (ch > 0) return '24';
  return '?';
}
function dbmToBars(dbm: number): number {
  if (dbm >= -55) return 4;
  if (dbm >= -66) return 3;
  if (dbm >= -77) return 2;
  return dbm ? 1 : 0;
}

/** Why the last wireless lookup could not classify devices ('' when it worked). Shown as a hint in the UI. */
export let wifiDiag = '';
/** True when the last lookup found no Wi-Fi radios at all (wired-only router) — not a fault. */
export let wifiAbsent = false;

/**
 * Per-radio runtime state: `network.wireless status`, or the same object from
 * `luci-rpc getWirelessDevices`. OpenWRT 25.12 moved the first into a ucode
 * object that rejects any argument it does not declare, and uhttpd adds
 * `ubus_rpc_session` to every call, so over HTTP it answers INVALID_ARGUMENT
 * there. luci-rpc reads it router-side and returns the same shape.
 */
export async function wirelessStatus(): Promise<Record<string, any>> {
  try {
    return (await call<any>('network.wireless', 'status')) ?? {};
  } catch (e) {
    try {
      return (await call<any>('luci-rpc', 'getWirelessDevices')) ?? {};
    } catch {
      throw e;
    }
  }
}

function bandFromFreq(mhz: number): Band {
  if (mhz >= 5925) return '6';
  if (mhz >= 4900) return '5';
  if (mhz >= 2400) return '24';
  return '?';
}

interface Assoc { band: Band; signal: number; ssid: string; ifname: string; }

// Returns a map of client MAC -> {band, signal, ssid}, plus whether the wireless
// subsystem actually answered. `ok=false` means we could not read any radio,
// so callers must NOT assume unlisted devices are wired.
//
// Sources, in order, per AP interface:
//   1. hostapd.<ifname> get_clients — present on every OpenWRT Wi-Fi router
//      (wpad), needs no rpcd module; carries freq (→ band) and signal.
//   2. iwinfo assoclist — needs rpcd-mod-iwinfo (tl-router-ui-full only).
// Interface names come from `network.wireless status`; if that fails we fall
// back to listing the hostapd.* ubus objects directly.
async function getWirelessAssoc(): Promise<{
  map: Record<string, Assoc>;
  ok: boolean;
}> {
  const map: Record<string, Assoc> = {};
  const ifaces: { ifname: string; band: Band; ssid: string }[] = [];
  const problems: string[] = [];

  try {
    const status = await wirelessStatus();
    wifiAbsent = !Object.keys(status ?? {}).length;
    let aps = 0;
    for (const radio of Object.values<any>(status ?? {})) {
      const band = radioBand(radio);
      for (const iface of radio?.interfaces ?? []) {
        // Only access points have associated clients; a client (sta) link to
        // another router has no hostapd object and nothing to list.
        if ((iface?.config?.mode ?? 'ap') !== 'ap') continue;
        aps++;
        // ifname sits directly on the interface or under its config, by build.
        const ifname = iface?.ifname || iface?.config?.ifname || iface?.iface;
        if (ifname) ifaces.push({ ifname: String(ifname), band, ssid: String(iface?.config?.ssid ?? '') });
      }
    }
    // Radios present but no access point configured (e.g. a wireless bridge):
    // no device can be a Wi-Fi client of this router, and that is not a fault.
    if (!wifiAbsent && aps === 0) { wifiDiag = ''; return { map, ok: true }; }
    if (!ifaces.length) problems.push('network.wireless reported no radio interfaces');
  } catch (e) {
    problems.push(`network.wireless status: ${(e as Error).message}`);
  }
  if (!ifaces.length) {
    try {
      for (const name of Object.keys(await listObjects('hostapd.*'))) {
        ifaces.push({ ifname: name.slice('hostapd.'.length), band: '?', ssid: '' });
      }
    } catch (e) {
      problems.push(`ubus list hostapd.*: ${(e as Error).message}`);
    }
  }

  let answered = 0;
  await Promise.all(ifaces.map(async ({ ifname, band, ssid }) => {
    try {
      const r = await call<any>('hostapd.' + ifname, 'get_clients');
      if (!r || typeof r.clients !== 'object') throw new Error('no clients field');
      const b: Band = band !== '?' ? band : bandFromFreq(num(r?.freq));
      for (const [mac, c] of Object.entries<any>(r?.clients ?? {})) {
        if (c?.assoc === false) continue;
        map[mac.toUpperCase()] = { band: b, signal: c?.signal != null ? dbmToBars(num(c.signal)) : 3, ssid, ifname };
      }
      answered++;
      return;
    } catch (e) {
      problems.push(`hostapd.${ifname}: ${(e as Error).message}`);
    }
    try {
      const al = await call<any>('iwinfo', 'assoclist', { device: ifname });
      for (const r of al?.results ?? []) {
        if (r?.mac) map[String(r.mac).toUpperCase()] = { band, signal: dbmToBars(num(r.signal)), ssid, ifname };
      }
      answered++;
    } catch (e) {
      problems.push(`iwinfo assoclist ${ifname}: ${(e as Error).message}`);
    }
  }));

  const ok = answered > 0;
  wifiDiag = ok ? '' : (problems[0] ?? 'no wireless interfaces found');
  return { map, ok };
}

const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

/** Every device with an address, online or not (see Client.online). */
export async function getClients(): Promise<Client[]> {
  return (await getAllClients()).filter((c) => c.ip);
}

/** As getClients, plus remembered devices whose address is not known. */
export async function getAllClients(): Promise<Client[]> {
  const [hints, leases, wifi, tracked] = await Promise.all([
    call<any>('luci-rpc', 'getHostHints').catch(() => ({})),
    call<any>('luci-rpc', 'getDHCPLeases').catch(() => ({ dhcp_leases: [] })),
    getWirelessAssoc().catch(
      () => ({ map: {} as Record<string, Assoc>, ok: false })
    ),
    getTracked()
  ]);
  const assoc = wifi.map;
  const wifiOk = wifi.ok;

  const byMac = new Map<string, Client>();
  const put = (mac: string, patch: Partial<Client>) => {
    if (!MAC_RE.test(mac)) return;
    const m = mac.toUpperCase();
    const cur =
      byMac.get(m) ??
      ({ id: m.replace(/:/g, ''), name: '', mac: m, ip: '', kind: 'd-generic', band: '?', signal: 0, online: null, ssid: '', port: '', first: null } as Client);
    byMac.set(m, {
      ...cur,
      ...patch,
      name: patch.name || cur.name,
      ip: patch.ip || cur.ip
    });
  };

  // Weakest source first: later ones win.
  for (const [mac, t] of tracked ?? []) put(mac, { name: t.name, ip: t.ip });
  for (const [mac, h] of Object.entries<any>(hints ?? {})) {
    put(mac, { name: h?.name || h?.host || '', ip: h?.ipv4 || h?.ipaddrs?.[0] || '' });
  }
  for (const l of leases?.dhcp_leases ?? []) {
    if (l?.macaddr) put(l.macaddr, { name: l.hostname && l.hostname !== '*' ? l.hostname : '', ip: l.ipaddr || '' });
  }

  // The service sees which address a device answers on. A lease still shows the
  // old one for hours after an address is set on the device itself.
  for (const [mac, t] of tracked ?? []) if (t.online) put(mac, { ip: t.ip });

  const out: Client[] = [];
  for (const c of byMac.values()) {
    const a = assoc[c.mac];
    const name = c.name || c.ip || c.mac;
    // A device is wireless if it's in an assoclist. Otherwise it's wired —
    // but only claim "wired" when the wireless subsystem actually answered;
    // if it didn't, we genuinely don't know, so report Unknown.
    // With the service we do know: it sees who is on a cable right now, and
    // remembers how an absent device was last connected.
    const t = tracked?.get(c.mac);
    const band: Band = a ? a.band : tracked ? (t?.band ?? '?') : wifiOk ? 'wired' : '?';
    const online = a ? true : tracked ? !!t?.online && (t.band === 'wired' || !wifiOk) : null;
    const signal = a ? a.signal : band === 'wired' && online !== false ? 4 : 0;
    out.push({
      ...c, name, kind: guessKind(name), band, signal, online,
      ssid: a ? a.ssid : (t?.net ?? ''), port: a ? a.ifname : (t?.port ?? ''),
      first: t?.first ?? null
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function formatUptime(sec: number): string {
  if (!sec) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m`;
}

export const bandName: Record<Band, string> = { '5': '5 GHz', '24': '2.4 GHz', '6': '6 GHz', wired: 'Wired', '?': 'Unknown' };
export const bandStroke: Record<Band, string> = { '5': 'var(--band-5)', '24': 'var(--band-24)', '6': 'var(--band-6)', wired: 'var(--band-wired)', '?': 'var(--band-unk)' };
export const bandClass: Record<Band, string> = { '5': 'b5', '24': 'b24', '6': 'b6', wired: 'bwired', '?': 'bunk' };

// ---- Traffic (per-device byte counters from network.device status) ---------
export interface DevStat {
  name: string; up: boolean;
  rxBytes: number; txBytes: number;
}
export async function getDevices(): Promise<DevStat[]> {
  const st = await call<any>('network.device', 'status');
  const out: DevStat[] = [];
  for (const [name, d] of Object.entries<any>(st ?? {})) {
    const s = d?.statistics ?? {};
    out.push({ name, up: !!d?.up, rxBytes: num(s.rx_bytes), txBytes: num(s.tx_bytes) });
  }
  return out;
}

// ---- Interface status (Network Map) ----------------------------------------
export type IfaceState = 'connected' | 'nolink' | 'disabled';
export interface IfaceStatus {
  name: string;
  kind: 'Internet' | 'LAN port' | 'Wi-Fi' | 'Bridge' | 'VPN' | 'Other';
  detail: string;        // SSID, bridge members, or the networks it carries
  band: Band | null;     // Wi-Fi only
  state: IfaceState;
  speed: string;         // link speed of a port, '' when not applicable
  rxBytes: number; txBytes: number;
}

// netifd reports "2500F" / "100H" (Mbit/s + duplex), and "-1F" without a link.
export function linkSpeed(raw: unknown): string {
  const m = /^(\d+)([FH])$/.exec(String(raw ?? ''));
  if (!m || !+m[1]) return '';
  const mbit = +m[1];
  return `${mbit >= 1000 ? `${mbit / 1000} Gbps` : `${mbit} Mbps`}${m[2] === 'H' ? ' half duplex' : ''}`;
}

const IFACE_ORDER: IfaceStatus['kind'][] = ['Internet', 'LAN port', 'Wi-Fi', 'VPN', 'Bridge', 'Other'];

/** Every network interface of the router and whether it is working. */
export async function getInterfaces(): Promise<IfaceStatus[]> {
  const [devs, dump, radios] = await Promise.all([
    call<any>('network.device', 'status'),
    call<any>('network.interface', 'dump').catch(() => ({})),
    wirelessStatus().catch(() => ({}) as Record<string, any>)
  ]);
  const wan = pickWan(dump?.interface ?? []);
  const wanDevs = new Set([wan?.l3_device, wan?.device, wanPortOf(dump?.interface ?? [], devs ?? {})].filter(Boolean));
  const logical = new Map<string, string[]>();
  for (const i of dump?.interface ?? []) {
    const dev = i?.l3_device || i?.device;
    if (dev) logical.set(dev, [...(logical.get(dev) ?? []), i.interface]);
  }
  const bridged = new Map<string, string>();   // port -> the bridge it is in
  for (const [br, d] of Object.entries<any>(devs ?? {})) for (const m of d?.['bridge-members'] ?? []) bridged.set(m, br);

  const out: IfaceStatus[] = [];
  const wifi = new Set<string>();
  const add = (name: string, d: any, kind: IfaceStatus['kind'], detail: string, band: Band | null, state: IfaceState) => {
    const s = d?.statistics ?? {};
    out.push({
      name, kind, detail, band, state,
      speed: state === 'connected' && kind !== 'Wi-Fi' && kind !== 'Bridge' ? linkSpeed(d?.speed) : '',
      rxBytes: num(s.rx_bytes), txBytes: num(s.tx_bytes)
    });
  };

  for (const [radioName, radio] of Object.entries<any>(radios ?? {})) {
    for (const i of radio?.interfaces ?? []) {
      const ifname = i?.ifname || i?.config?.ifname || '';
      const d = ifname ? devs?.[ifname] : null;
      if (ifname) wifi.add(ifname);
      const off = !!radio?.disabled || !ifname;
      const linked = d ? !!d.up && d.carrier !== false : radio?.up !== false;
      add(ifname || i?.section || radioName, d, 'Wi-Fi', String(i?.config?.ssid ?? ''), radioBand(radio),
        off ? 'disabled' : linked ? 'connected' : 'nolink');
    }
  }
  for (const [name, d] of Object.entries<any>(devs ?? {})) {
    if (name === 'lo' || wifi.has(name)) continue;
    const members: string[] = d?.['bridge-members'] ?? [];
    const nets = (logical.get(name) ?? logical.get(bridged.get(name) ?? '') ?? []).join(', ');
    const kind: IfaceStatus['kind'] =
      wanDevs.has(name) ? 'Internet'
      : d?.type === 'bridge' || members.length ? 'Bridge'
      : /^(wg|tun|tap|tailscale|zt|ppp)/.test(name) || d?.devtype === 'wireguard' ? 'VPN'
      : d?.devtype === 'dsa' || bridged.has(name) ? 'LAN port'
      : 'Other';
    add(name, d, kind, members.length ? members.join(', ') : nets, null,
      !d?.up ? 'disabled' : d?.carrier === false ? 'nolink' : 'connected');
  }
  return out.sort((a, b) =>
    IFACE_ORDER.indexOf(a.kind) - IFACE_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export function formatBytes(b: number): string {
  if (b >= 1e12) return (b / 1e12).toFixed(2) + ' TB';
  if (b >= 1e9) return (b / 1e9).toFixed(2) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + ' KB';
  return b + ' B';
}

// ---- System log (logd ubus) ------------------------------------------------
export interface LogEntry { id: number; time: number; priority: number; source: number; msg: string; }

export const LOG_LEVELS = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];

export async function getLog(lines = 200): Promise<LogEntry[]> {
  const r = await call<any>('log', 'read', { lines, stream: false });
  const arr = Array.isArray(r?.log) ? r.log : [];
  return arr.map((e: any) => ({
    id: num(e.id),   // counts up; restarts at a reboot
    time: num(e.time),
    // logd reports the full syslog PRI (facility*8 + level); keep only the level
    // (0 emerg … 7 debug), which is what every consumer here compares against.
    priority: num(e.priority) & 7,
    source: num(e.source),
    msg: String(e.msg ?? '')
  }));
}

/** Add the newly read lines to the ones on screen, so what is already there
 *  stays in place. Starts over when the router restarted its log. */
export function mergeLog(shown: LogEntry[], read: LogEntry[]): LogEntry[] {
  const last = shown.at(-1)?.id ?? 0, newest = read.at(-1)?.id ?? 0;
  if (!read.length) return shown;
  if (!last || newest < last) return read;
  return [...shown, ...read.filter((e) => e.id > last)];
}

export function logLevelClass(p: number): string {
  return p <= 3 ? 'lv-err' : p === 4 ? 'lv-warn' : 'lv-info';
}

/** logd timestamps vary by build (us / ms / s); normalize to ms. */
export function logTimeMs(t: number): number {
  if (t > 1e14) return Math.floor(t / 1000);
  if (t > 1e11) return t;
  return t * 1000;
}
export function formatClock(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
