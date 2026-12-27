export interface NavItem {
  id: string;
  label: string;
  icon: string;
  soon?: boolean;
}
export interface NavGroup {
  label: string;
  items: NavItem[];
  bottom?: boolean; // pinned to the bottom of the sidebar
}

export const nav: NavGroup[] = [
  {
    label: 'Overview',
    items: [
      { id: 'map', label: 'Network Map', icon: 'i-map' },
      { id: 'devices', label: 'Devices', icon: 'i-clients' },
      { id: 'traffic', label: 'Traffic Monitor', icon: 'i-qos' },
      { id: 'usage', label: 'Usage History', icon: 'i-qos' }
    ]
  },
  {
    label: 'Wi-Fi',
    items: [
      { id: 'wireless', label: 'Wireless', icon: 'i-wifi' },
      { id: 'guest', label: 'Guest Network', icon: 'i-guest' },
      { id: 'extend', label: 'Extend Wi-Fi', icon: 'i-ext' }
    ]
  },
  {
    label: 'Network',
    items: [
      { id: 'lan', label: 'LAN', icon: 'i-lan' },
      { id: 'dhcp', label: 'DHCP', icon: 'i-dhcp' },
      { id: 'wan', label: 'Internet (WAN)', icon: 'i-wan' },
      { id: 'dualwan', label: 'Dual WAN', icon: 'i-wan' },
      { id: 'ipv6', label: 'IPv6', icon: 'i-ipv6' },
      { id: 'routes', label: 'Static Routes', icon: 'i-route' },
      { id: 'ddns', label: 'Dynamic DNS', icon: 'i-wan' },
      { id: 'qos', label: 'QoS & Bandwidth', icon: 'i-qos' }
    ]
  },
  {
    label: 'Security',
    items: [
      { id: 'aiprotect', label: 'Network Protection', icon: 'i-shield' },
      { id: 'firewall', label: 'Firewall', icon: 'i-fire' },
      { id: 'portfwd', label: 'Port Forwarding', icon: 'i-port' },
      { id: 'dmz', label: 'DMZ', icon: 'i-port' },
      { id: 'vpn', label: 'VPN', icon: 'i-vpn' },
      { id: 'tailscale', label: 'Tailscale', icon: 'i-vpn' }
    ]
  },
  {
    label: 'System',
    bottom: true,
    items: [
      { id: 'admin', label: 'Administration', icon: 'i-admin' },
      { id: 'doctor', label: 'Network Doctor', icon: 'i-shield' },
      { id: 'usb', label: 'USB Storage', icon: 'i-pkg' },
      { id: 'firmware', label: 'Firmware', icon: 'i-power' },
      { id: 'software', label: 'Software', icon: 'i-pkg' },
      { id: 'log', label: 'System Log', icon: 'i-log' }
    ]
  }
];

export const titles: Record<string, string> = Object.fromEntries(
  nav.flatMap((g) => g.items.map((i) => [i.id, i.label]))
);
