// Client for the router-side `untangled.devices` service
// (openwrt/files/usr/sbin/tl-router-ui-devices): what the router remembers about
// its devices, the throughput history, and removing a device. Every read
// answers null when the service is not there, so screens can fall back to what
// plain rpcd knows and say what is missing.
import { call } from './ubus';
import type { Band } from './net';

export interface Tracked {
  online: boolean;
  net: string;           // SSID; '' for a cable
  band: Band;
  port: string;          // interface or LAN port it was last seen on
  ip: string;
  name: string;
  first: number | null;  // epoch seconds, first seen by the router
  last: number;          // epoch seconds, last seen online
  down: number | null;   // bytes sent to the device; null = cannot be known
  up: number | null;     // bytes received from the device
}

export const SERVICE_HINT =
  'This needs the tl-router-ui-devices service on the router. It comes with the TL Router UI package; check that it is running with: /etc/init.d/tl-router-ui-devices restart';

const text = (v: unknown): string => (v == null ? '' : String(v));
const count = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const BANDS: Band[] = ['5', '24', '6', 'wired'];

/** Every device the router remembers, by upper-case MAC. */
export async function getTracked(): Promise<Map<string, Tracked> | null> {
  let r: any;
  try { r = await call<any>('untangled.devices', 'list'); } catch { return null; }
  if (!r || typeof r.devices !== 'object') return null;
  const out = new Map<string, Tracked>();
  for (const [mac, d] of Object.entries<any>(r.devices)) {
    out.set(mac.toUpperCase(), {
      online: !!d?.online, net: text(d?.net),
      band: BANDS.includes(d?.band) ? d.band : '?',
      port: text(d?.port), ip: text(d?.ip), name: text(d?.name),
      first: count(d?.first), last: count(d?.last) ?? 0, down: count(d?.down), up: count(d?.up)
    });
  }
  return out;
}

export type Point = [number, number | null];   // epoch seconds, Mbps
export interface Throughput { now: number; down: Point[]; up: Point[]; }

/** Internet throughput, one sample a minute (Mbps). */
export async function getThroughput(minutes: number): Promise<Throughput | null> {
  let r: any;
  try { r = await call<any>('untangled.devices', 'history', { minutes }); } catch { return null; }
  if (!Array.isArray(r?.t)) return null;
  const series = (v: unknown[]): Point[] =>
    r.t.map((t: number, i: number): Point => [t, typeof v?.[i] === 'number' ? ((v[i] as number) * 8) / 1e6 : null]);
  return { now: count(r.now) ?? 0, down: series(r.rx), up: series(r.tx) };
}

async function act(method: string, args: Record<string, unknown>): Promise<any> {
  const r = await call<any>('untangled.devices', method, args);
  if (r?.error) throw new Error(String(r.error));
  return r;
}

/** Disconnect a device and forget its lease, fixed IP, name and internet block.
 *  With `refuse` it is also denied Wi-Fi, an address and internet from now on. */
export const removeDevice = (mac: string, refuse: boolean) => act('remove', { mac, refuse });

/** End a device's open connections, which the firewall would otherwise let run
 *  on after a block. False when the router could not (service missing or old). */
export const cutConnections = (mac: string): Promise<boolean> =>
  act('cut', { mac }).then((r) => r?.cut === true, () => false);

/** Let a refused device back on the network. */
export const allowDevice = (mac: string) => act('allow', { mac });
