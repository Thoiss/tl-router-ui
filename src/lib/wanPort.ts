// Which device to read for internet traffic. With flow offloading, forwarded
// packets skip the virtual devices: `pppoe-wan` and `eth1.6` hardly count, only
// the port below them (`eth1`) sees everything. The service makes the same
// choice for the history (wanDevice() in tl-router-ui-devices).
import { call } from './ubus';
import { pickWan } from './net';

/** From the connection down to its port. A port that also carries other
 *  networks (a VLAN next to it, or a bridge) would count too much. */
export function wanPortOf(list: any[], devs: Record<string, any>): string {
  const w = pickWan(list);
  if (!w) return '';
  let dev: string = (w.proto === 'pppoe' && devs[w.device] ? w.device : w.l3_device || w.device) || '';
  for (let up = devs[dev]?.parent; up && devs[up]; up = devs[dev]?.parent) {
    const shared = Object.entries<any>(devs).some(([name, d]) =>
      (name !== dev && d?.parent === up) || (d?.['bridge-members'] && (name === up || d['bridge-members'].includes(up))));
    if (shared) break;
    dev = up;
  }
  return dev;
}

export async function getWanPort(): Promise<string> {
  const [dump, devs] = await Promise.all([
    call<any>('network.interface', 'dump'),
    call<any>('network.device', 'status')
  ]);
  return wanPortOf(dump?.interface ?? [], devs ?? {});
}
