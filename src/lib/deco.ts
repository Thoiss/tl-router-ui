// The units of a TP-Link Deco mesh for the Network Map, from the optional
// tl-router-ui-deco package. Behind a Deco the router sees every device as wired.
import { call, UbusError } from './ubus';
import { getAllClients, guessKind, type Band, type Client } from './net';
import type { DeviceRow } from './devices';

export interface DecoUnit {
  mac: string; name: string; model: string; ip: string; firmware: string;
  main: boolean; online: boolean; uplink: 'cable' | 'wifi' | null;
}
/** `deco`: MAC of the unit it is on; `sure` is false when the Deco itself is not certain. */
export type MapClient = Client & { deco?: string; sure?: boolean; link?: string };

// `link` is 'cable', a band ('5 GHz (2)' for a second radio), or 'wifi' when the band is not known.
const bandOf = (link: string): Band =>
  link === 'cable' ? 'wired' : link.startsWith('2.4') ? '24' : link.startsWith('5') ? '5' : link.startsWith('6') ? '6' : '?';
const STALE = 900; // seconds; an older list says too little about now

let absent = false; // no package, or no rights: do not ask again every 5 s

async function getStatus(): Promise<any> {
  if (absent) return null;
  try {
    const s = await call<any>('untangled.deco', 'status');
    return s?.configured && s.data ? s : null;
  } catch (e) {
    if (e instanceof UbusError && [3, 4, 6, -32000, -32002].includes(e.code)) absent = true;
    return null;
  }
}

/** On the router's own Wi-Fi, or last seen there. That always goes before what a Deco
 *  says: behind a Deco a device looks wired. The band is not always known. */
const onRouterWifi = (c: { band: Band; ssid: string; signal: number }) =>
  c.band !== 'wired' && (c.band !== '?' || !!c.ssid || c.signal > 0);

/** What the units see now, or null when that is not known. */
const current = (s: any): any => (s && s.error !== 'login' && s.tried - s.time < STALE ? s.data : null);

/** The Deco unit a device is on, or was last on. */
export interface DecoLink { unit: string; how: 'Wired' | 'Wireless' | ''; band: Band; sure: boolean; }

/** The Deco unit of every device that is behind one, by MAC. `first`: the screen just opened. */
export async function getDecoLinks(devices: DeviceRow[], first = false): Promise<Record<string, DecoLink>> {
  if (first) absent = false;
  const s = await getStatus();
  const out: Record<string, DecoLink> = {};
  if (!s) return out;
  const names = new Map<string, string>(s.data.nodes.map((n: DecoUnit) => [n.mac, n.name]));
  const now = new Map<string, any>((current(s)?.clients ?? []).map((c: any) => [c.mac.toUpperCase(), c]));
  const last = new Map<string, any>(Object.entries<any>(s.last ?? {}).map(([mac, l]) => [mac.toUpperCase(), l]));
  for (const d of devices) {
    if (onRouterWifi(d)) continue;
    // Online but not in the Deco's list: it is somewhere else now.
    const l = now.get(d.mac) ?? (d.online ? null : last.get(d.mac));
    const unit = l && names.get(l.node);
    if (!unit) continue;
    out[d.mac] = {
      unit: /deco/i.test(unit) ? unit : `Deco ${unit}`, sure: !!l.sure, band: bandOf(l.link),
      how: l.link === 'cable' ? 'Wired' : l.link ? 'Wireless' : ''
    };
  }
  return out;
}

/** Who is online, with the Deco unit each device is on. Without a Deco: no units. `first`: the screen just opened. */
export async function getMap(first = false): Promise<{ clients: MapClient[]; units: DecoUnit[] }> {
  if (first) absent = false;
  const [all, status] = await Promise.all([getAllClients(), getStatus()]);
  const deco = current(status);
  const online = all.filter((c) => c.ip && c.online !== false);
  if (!deco) return { clients: online, units: [] };

  const units: DecoUnit[] = deco.nodes;
  const macs = new Set(units.map((u) => u.mac.toUpperCase()));
  const ips = new Set(units.map((u) => u.ip).filter(Boolean));
  const known = new Map(all.map((c) => [c.mac, c]));
  // The units themselves are drawn as units, not as devices.
  const out = new Map<string, MapClient>(online.filter((c) => onRouterWifi(c) || (!macs.has(c.mac) && !ips.has(c.ip))).map((c) => [c.mac, c]));
  for (const d of deco.clients) {
    const mac = d.mac.toUpperCase();
    const c = known.get(mac);
    // On the router's own Wi-Fi right now: that is newer than the Deco's list.
    if (c?.online && onRouterWifi(c)) continue;
    // The router shows an address when it has no name; the Deco may have one.
    const name = (c && c.name !== c.ip && c.name !== c.mac ? c.name : '') || d.name || d.ip || mac;
    out.set(mac, {
      id: mac.replace(/:/g, ''), mac, name, ip: d.ip || c?.ip || '', kind: guessKind(name),
      band: bandOf(d.link), signal: 0, online: true, ssid: '', port: '', first: c?.first ?? null,
      deco: d.node, sure: d.sure, link: d.link
    });
  }
  return { clients: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)), units };
}
