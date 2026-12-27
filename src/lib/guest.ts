// Guest Wi-Fi: manage guest wifi-ifaces, and provision the full stack on first use.
import { call, uciSet, uciAdd, uciApply, uciApplyRollback } from './ubus';
import { loadWireless, type WBand, type WifiRadio } from './wireless';

const truthy = (v: unknown) => v === '1' || v === 1 || v === true;

export interface GuestNet {
  ifaceId: string;
  ssid: string;
  key: string;
  encryption: string;
  disabled: boolean;
  isolate: boolean;
  hidden: boolean;
  device: string;
  band: WBand;
  bandLabel: string;
  channel: string;     // of the radio, so shared with every network on it
  htmode: string;      // channel width, same
  radioOff: boolean;   // the whole band is off: nothing is on the air
}

/** The guest networks, and the radios that have none yet. */
export async function loadGuests(): Promise<{ guests: GuestNet[]; free: WifiRadio[] }> {
  const [wl, radios] = await Promise.all([call<any>('uci', 'get', { config: 'wireless' }), loadWireless()]);
  const values = wl?.values ?? wl ?? {};
  const out: GuestNet[] = [];
  for (const [name, s] of Object.entries<any>(values)) {
    if (s?.['.type'] !== 'wifi-iface' || (s.mode && s.mode !== 'ap')) continue;
    const net = String(s.network ?? '');
    const isGuest = net.startsWith('guest') || /guest/i.test(String(s.ssid ?? ''));
    if (!isGuest) continue;
    const radio = radios.find((r) => r.id === String(s.device ?? ''));
    out.push({
      ifaceId: name,
      ssid: s.ssid ?? '',
      key: s.key ?? '',
      encryption: s.encryption ?? 'psk2',
      disabled: truthy(s.disabled),
      isolate: truthy(s.isolate),
      hidden: truthy(s.hidden),
      device: String(s.device ?? ''),
      band: radio?.band ?? '?',
      bandLabel: radio?.bandLabel ?? 'Wi-Fi',
      channel: radio?.channel ?? 'auto',
      htmode: radio?.htmode ?? '',
      radioOff: !!radio?.disabled
    });
  }
  return { guests: out, free: radios.filter((r) => !out.some((g) => g.device === r.id)) };
}

/** Applies with a rollback timer: follow up with startRollbackConfirm(). The
 *  channel and its width are only written when changed: they move the whole radio. */
export async function saveGuest(g: GuestNet, radioChanged: boolean): Promise<void> {
  await uciSet('wireless', g.ifaceId, {
    ssid: g.ssid,
    key: g.encryption === 'none' ? '' : g.key,
    encryption: g.encryption,
    disabled: g.disabled ? '1' : '0',
    hidden: g.hidden ? '1' : '0',
    isolate: g.isolate ? '1' : '0'
  });
  if (radioChanged) await uciSet('wireless', g.device, { channel: g.channel, ...(g.htmode ? { htmode: g.htmode } : {}) });
  await uciApplyRollback();
}

function addIface(radio: WifiRadio, g: { ssid: string; key: string; encryption: string; hidden: boolean; isolate: boolean }) {
  // 6 GHz only allows WPA3.
  const encryption = radio.band === '6' && g.encryption !== 'none' ? 'sae' : g.encryption;
  return uciAdd('wireless', 'wifi-iface', undefined, {
    device: radio.id,
    mode: 'ap',
    network: 'guest',
    ssid: g.ssid,
    encryption,
    ...(encryption === 'none' ? {} : { key: g.key }),
    hidden: g.hidden ? '1' : '0',
    isolate: g.isolate ? '1' : '0'
  });
}

/** Put an existing guest network on another band too, with the same settings.
 *  Applies with a rollback timer, like saveGuest(). */
export async function addGuestBand(radio: WifiRadio, from: GuestNet): Promise<void> {
  await addIface(radio, from);
  await uciApplyRollback();
}

/**
 * Best-effort provisioning of a standard isolated guest network:
 * a /24 guest interface + DHCP + a firewall zone that can reach the internet
 * but not the LAN, and a guest SSID on the chosen radios.
 * Verify on-device; drivers/bridge naming vary slightly by target.
 */
/** A fresh password per router: a fixed default would be the same on every install. */
function randomKey(): string {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => abc[b % abc.length]).join('');
}

export async function createGuest(on: WifiRadio[], ssid = 'OpenWrt-Guest', key = randomKey()): Promise<void> {
  // 1) network interface (netifd auto-bridges the attached wifi as br-guest)
  await uciAdd('network', 'interface', 'guest', {
    proto: 'static',
    ipaddr: '192.168.3.1',
    netmask: '255.255.255.0'
  });
  // 2) DHCP pool for guests
  await uciAdd('dhcp', 'dhcp', 'guest', {
    interface: 'guest',
    start: '100',
    limit: '150',
    leasetime: '12h'
  });
  // 3) firewall zone + internet forwarding + allow DHCP/DNS from guests
  await uciAdd('firewall', 'zone', 'guest', {
    name: 'guest',
    network: ['guest'],
    input: 'REJECT',
    output: 'ACCEPT',
    forward: 'REJECT'
  });
  await uciAdd('firewall', 'forwarding', undefined, { src: 'guest', dest: 'wan' });
  await uciAdd('firewall', 'rule', undefined, {
    name: 'Guest-DHCP-DNS',
    src: 'guest',
    proto: ['tcp', 'udp'],
    dest_port: '53 67 68',
    target: 'ACCEPT'
  });
  // 4) guest SSID on each chosen radio
  for (const radio of on) await addIface(radio, { ssid, key, encryption: 'psk2', hidden: false, isolate: true });
  await uciApply();
}
