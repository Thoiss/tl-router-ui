import { call, uciSet, uciDelete, uciApplyRollback } from './ubus';

export interface WanCfg {
  proto: string; username: string; password: string;
  ipaddr: string; netmask: string; gateway: string;
  peerdns: boolean; dns: string;
}

export async function loadWan(): Promise<WanCfg> {
  const r = await call<any>('uci', 'get', { config: 'network', section: 'wan' }).catch(() => ({ values: {} }));
  const v = r?.values ?? r ?? {};
  return {
    proto: v.proto ?? 'dhcp',
    username: v.username ?? '',
    password: v.password ?? '',
    ipaddr: v.ipaddr ?? '',
    netmask: v.netmask ?? '255.255.255.0',
    gateway: v.gateway ?? '',
    peerdns: v.peerdns !== '0' && v.proto !== 'static',
    dns: Array.isArray(v.dns) ? v.dns.join(' ') : (v.dns ?? '')
  };
}

export async function saveWan(c: WanCfg): Promise<void> {
  const own = c.proto === 'static' || !c.peerdns;   // static: the provider hands out no DNS servers
  const values: Record<string, unknown> = { proto: c.proto, peerdns: own ? '0' : '1' };
  if (c.proto === 'pppoe') { values.username = c.username; values.password = c.password; }
  if (c.proto === 'static') { values.ipaddr = c.ipaddr; values.netmask = c.netmask; values.gateway = c.gateway; }
  // Custom DNS only applies without the servers of the ISP; set it as a uci list, else
  // remove the option entirely (writing '' leaves a bogus empty list element).
  const customDns = own && c.dns.trim() ? c.dns.trim().split(/\s+/) : null;
  if (customDns) values.dns = customDns;
  await uciSet('network', 'wan', values);
  if (!customDns) await uciDelete('network', 'wan', 'dns').catch(() => {});
  // The IPv6 side of the connection brings DNS servers of the ISP as well.
  const v6 = await call<any>('uci', 'get', { config: 'network', section: 'wan6' }).then((r) => r?.values, () => null);
  if (v6?.proto === 'dhcpv6' && (v6.peerdns !== '0') === own) await uciSet('network', 'wan6', { peerdns: own ? '0' : '1' });
  await uciApplyRollback();
}
