// Own DNS servers for one device (a primary and maybe a secondary one), next to
// its fixed IP. Two layers:
//   1. DHCP: the device's `host` entry carries a tag, and a `config tag` section
//      gives that tag option 6. This wins from the DNS servers of the DHCP page.
//   2. Firewall, for devices that ignore DHCP (a built-in 8.8.8.8): their DNS
//      traffic is redirected to the primary server by MAC, except what goes to
//      the secondary one. DNS over IPv6 is refused,
//      so they fall back to IPv4.
// Encrypted DNS (DoH, DoT) and a DNS server the device itself contacts inside
// the same subnet do not pass these rules.
import { uciAdd, uciDelete, uciGet, uciSet } from './ubus';
import type { LanCfg } from './lan';

/** Section name prefix; the tl-router-ui-devices service removes these by name. */
export const DNS_PREFIX = 'untangled_dns_';
const sectionId = (mac: string) => DNS_PREFIX + mac.toLowerCase().replace(/:/g, '');

type Sections = Record<string, any>;
const words = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\s+/)).filter(Boolean);

/** The DNS servers set for a device, separated by a space: primary first ('' when it follows the network). */
export function deviceDns(dhcp: Sections, mac: string): string {
  const opt = words(dhcp[sectionId(mac)]?.dhcp_option).find((o) => o.startsWith('6,'));
  return opt ? opt.slice(2).split(',').filter(Boolean).join(' ') : '';
}

const toInt = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + +o, 0);
function inLan(ip: string, lan: LanCfg): boolean {
  const mask = toInt(lan.netmask);
  return ((toInt(ip) & mask) >>> 0) === ((toInt(lan.ipaddr) & mask) >>> 0);
}

/** Stage the sections for `servers`, as deviceDns() gives them ('' removes them). The caller applies. Returns
 *  the tags its `host` entry must have, and whether the firewall changed. */
export async function stageDeviceDns(
  mac: string, ip: string, name: string, servers: string, hostId: string | null, lan: LanCfg | null
): Promise<{ tags: string[]; firewall: boolean }> {
  const [dns = '', second = ''] = words(servers);
  const id = sectionId(mac), src_mac = mac.toUpperCase(), label = `DNS: ${name}`;
  const [dhcp, firewall] = (await Promise.all([uciGet('dhcp'), uciGet('firewall')]))
    .map((r: any) => (r?.values ?? {}) as Sections);

  const want: Record<string, [type: string, values: Record<string, unknown>]> = {};
  if (dns) {
    want[`${id}_v4`] = ['redirect', {
      name: label, src: 'lan', src_mac, proto: ['tcp', 'udp'], src_dport: '53',
      dest: lan && inLan(dns, lan) ? 'lan' : 'wan', dest_ip: dns, dest_port: '53', target: 'DNAT',
      ...(second && { src_dip: '!' + second })   // or the device could never fall back on it
    }];
    // A server in the same subnet would answer the device directly, from an
    // address it did not ask. Masquerade, so the answer returns via the router.
    if (lan && inLan(dns, lan) && dns !== lan.ipaddr) {
      want[`${id}_back`] = ['nat', {
        name: label, src: 'lan', src_ip: ip, dest_ip: dns, dest_port: '53', proto: ['tcp', 'udp'], target: 'MASQUERADE'
      }];
    }
    const v6 = { name: label, family: 'ipv6', src: '*', src_mac, proto: ['tcp', 'udp'], dest_port: '53', target: 'REJECT' };
    want[`${id}_v6in`] = ['rule', v6];                 // to the router itself
    want[`${id}_v6out`] = ['rule', { ...v6, dest: '*' }];
  }

  const old = Object.keys(firewall).filter((s) => s.startsWith(id));
  for (const s of old) if (!want[s]) await uciDelete('firewall', s);
  for (const [s, [type, v]] of Object.entries(want)) {
    if (firewall[s]) {
      await uciSet('firewall', s, v);
      if (firewall[s].src_dip && !v.src_dip) await uciDelete('firewall', s, 'src_dip');
    } else await uciAdd('firewall', type, s, v);
  }

  const dhcp_option = ['6,' + [dns, second].filter(Boolean).join(',')];
  if (dns && dhcp[id]) await uciSet('dhcp', id, { dhcp_option });
  else if (dns) await uciAdd('dhcp', 'tag', id, { dhcp_option });
  else if (dhcp[id]) await uciDelete('dhcp', id);

  const other = words(hostId ? dhcp[hostId]?.tag : '').filter((t) => t !== id);
  return { tags: dns ? [...other, id] : other, firewall: !!dns || old.length > 0 };
}
