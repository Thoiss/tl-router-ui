// usage: node scripts/test/devices-service.mjs
// Runs openwrt/files/usr/sbin/tl-router-ui-devices against a simulated router, no
// docker needed. ucode is close enough to JavaScript that the real file runs
// after rewriting its imports and for-in loops; builtins, ubus, uci, uloop and
// the file system are stand-ins. This checks the LOGIC, not ucode itself: run
// it on a router or in a container before a release.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILE = fileURLToPath(new URL('../../openwrt/files/usr/sbin/tl-router-ui-devices', import.meta.url));
const src = readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
let failed = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};

// ucode does not hoist functions: each must be defined before it is mentioned.
const code = src.replace(/\/\/.*$/gm, '');
for (const [, fn] of code.matchAll(/^function (\w+)\(/gm)) {
  if (code.search(new RegExp(`(?<![.\\w'])${fn}\\(`)) !== code.indexOf(`function ${fn}(`) + 9) { console.log(`  FAIL  ${fn}() is used before its definition`); failed++; }
}
// JavaScript methods that ucode values do not have would pass here unnoticed.
const jsOnly = code.match(/\.(push|length|map|filter|split|join|slice|trim|indexOf|includes|toLowerCase|keys)\b(?!\s*:)/g);
eq('no JavaScript-only methods', jsOnly, null);

const js = src
  .replace(/^#!.*\n/, '').replace(/^import .*\n/gm, '')
  .replace(/for \(let (\w+), (\w+) in (.+)\) ?(\{)?$/gm, 'for (let [$1, $2] of Object.entries($3)) $4')
  .replace(/for \(let (\w+) in (.+)\) ?(\{)?$/gm, 'for (let $1 of $2) $3');

const PHONE = 'aa:00:00:00:00:01', NAS = 'aa:00:00:00:00:02', TV = 'aa:00:00:00:00:03', PC = 'aa:00:00:00:00:04', ROUTER = 'aa:00:00:00:00:ff';
const CT = '/proc/net/nf_conntrack';
const fdb = (mac, port, local = 0) => String.fromCharCode(...mac.split(':').map((h) => parseInt(h, 16)), port, local, 0, 0, 0, 0, 0, 0, 0, 0);

function boot({ wireless = {}, dhcp = {}, firewall = {}, files = {}, dnsmasq = true } = {}) {
  const r = {
    neigh: '', pings: [], links: {}, wan: { l3_device: 'eth1' }, now: 1_800_000_000, cmds: [], cut: [], noCt: false, kicks: [], timers: [],
    uci: { wireless, dhcp, firewall },
    stations: { [PHONE.toUpperCase()]: { assoc: true, signal: -50, bytes: { rx: 100, tx: 900 } } },
    stats: { eth1: { rx_bytes: 1000, tx_bytes: 500 }, lan1: { rx_bytes: 10, tx_bytes: 20 }, lan2: { rx_bytes: 30, tx_bytes: 40 } },
    files: {
      '/tmp/dhcp.leases': `9 ${PHONE} 192.168.1.10 Phone 01:x\n9 ${NAS} 192.168.1.11 nas *\n9 ${TV} 192.168.1.12 * *\n`,
      '/sys/class/net/lan1/brport/port_no': '0x1\n', '/sys/class/net/lan2/brport/port_no': '0x2\n', '/sys/class/net/phy1-ap0/brport/port_no': '0x3\n',
      // lan1: one device; lan2: a switch with two; port 3: Wi-Fi
      '/sys/class/net/br-lan/brforward': fdb(ROUTER, 1, 1) + fdb(NAS, 1) + fdb(NAS, 1) + fdb(TV, 2) + fdb(PC, 2) + fdb(PHONE, 3),
      ...files
    }
  };
  const dirs = { '/sys/class/net': ['br-lan', 'lan1', 'lan2', 'eth1', 'phy1-ap0'], '/sys/class/net/br-lan/brif': ['lan1', 'lan2', 'phy1-ap0'] };
  const exist = ['/sys/class/net/br-lan/bridge', '/sys/class/net/phy1-ap0/phy80211'];
  const fs = {
    readfile: (p) => r.files[p] ?? null,
    writefile: (p, v) => { if (p === CT) { r.cut.push(v); return r.noCt ? null : v.length; } r.files[p] = v; return v.length; },
    rename: (a, b) => { r.files[b] = r.files[a]; delete r.files[a]; return true; },
    popen: (c) => ({ read: () => (c === 'ip neigh show' ? r.neigh : ''), close: () => 0 }),
    lsdir: (p) => dirs[p] ?? null, access: (p) => exist.includes(p) || null
  };
  const ubusCall = (obj, method, args) => {
    if (obj === 'network.wireless') return { radio1: { config: { band: '5g' }, interfaces: [{ ifname: 'phy1-ap0', config: { mode: 'ap', ssid: 'Home' } }, { ifname: 'phy1-sta0', config: { mode: 'sta' } }] } };
    if (obj === 'network.device') return Object.fromEntries(Object.entries(r.stats).map(([k, v]) => [k, { ...r.links[k], statistics: { ...v } }]));
    if (obj === 'network.interface') return { interface: [{ interface: 'lan', up: true, l3_device: 'br-lan' }, { interface: 'wan', up: true, ...r.wan, route: [{ target: '0.0.0.0' }] }] };
    if (obj === 'hostapd.phy1-ap0' && method === 'get_clients') return { clients: r.stations };
    if (obj === 'hostapd.phy1-ap0' && method === 'del_client') { r.kicks.push(args); return null; }
    throw new Error(`unexpected ubus call ${obj}.${method}`);
  };
  const committed = r.committed = [];
  const cursor = () => {
    const secs = (cfg) => (r.uci[cfg] ??= {});
    return {
      foreach: (cfg, t, cb) => { for (const [n, s] of Object.entries(secs(cfg))) if (s['.type'] === t) cb({ ...s, '.name': n }); },
      set: (cfg, s, o, v) => { if (v === undefined) secs(cfg)[s] = { '.type': o }; else secs(cfg)[s][o] = v; },
      delete: (cfg, s, o) => { if (o) delete secs(cfg)[s][o]; else delete secs(cfg)[s]; },
      add: (cfg, t) => { const n = 'cfg' + Object.keys(secs(cfg)).length + 'x'; secs(cfg)[n] = { '.type': t }; return n; },
      commit: (cfg) => { committed.push(cfg); }
    };
  };
  const env = {
    fs, cursor,
    ubus: { connect: () => ({ call: ubusCall, publish: (_, m) => { r.api = m; } }) },
    uloop: { init() {}, run() {}, end() {}, signal() {}, timer: (ms, cb) => { r.timers.push({ ms, cb }); } },
    system: (c) => { if (/^ping /.test(c)) { r.pings.push(c.split(' ')[5]); return 0; } if (typeof c === 'string') return dnsmasq ? 0 : 1; r.cmds.push(c.join(' ')); return 0; },
    time: () => r.now, json: JSON.parse, warn: console.error, exit: () => { throw new Error('exit'); },
    sprintf: (f, v) => (f === '%J' ? JSON.stringify(v) : v.toString(16).padStart(2, '0')),
    length: (x) => (x == null ? null : typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).length : x.length),
    push: (a, v) => (a.push(v), v), shift: (a) => a.shift(), keys: Object.keys, slice: (a, f, t) => a.slice(f, t),
    split: (s, d) => s.split(d), join: (d, a) => a.join(d), map: (a, f) => a.map(f), filter: (a, f) => a.filter((x) => f(x)),
    sort: (a, f) => a.sort(f), index: (h, n) => h.indexOf(n), trim: (s) => s.trim(), lc: (s) => s.toLowerCase(),
    ord: (s, i) => s.charCodeAt(i), hex: (s) => parseInt(s, 16), int: Math.trunc, max: Math.max,
    match: (s, re) => s.match(re), replace: (s, a, b) => s.replace(a, b), type: (v) => (Array.isArray(v) ? 'array' : typeof v)
  };
  new Function(...Object.keys(env), js)(...Object.values(env));
  r.call = (m, args = {}) => JSON.parse(JSON.stringify(r.api[m].call({ args })));
  r.sample = r.timers.find((t) => t.ms === 1000).cb;
  r.timers.length = 0;
  return r;
}
const ap = (o = {}) => ({ '.type': 'wifi-iface', mode: 'ap', ssid: 'Home', ...o });

console.log('who is online');
{
  const r = boot(), d = r.call('list').devices;
  eq('only real devices are listed', Object.keys(d).sort(), [PHONE, NAS, TV, PC]);
  eq('Wi-Fi client: network, band, counters, lease', [d[PHONE].online, d[PHONE].net, d[PHONE].band, d[PHONE].down, d[PHONE].up, d[PHONE].ip, d[PHONE].name], [true, 'Home', '5', 900, 100, '192.168.1.10', 'Phone']);
  eq('wired, alone on its port: port counters', [d[NAS].band, d[NAS].port, d[NAS].down, d[NAS].up], ['wired', 'lan1', 20, 10]);
  eq('wired behind a switch: no counters', [d[TV].port, d[TV].down, d[PC].down], ['lan2', null, null]);
  r.stations = {}; r.now += 60;
  const p = r.call('list').devices[PHONE];
  eq('gone from Wi-Fi: offline, last network kept', [p.online, p.net, p.last, p.down], [false, 'Home', r.now - 60, null]);
}
console.log('first seen');
{
  const r = boot(); r.sample();
  const t0 = r.now; r.now += 60; r.sample();
  eq('the time a device was first seen stays', r.call('list').devices[PHONE].first, t0);
  r.now += 5000000; r.sample();
  eq('the clock is set after boot: moved along', r.call('list').devices[PHONE].first, t0 + 5000000);
}
console.log('address changed on the device');
{
  const near = (ip, mac = NAS) => `${ip} dev br-lan lladdr ${mac} STALE\n`;
  const r = boot(), ip = (mac = NAS) => r.call('list').devices[mac].ip;
  r.neigh = near('192.168.1.11') + near('fe80::1');
  eq('same address as the lease: nothing is pinged', [ip(), r.pings], ['192.168.1.11', []]);
  r.neigh += near('192.168.1.50'); r.now += 10;
  eq('a second address: keep the first, ping both', [ip(), r.pings], ['192.168.1.11', ['192.168.1.11', '192.168.1.50']]);
  ip(); eq('not pinged again right away', r.pings.length, 2);
  r.neigh = '192.168.1.11 dev br-lan FAILED\n' + near('192.168.1.50'); r.now += 10;
  eq('the old one is gone: show the new one, lease or not', ip(), '192.168.1.50');
  r.neigh = ''; r.now += 10; eq('silent for a while: the new one stays', ip(), '192.168.1.50');
  r.neigh = near('192.168.1.50') + near('192.168.1.51'); r.now += 10;
  const one = ip(); r.neigh = near('192.168.1.51') + near('192.168.1.50'); eq('two that answer: no flipping', [one, ip()], ['192.168.1.50', '192.168.1.50']);
  r.files['/tmp/dhcp.leases'] = `9 ${NAS} 192.168.1.60 nas *\n`; r.neigh = near('192.168.1.60'); r.now += 10;
  eq('back to DHCP: the new lease', ip(), '192.168.1.60');
  r.neigh = near('192.168.1.70', PC); eq('no lease at all: address from the neighbour table', ip(PC), '192.168.1.70');
}
console.log('throughput history');
{
  const r = boot();
  r.sample(); r.now += 60; r.stats.eth1 = { rx_bytes: 61000, tx_bytes: 6500 }; r.sample();
  eq('bytes per second on the WAN', [r.call('history').rx, r.call('history').tx], [[null, 1000], [null, 100]]);
  r.now += 60; r.stats.eth1 = { rx_bytes: 5, tx_bytes: 5 }; r.sample();
  eq('a counter reset is a gap, not a spike', r.call('history').rx, [null, 1000, null]);
  eq('minutes limits the answer', r.call('history', { minutes: 2 }).rx, [1000, null]);
  r.now += 86400; r.sample();
  eq('a clock jump starts over', r.call('history').t.length, 1);
}
console.log('throughput with PPPoE on a VLAN');
{
  const run = (links) => {
    const r = boot();
    r.wan = { proto: 'pppoe', device: 'eth1.6', l3_device: 'pppoe-wan' };
    r.links = { 'eth1.6': { parent: 'eth1' }, ...links };
    // Offloaded traffic: only the port itself counts it.
    Object.assign(r.stats, { 'eth1.6': { rx_bytes: 0, tx_bytes: 0 }, 'pppoe-wan': { rx_bytes: 0, tx_bytes: 0 }, lan2: { rx_bytes: 0, tx_bytes: 0 } });
    r.sample(); r.now += 60; r.stats.eth1 = { rx_bytes: 61000, tx_bytes: 6500 }; r.stats['eth1.6'] = { rx_bytes: 600, tx_bytes: 60 }; r.sample();
    return r.call('history').rx[1];
  };
  eq('counted on the port below', run({}), 1000);
  eq('not when that port carries another network', run({ lan2: { parent: 'eth1' } }), 10);
}
console.log('remove');
{
  const r = boot({
    wireless: { w0: ap() },
    dhcp: { h1: { '.type': 'host', mac: PHONE.toUpperCase(), ip: '192.168.1.50', name: 'my-phone' }, h2: { '.type': 'host', mac: [PHONE, NAS], ip: '192.168.1.60' }, h3: { '.type': 'host', mac: `${TV} ${PC}` } },
    firewall: { a: { '.type': 'rule', name: 'Block: my-phone', src_mac: PHONE.toUpperCase() }, b: { '.type': 'rule', name: 'Block: nas', src_mac: NAS }, c: { '.type': 'rule', name: 'Mine', src_mac: PHONE }, d: { '.type': 'rule', name: 'Parental: my-phone', src_mac: [PHONE] } }
  });
  r.call('list');
  eq('reply', r.call('remove', { mac: PHONE.toUpperCase(), refuse: false }), { removed: true, disconnected: true });
  eq('host entries: own one deleted, shared one keeps the others', r.uci.dhcp, { h2: { '.type': 'host', mac: [NAS], ip: '192.168.1.60' }, h3: { '.type': 'host', mac: `${TV} ${PC}` } });
  eq('only this device\'s UI rules are deleted', Object.keys(r.uci.firewall), ['b', 'c']);
  eq('Wi-Fi config untouched', [r.uci.wireless, r.committed, r.timers.length], [{ w0: ap() }, ['dhcp', 'firewall'], 0]);
  eq('kicked off Wi-Fi with a short ban', r.kicks, [{ addr: PHONE, reason: 5, deauth: true, ban_time: 10000 }]);
  eq('lease gone, others kept', r.files['/tmp/dhcp.leases'], `9 ${NAS} 192.168.1.11 nas *\n9 ${TV} 192.168.1.12 * *\n`);
  eq('commands', r.cmds, ['/etc/init.d/dnsmasq stop', '/etc/init.d/dnsmasq start', '/etc/init.d/firewall reload', 'ip neigh flush to 192.168.1.10']);
  r.stations = {}; r.files['/sys/class/net/br-lan/brforward'] = '';
  eq('forgotten', PHONE in r.call('list').devices, false);
}
console.log('refuse and allow again');
{
  const before = () => ({ plain: ap(), listed: ap({ macfilter: 'allow', maclist: [PHONE, NAS] }), other: ap({ macfilter: 'allow', maclist: [NAS] }), deny: ap({ macfilter: 'deny', maclist: `${TV}` }), up: { '.type': 'wifi-iface', mode: 'sta', ssid: 'ISP' } });
  const r = boot({ wireless: before() });
  r.call('list'); r.call('remove', { mac: PHONE, refuse: true });
  const w = r.uci.wireless;
  eq('denied on open networks', [w.plain.macfilter, w.plain.maclist, w.deny.maclist], ['deny', [PHONE], [TV, PHONE]]);
  eq('taken off allow lists', [w.listed.maclist, w.other.maclist], [[NAS], [NAS]]);
  eq('uplink untouched', w.up, before().up);
  eq('no address any more', r.uci.dhcp['untangled_refused_aa0000000001'], { '.type': 'host', mac: [PHONE], ip: 'ignore', name: 'Phone', untangled_allow: ['listed'] });
  eq('blocked from the internet', Object.values(r.uci.firewall).map((s) => [s.name, s.src, s.dest, s.src_mac, s.target]), [['Block: Phone', '*', 'wan', PHONE, 'REJECT']]);
  eq('Wi-Fi reloads after the reply', [r.timers.map((t) => t.ms), r.cmds.includes('/sbin/wifi reload')], [[1000], false]);
  r.call('remove', { mac: PHONE, refuse: true });
  eq('refusing twice changes nothing more', [Object.keys(r.uci.firewall).length, w.plain.maclist, r.uci.dhcp['untangled_refused_aa0000000001'].untangled_allow], [1, [PHONE], ['listed']]);
  eq('allow', r.call('allow', { mac: PHONE }), { allowed: true });
  const back = before(); back.listed.maclist = [NAS, PHONE]; back.deny.maclist = [TV];
  eq('Wi-Fi as it was', w, back);
  eq('address and internet back', [r.uci.dhcp, r.uci.firewall], [{}, {}]);
}
console.log('own DNS server');
{
  const id = 'untangled_dns_aa0000000001', other = 'untangled_dns_aa0000000002';
  const r = boot({
    dhcp: { h: { '.type': 'host', mac: PHONE, ip: '192.168.1.10', tag: [id] }, [id]: { '.type': 'tag', dhcp_option: ['6,192.168.1.53'] }, [other]: { '.type': 'tag', dhcp_option: ['6,1.1.1.1'] } },
    firewall: { [`${id}_v4`]: { '.type': 'redirect' }, [`${id}_back`]: { '.type': 'nat' }, [`${id}_v6in`]: { '.type': 'rule', name: 'DNS: x' }, [`${other}_v4`]: { '.type': 'redirect' } }
  });
  r.call('remove', { mac: PHONE });
  eq('goes with the device, others stay', [Object.keys(r.uci.dhcp), Object.keys(r.uci.firewall)], [[other], [`${other}_v4`]]);
}
console.log('cut open connections');
{
  const r = boot();
  r.neigh = `192.168.1.10 dev br-lan lladdr ${PHONE} REACHABLE\n2001:db8::10 dev br-lan lladdr ${PHONE} STALE\nfe80::1 dev br-lan lladdr ${PHONE} STALE\n192.168.1.11 dev br-lan lladdr ${NAS} REACHABLE\n192.168.1.13 dev br-lan  FAILED\n`;
  eq('all addresses of this device, IPv4 and IPv6', [r.call('cut', { mac: PHONE.toUpperCase() }), r.cut], [{ cut: true }, ['192.168.1.10\n', '2001:db8::10\n']]);
  eq('nothing else is touched', [r.cmds, r.kicks, r.committed], [[], [], []]);
  eq('no address known', r.call('cut', { mac: PC }), { cut: false });
  r.noCt = true;
  eq('kernel without the file', r.call('cut', { mac: PHONE }), { cut: false });
  r.noCt = false; r.cut.length = 0;
  r.call('remove', { mac: PHONE, refuse: true });
  eq('a refusal cuts them too', r.cut, ['192.168.1.10\n', '2001:db8::10\n']);
}
console.log('safety');
{
  const r = boot({ dnsmasq: false });
  for (const mac of ['', 'x', 'ff:ff:ff:ff:ff:ff', '01:00:5e:00:00:01', '00:00:00:00:00:00', `${PHONE}; reboot`])
    eq(`refuses "${mac}"`, r.call('remove', { mac, refuse: true }), { error: 'invalid MAC address' });
  eq('and does nothing', [r.cmds, r.kicks, r.committed], [[], [], []]);
  r.call('remove', { mac: NAS });
  eq('no DHCP server here: dnsmasq is left alone', r.cmds.filter((c) => c.includes('dnsmasq')), []);
}
console.log(failed ? `=== ${failed} FAILED ===` : '=== ALL PASSED ===');
process.exit(failed ? 1 : 0);
