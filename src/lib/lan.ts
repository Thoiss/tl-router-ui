import { call, uciSet, uciApplyRollback } from './ubus';

// The router's own address on the LAN. What devices get from DHCP is in dhcp.ts.
export interface LanCfg { ipaddr: string; netmask: string; }

function prefixToMask(p: number): string {
  const n = Math.min(32, Math.max(0, Math.trunc(p) || 0));
  const m = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  return [24, 16, 8, 0].map((s) => (m >>> s) & 255).join('.');
}

/** Address + mask of a `config interface` section ('' when it has none). Newer
 *  OpenWrt (25.x/snapshot) stores `list ipaddr '192.168.1.1/24'` instead of
 *  ipaddr + netmask; both shapes come out the same. */
export function interfaceAddress(s: any): LanCfg {
  const [ipaddr, prefix] = String((Array.isArray(s?.ipaddr) ? s.ipaddr[0] : s?.ipaddr) ?? '').split('/');
  return { ipaddr, netmask: prefix ? prefixToMask(+prefix) : String(s?.netmask ?? '255.255.255.0') };
}

export async function loadLan(): Promise<LanCfg> {
  const n = await call<any>('uci', 'get', { config: 'network', section: 'lan' }).catch(() => null);
  const a = interfaceAddress(n?.values);
  return { ...a, ipaddr: a.ipaddr || '192.168.1.1' };
}

export async function saveLan(c: LanCfg): Promise<void> {
  await uciSet('network', 'lan', { ipaddr: c.ipaddr, netmask: c.netmask });
  await uciApplyRollback();
}
