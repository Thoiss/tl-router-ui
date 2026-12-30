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
      { id: 'map', label: 'Network Map', icon: 'i-nav-map' },
      { id: 'devices', label: 'Devices', icon: 'i-nav-devices' },
      { id: 'traffic', label: 'Traffic Monitor', icon: 'i-nav-traffic' },
      { id: 'usage', label: 'Usage History', icon: 'i-nav-usage' }
    ]
  },
  {
    label: 'Wi-Fi',
    items: [
      { id: 'wireless', label: 'Wireless', icon: 'i-nav-wireless' },
      { id: 'guest', label: 'Guest Network', icon: 'i-nav-guest' },
      { id: 'extend', label: 'Extend Wi-Fi', icon: 'i-nav-extend' }
    ]
  },
  {
    label: 'Network',
    items: [
      { id: 'lan', label: 'LAN', icon: 'i-nav-lan' },
      { id: 'dhcp', label: 'DHCP', icon: 'i-nav-dhcp' },
      { id: 'wan', label: 'Internet (WAN)', icon: 'i-nav-wan' },
      { id: 'dualwan', label: 'Dual WAN', icon: 'i-nav-dualwan' },
      { id: 'ipv6', label: 'IPv6', icon: 'i-nav-ipv6' },
      { id: 'routes', label: 'Static Routes', icon: 'i-nav-routes' },
      { id: 'ddns', label: 'Dynamic DNS', icon: 'i-nav-ddns' },
      { id: 'qos', label: 'QoS & Bandwidth', icon: 'i-nav-qos' }
    ]
  },
  {
    label: 'Security',
    items: [
      { id: 'aiprotect', label: 'Network Protection', icon: 'i-nav-aiprotect' },
      { id: 'firewall', label: 'Firewall', icon: 'i-nav-firewall' },
      { id: 'portfwd', label: 'Port Forwarding', icon: 'i-nav-portfwd' },
      { id: 'dmz', label: 'DMZ', icon: 'i-nav-dmz' },
      { id: 'vpn', label: 'VPN', icon: 'i-nav-vpn' },
      { id: 'tailscale', label: 'Tailscale', icon: 'i-nav-tailscale' }
    ]
  },
  {
    label: 'System',
    bottom: true,
    items: [
      { id: 'admin', label: 'Administration', icon: 'i-nav-admin' },
      { id: 'doctor', label: 'Network Doctor', icon: 'i-nav-doctor' },
      { id: 'usb', label: 'USB Storage', icon: 'i-nav-usb' },
      { id: 'firmware', label: 'Firmware', icon: 'i-nav-firmware' },
      { id: 'software', label: 'Software', icon: 'i-nav-software' },
      { id: 'log', label: 'System Log', icon: 'i-nav-log' }
    ]
  }
];

export const titles: Record<string, string> = Object.fromEntries(
  nav.flatMap((g) => g.items.map((i) => [i.id, i.label]))
);
