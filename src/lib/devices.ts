// Device management: fixed IP (static DHCP lease), block internet (fw4 rule),
// and Wake-on-LAN. Reservations and blocks are plain UCI, so they work on a
// stock router. WoL uses file.exec and needs the `etherwake` package; it fails
// gracefully (a toast) when that isn't installed. Removing a device is done by
// the router-side service, see tracker.ts.
import { call, uciGet, uciAdd, uciSet, uciDelete, uciApply, firewallApply } from './ubus';
import { getAllClients, type Client, type Band, type DeviceKind } from './net';
import { cutConnections } from './tracker';
import { loadLan } from './lan';
import { deviceDns, stageDeviceDns } from './deviceDns';

const BLOCK_PREFIX = 'Block:';

export interface DeviceRow {
  mac: string;
  name: string;
  ip: string;            // current or reserved address
  online: boolean | null;      // null: unknown (service not running)
  ssid: string;                // current or last Wi-Fi network
  port: string;                // LAN port or Wi-Fi interface, when known
  band: Band;
  signal: number;
  kind: DeviceKind;
  reservedIp: string | null;   // fixed IP, if a dhcp host entry exists
  reserveId: string | null;    // dhcp section id
  draftIp: string;             // editable value bound in the UI
  dns: string;                 // its own DNS servers, primary first; '' when it follows the network
  draftDns: string;
  draftDns2: string;
  first: number | null;        // epoch seconds, when the router first saw it
  blocked: boolean;
  blockId: string | null;      // firewall rule id
  refused: boolean;            // removed and kept off the network
}

const blank = { dns: '', draftDns: '', draftDns2: '', reservedIp: null, reserveId: null, blocked: false, blockId: null, refused: false };

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

function values(r: unknown): Record<string, any> {
  return ((r as any)?.values ?? r ?? {}) as Record<string, any>;
}

interface Reservation { id: string; mac: string; ip: string; name: string; dns: string; }

export async function loadReservations(): Promise<Reservation[]> {
  const v = values(await uciGet('dhcp'));
  const out: Reservation[] = [];
  for (const [id, s] of Object.entries<any>(v)) {
    if (s?.['.type'] !== 'host') continue;
    const mac = text(s.mac).toUpperCase();
    if (!mac) continue;
    out.push({ id, mac, ip: text(s.ip), name: text(s.name), dns: deviceDns(v, mac) });
  }
  return out;
}

async function loadBlocks(): Promise<{ id: string; mac: string; enabled: boolean }[]> {
  const v = values(await uciGet('firewall'));
  const out: { id: string; mac: string; enabled: boolean }[] = [];
  for (const [id, s] of Object.entries<any>(v)) {
    if (s?.['.type'] !== 'rule') continue;
    if (!text(s.name).startsWith(BLOCK_PREFIX)) continue;
    const mac = text(s.src_mac).toUpperCase();
    if (!mac) continue;
    out.push({ id, mac, enabled: s.enabled !== '0' });
  }
  return out;
}

/** Merge live clients with reservations and block rules (so offline but
 *  reserved/blocked devices still appear and can be managed/woken). */
export async function loadDevices(): Promise<DeviceRow[]> {
  const [clients, reservations, blocks] = await Promise.all([
    getAllClients().catch(() => [] as Client[]),
    loadReservations().catch(() => []),
    loadBlocks().catch(() => [])
  ]);

  const byMac = new Map<string, DeviceRow>();
  for (const c of clients) {
    byMac.set(c.mac, {
      mac: c.mac, name: c.name, ip: c.ip, online: c.online, ssid: c.ssid, port: c.port,
      band: c.band, signal: c.signal, kind: c.kind, first: c.first, draftIp: c.ip, ...blank
    });
  }
  const ensure = (mac: string): DeviceRow => {
    let row = byMac.get(mac);
    if (!row) {
      row = {
        mac, name: mac, ip: '', online: false, ssid: '', port: '',
        band: '?', signal: 0, kind: 'd-generic', first: null, draftIp: '', ...blank
      };
      byMac.set(mac, row);
    }
    return row;
  };

  for (const r of reservations) {
    const row = ensure(r.mac);
    if (r.ip === 'ignore') {
      // "Never answer this device": how a refused device is recorded.
      row.refused = true; row.online = false;
      if (r.name) row.name = r.name;
      continue;
    }
    row.reservedIp = r.ip; row.reserveId = r.id;
    row.dns = r.dns;
    [row.draftDns = '', row.draftDns2 = ''] = r.dns.split(' ');
    if (!row.ip) row.ip = r.ip;
    row.draftIp = r.ip || row.draftIp;
    if ((!row.name || row.name === row.mac) && r.name) row.name = r.name;
  }
  for (const b of blocks) {
    const row = ensure(b.mac);
    row.blocked = b.enabled; row.blockId = b.id;
  }

  // Surface devices you've acted on: blocked first, then those with a fixed IP,
  // then online, then by name — so an applied change jumps to the top of the list.
  const rank = (r: DeviceRow) => (r.blocked ? 0 : 1);
  return [...byMac.values()].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      Number(!!b.reservedIp) - Number(!!a.reservedIp) ||
      Number(b.online) - Number(a.online) ||
      a.name.localeCompare(b.name)
  );
}

/** Why `ip` cannot become the fixed IP of `mac`: who has it now ('' when free).
 *  Asks the router afresh, as the list on screen can be seconds old. An address
 *  an offline device merely had once does not count; a running lease does,
 *  because dnsmasq will not give a leased address to another device. */
export async function ipTakenBy(mac: string, ip: string): Promise<string> {
  const [rows, reservations, leases, lan] = await Promise.all([
    loadDevices(),
    loadReservations(),
    call<any>('luci-rpc', 'getDHCPLeases').catch(() => null),
    loadLan()
  ]);
  const me = mac.toUpperCase();
  const nameOf = (m: string) => rows.find((r) => r.mac === m)?.name || m;
  if (ip === lan.ipaddr) return `${ip} is the address of the router itself.`;
  const fixed = reservations.find((r) => r.ip === ip && r.mac !== me);
  if (fixed) return `${ip} is already the fixed IP of ${nameOf(fixed.mac)}.`;
  const live = rows.find((r) => r.ip === ip && r.mac !== me && r.online !== false);
  if (live) return `${ip} is already in use by ${live.name}.`;
  const lease = (leases?.dhcp_leases ?? []).find((l: any) => l?.ipaddr === ip && text(l.macaddr).toUpperCase() !== me);
  if (lease) return `${ip} is still handed out to ${nameOf(text(lease.macaddr).toUpperCase())}.`;
  return '';
}

/** Reserve (or update) a fixed IP for a device via a dhcp `host` entry, and set
 *  or clear (`dns` '') the DNS servers it has to use: "primary secondary". */
export async function reserveIp(mac: string, ip: string, name: string, existingId: string | null, dns = ''): Promise<void> {
  const v: Record<string, unknown> = { ip };
  // An existing entry keeps its MAC: it can hold more than one (a laptop with
  // Wi-Fi and a cable), and `mac` is only the first of them.
  if (!existingId) v.mac = mac.toUpperCase();
  const hn = name.trim().replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (hn && hn.toUpperCase() !== mac.toUpperCase()) v.name = hn;
  const { tags, firewall } = await stageDeviceDns(mac, ip, name, dns, existingId, dns ? await loadLan() : null);
  if (tags.length) v.tag = tags;
  if (existingId) await uciSet('dhcp', existingId, v);
  else await uciAdd('dhcp', 'host', undefined, v);
  if (existingId && !tags.length) await uciDelete('dhcp', existingId, 'tag').catch(() => {});
  await (firewall ? firewallApply() : uciApply());
}

export async function removeReservation(mac: string, id: string): Promise<void> {
  const { firewall } = await stageDeviceDns(mac, '', '', '', id, null);
  await uciDelete('dhcp', id);
  await (firewall ? firewallApply() : uciApply());
}

/** Rename a device: set the `name` on its dhcp `host` entry (creating one if
 *  there's no reservation yet). An empty name clears it. Hostnames allow only
 *  letters, digits and hyphens. */
export async function renameDevice(mac: string, name: string, existingId: string | null): Promise<void> {
  const hn = name.trim().replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (existingId) await uciSet('dhcp', existingId, { name: hn });
  else if (hn) await uciAdd('dhcp', 'host', undefined, { mac: mac.toUpperCase(), name: hn });
  await uciApply();
}

/** Block or unblock a device's internet access with an fw4 rule (by MAC). `src *`
 *  holds in every network (also Guest) and comes before the rules of a zone.
 *  The firewall lets open connections run on whatever the rules say, so those
 *  are ended too; answers false when the router could not do that. */
export async function setBlocked(mac: string, name: string, blocked: boolean, existingId: string | null): Promise<boolean> {
  if (blocked) {
    const v = {
      name: `${BLOCK_PREFIX} ${name}`, src: '*', dest: 'wan',
      src_mac: mac.toUpperCase(), proto: 'all', target: 'REJECT', enabled: '1'
    };
    if (existingId) await uciSet('firewall', existingId, v);
    else await uciAdd('firewall', 'rule', undefined, v);
  } else {
    for (const b of await loadBlocks()) if (b.mac === mac.toUpperCase()) await uciDelete('firewall', b.id);
  }
  await firewallApply();
  return blocked ? cutConnections(mac) : true;
}

async function execOnce(command: string, params: string[]): Promise<void> {
  const r = await call<any>('file', 'exec', { command, params });
  if (r && typeof r.code === 'number' && r.code !== 0) {
    throw new Error(text(r.stderr) || `exit ${r.code}`);
  }
}

/** Send a Wake-on-LAN magic packet (needs `etherwake` on the router). */
export async function wake(mac: string, iface = 'br-lan'): Promise<void> {
  try {
    await execOnce('etherwake', ['-i', iface, mac]);
  } catch {
    // Some builds ship the busybox applet as ether-wake instead.
    await execOnce('ether-wake', ['-i', iface, mac]);
  }
}
