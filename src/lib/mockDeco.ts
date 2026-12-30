// Made-up Deco mesh for the demo and `npm run dev` (see mockUbus.ts). Same shape as
// openwrt/files-deco/usr/sbin/tl-router-ui-deco writes.
const NODES = [
  { name: 'Hallway', model: 'X50', main: true },
  { name: 'Attic', model: 'X50', main: false },
  { name: 'Living room', model: 'X50', main: false },
  { name: 'Garden room', model: 'M4R', main: false }
].map((n, i) => ({
  ...n, mac: `02:de:c0:00:00:0${i + 1}`, ip: `192.168.1.${20 + i}`, firmware: n.model === 'X50' ? '1.11.1' : '1.8.2',
  online: true, internet: true, read: true, uplink: n.main ? null : i === 3 ? 'wifi' : 'cable', level: n.main ? 0 : i === 3 ? 2 : 3
}));

const NAMES = ['Phone Sam', 'Laptop Maya', 'Living Room TV', 'Office Printer', 'Thermostat', 'Doorbell', 'Tablet', 'Smart plug', 'Speaker', 'Vacuum', 'Game console', 'Washing machine', 'Home Server (NAS)', 'Weather station', ''];
// Devices that mockUbus.ts knows too, by the MAC they have there.
const SHARED: Record<string, string> = { 'Living Room TV': 'de:ad:be:00:1b:e7', 'Office Printer': 'de:ad:be:00:1c:0c', 'Home Server (NAS)': 'de:ad:be:00:1a:c2' };
const CLIENTS = NAMES.map((name, i) => {
  const link = i === 12 ? 'cable' : i % 5 === 4 ? 'wifi' : i % 2 ? '2.4 GHz' : '5 GHz';
  return {
    mac: SHARED[name] ?? `02:c1:1e:00:00:${(16 + i).toString(16)}`, name, ip: `192.168.1.${100 + i}`, node: NODES[i % 4].mac, link, sure: link !== 'wifi',
    network: i === 6 ? 'guest' : i === 7 ? 'iot' : 'main', down: (i * 37) % 11 === 0 ? 240 + i : i % 3, up: i % 4
  };
});

let host = '192.168.1.20';
export function mockDeco(method: string, params: Record<string, unknown>): unknown {
  if (method === 'configure') host = String(params.host || '');
  if (method === 'forget') host = '';
  if (method !== 'status') return { ok: true };
  if (!host) return { configured: false };
  const now = Math.floor(Date.now() / 1000);
  return {
    configured: true, host, running: false, error: '', tried: now - 40, time: now - 40, took: 31,
    last: { 'de:ad:be:00:1e:56': { node: NODES[1].mac, link: '5 GHz', sure: true, time: now - 90000 } }, // Xbox, away
    data: {
      nodes: NODES, clients: CLIENTS, mode: 'AP', roaming: true, cpu: 0.14, mem: 0.47,
      wifi: [
        { band: '2.4 GHz', ssid: 'Home', on: true, channel: 8, width: 20, guest: false, guest_ssid: 'Home_Guest' },
        { band: '5 GHz', ssid: 'Home', on: true, channel: 40, width: 80, guest: false, guest_ssid: 'Home_Guest' }
      ]
    }
  };
}
