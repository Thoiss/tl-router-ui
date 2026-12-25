import { call, uciSet, uciDelete, uciApplyRollback } from './ubus';

export interface LanCfg {
  ipaddr: string; netmask: string;
  dhcp: boolean; start: string; limit: string; leasetime: string;
  routerDns: boolean;    // devices use the router itself as DNS server
  dns: string;           // otherwise: the servers they get, space-separated
  otherOptions: string[];   // the DHCP options this screen does not manage
}

// The DNS servers a DHCP client gets are DHCP option 6, one entry of the pool's
// `list dhcp_option`: '6,1.1.1.1,9.9.9.9'. Without it dnsmasq announces itself.
const DNS_OPTION = /^(?:6|option:dns-server)\s*,/;

function options(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  return typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : [];
}

/** "1.1.1.1, 9.9.9.9" or "1.1.1.1 9.9.9.9" as a list, without doubles. */
export const dnsList = (s: string): string[] => [...new Set(s.split(/[\s,]+/).filter(Boolean))];

function prefixToMask(p: number): string {
  const n = Math.min(32, Math.max(0, Math.trunc(p) || 0));
  const m = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  return [24, 16, 8, 0].map((s) => (m >>> s) & 255).join('.');
}

export async function loadLan(): Promise<LanCfg> {
  const [n, d] = await Promise.all([
    call<any>('uci', 'get', { config: 'network', section: 'lan' }).catch(() => ({ values: {} })),
    call<any>('uci', 'get', { config: 'dhcp', section: 'lan' }).catch(() => ({ values: {} }))
  ]);
  const nv = n?.values ?? {};
  const dv = d?.values ?? {};
  // Newer OpenWrt (25.x/snapshot) stores `list ipaddr '192.168.1.1/24'`
  // instead of ipaddr + netmask; show both shapes as address + mask.
  const raw = String((Array.isArray(nv.ipaddr) ? nv.ipaddr[0] : nv.ipaddr) ?? '192.168.1.1');
  const [addr, prefix] = raw.split('/');
  const opts = options(dv.dhcp_option);
  const dns = opts.filter((o) => DNS_OPTION.test(o)).map((o) => o.replace(DNS_OPTION, ''));
  return {
    ipaddr: addr,
    netmask: prefix ? prefixToMask(+prefix) : (nv.netmask ?? '255.255.255.0'),
    dhcp: dv.ignore !== '1',
    start: String(dv.start ?? '100'),
    limit: String(dv.limit ?? '150'),
    leasetime: String(dv.leasetime ?? '12h'),
    routerDns: !dns.length,
    dns: dnsList(dns.join(' ')).join(' '),
    otherOptions: opts.filter((o) => !DNS_OPTION.test(o))
  };
}

export async function saveLan(c: LanCfg): Promise<void> {
  await uciSet('network', 'lan', { ipaddr: c.ipaddr, netmask: c.netmask });
  const values: Record<string, unknown> = { ignore: c.dhcp ? '0' : '1', start: c.start, limit: c.limit, leasetime: c.leasetime };
  // With DHCP off the DNS fields are hidden and not checked: leave them alone.
  const dhcpOption = c.routerDns ? c.otherOptions : [`6,${dnsList(c.dns).join(',')}`, ...c.otherOptions];
  if (c.dhcp && dhcpOption.length) values.dhcp_option = dhcpOption;
  await uciSet('dhcp', 'lan', values);
  // Writing an empty list leaves a bogus empty element: remove the option.
  if (c.dhcp && !dhcpOption.length) await uciDelete('dhcp', 'lan', 'dhcp_option').catch(() => {});
  await uciApplyRollback();
}
