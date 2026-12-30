// usage: node lib-checks.cjs <container> <port> <bundle.cjs>   (run.sh does this)
// Drives the app's real library functions against a real OpenWRT container and
// checks the resulting router state with `docker exec`.
const { execFileSync } = require('child_process');
const C = process.argv[2], PORT = process.argv[3], BUNDLE = process.argv[4];
const BASE = 'http://127.0.0.1:' + PORT;

// Minimal browser shims the library modules touch at import time.
const realFetch = globalThis.fetch;
globalThis.fetch = (u, o) => realFetch(String(u).startsWith('/') ? BASE + u : u, o);
const store = new Map();
const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.sessionStorage = storage;
globalThis.localStorage = storage;
globalThis.document = { documentElement: { setAttribute() {} } };
globalThis.window = { addEventListener() {} };
globalThis.location = { hash: '', protocol: 'http:', hostname: '127.0.0.1' };

const L = require(require('path').resolve(BUNDLE));
const dx = (cmd) => { try { return execFileSync('docker', ['exec', C, 'sh', '-c', cmd + '; true']).toString().trim(); } catch (e) { return ('ERR ' + (e.stdout || '') + (e.stderr || '')).trim(); } };
const res = [];
const ok = (name, pass, info = '') => { res.push(!!pass); console.log((pass ? 'PASS' : 'FAIL') + '  ' + name + (info ? '  -- ' + String(info).replace(/\n/g, ' | ') : '')); };
let skipped = 0;
const skip = (name, why) => { skipped++; console.log('SKIP  ' + name + '  -- ' + why); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // ---- validate.ts (pure)
  const v = L.validate;
  ok('validate: ipv4', v.isIpv4('192.168.1.1') && !v.isIpv4('192.168.1.256') && !v.isIpv4('192.168.1') && !v.isIpv4('abc'));
  ok('validate: netmask', v.isNetmask('255.255.255.0') && v.isNetmask('255.255.252.0') && !v.isNetmask('255.0.255.0') && !v.isNetmask('0.0.0.0') && v.isNetmask('255.255.255.255'));
  ok('validate: port', v.isPortOrRange('443') && v.isPortOrRange('5000-5010') && !v.isPortOrRange('0') && !v.isPortOrRange('70000') && !v.isPortOrRange('9-3') && !v.isPortOrRange('abc'));
  ok('validate: lease/int', v.isLeaseTime('12h') && v.isLeaseTime('infinite') && !v.isLeaseTime('soon') && v.isIntIn('100', 1, 65534) && !v.isIntIn('1e3', 1, 65534));

  // ---- wanPort.ts (pure): the device that counts all internet traffic
  const wanPort = (wan, devs) => L.wanPort.wanPortOf([{ interface: 'wan', up: true, ...wan }], devs);
  const ppp = { proto: 'pppoe', device: 'eth1.6', l3_device: 'pppoe-wan' };
  const vlan = { eth1: {}, 'eth1.6': { parent: 'eth1' }, 'pppoe-wan': {} };
  const ports = [wanPort(ppp, vlan), wanPort({ proto: 'dhcp', device: 'eth1', l3_device: 'eth1' }, vlan),
    wanPort(ppp, { ...vlan, 'eth1.1': { parent: 'eth1' } }), wanPort(ppp, { ...vlan, 'br-lan': { 'bridge-members': ['eth1'] } })];
  ok('traffic: PPPoE is counted on the port below, unless that is shared', ports.join() === 'eth1,eth1,eth1.6,eth1.6', ports.join());

  await L.ubus.login('ut', 'test1234');

  // ---- Wi-Fi status over /ubus. On 25.12+ `network.wireless status` rejects
  // the session argument uhttpd adds (INVALID_ARGUMENT), so the app falls back
  // to luci-rpc; either way both seeded radios must come back.
  const wst = await L.net.wirelessStatus().catch((e) => ({ error: e.message }));
  if (!Object.keys(wst).length) {
    // The 23.05 x86 image has no wifi driver scripts: netifd reports no radios.
    console.log('SKIP  wifi status: this image reports no radios');
  } else {
    ok('wifi status: both radios reported', !!wst.radio0 && !!wst.radio1 && Array.isArray(wst.radio0.interfaces), Object.keys(wst).join(',') + (wst.error ? ' ' + wst.error : ''));
    // A router that only joins another network (wireless bridge, no access
    // point of its own) is not a Wi-Fi fault.
    dx('cp /etc/config/wireless /root/wireless.bak; uci set wireless.default_radio0.mode=sta; uci set wireless.default_radio1.mode=sta; uci commit wireless; wifi reload; sleep 4');
    await L.net.getClients();
    ok('wifi status: client-only router is not flagged', L.net.wifiDiag === '' && !L.net.wifiAbsent, L.net.wifiDiag);
    dx('cp /root/wireless.bak /etc/config/wireless; rm /root/wireless.bak; wifi reload; sleep 4');
  }

  // ---- Guest Wi-Fi: per band, own security, channel of the radio, rollback
  dx('for c in wireless network dhcp firewall; do cp /etc/config/$c /root/$c.guestbak; done');
  const guestUci = () => dx('uci show wireless | grep "\\.network=.guest" | cut -d. -f2 | while read s; do echo "$(uci -q get wireless.$s.device) $(uci -q get wireless.$s.encryption) $(uci -q get wireless.$s.hidden) $(uci -q get wireless.$s.ssid)"; done');
  await L.guest.createGuest([(await L.wireless.loadWireless())[0]]);
  let gs = await L.guest.loadGuests();
  ok('guest: created on the chosen band only', gs.guests.length === 1 && gs.guests[0].device === 'radio0' && gs.free.map((r) => r.id).join() === 'radio1' && gs.guests[0].key.length === 12, guestUci());
  await L.guest.saveGuest({ ...gs.guests[0], ssid: 'Visitors', encryption: 'sae-mixed', hidden: true, channel: '11', htmode: 'HT40' }, true);
  await L.ubus.uciConfirm(); await sleep(1500);
  ok('guest: security, hidden and channel saved, main network untouched', guestUci() === 'radio0 sae-mixed 1 Visitors' && dx('uci get wireless.radio0.channel; uci get wireless.radio0.htmode; uci get wireless.radio1.channel; uci get wireless.default_radio0.ssid; uci get wireless.default_radio0.encryption') === '11\nHT40\n36\nHome\npsk2', guestUci());
  gs = await L.guest.loadGuests();
  await L.guest.addGuestBand(gs.free[0], gs.guests[0]);
  await L.ubus.uciConfirm(); await sleep(1500);
  gs = await L.guest.loadGuests();
  ok('guest: added on the other band with the same settings', guestUci() === 'radio0 sae-mixed 1 Visitors\nradio1 sae-mixed 1 Visitors' && gs.guests[0].key === gs.guests[1].key && !gs.free.length, guestUci());
  await L.guest.saveGuest({ ...gs.guests[1], encryption: 'none', channel: '44' }, true);
  await L.ubus.uciRollback(); await sleep(2500);
  ok('guest: rollback restores security and channel', guestUci().endsWith('radio1 sae-mixed 1 Visitors') && dx('uci get wireless.radio1.channel') === '36', guestUci());
  gs = await L.guest.loadGuests();
  ok('guest: the refused change is gone from the session too', gs.guests[1].encryption === 'sae-mixed' && gs.guests[1].channel === '36', gs.guests[1].encryption + ' ' + gs.guests[1].channel);
  const onAir = () => dx('uci -q get wireless.radio0.disabled; uci -q get wireless.default_radio0.disabled; ubus call network.wireless status | jsonfilter -e "@.radio0.interfaces[*].config.ssid"').replace(/\n/g, ' ');
  const main = async (off) => { await L.wireless.saveWireless({ ...(await L.wireless.loadWireless())[0], mainOff: off }); await L.ubus.uciConfirm(); await sleep(3000); return onAir(); };
  const offAir = await main(true), backOn = await main(false);
  ok('wireless: main network off leaves the radio and the guest network on', offAir === '0 1 Visitors' && backOn === '0 0 Home Visitors', offAir + ' | ' + backOn);
  dx('for c in wireless network dhcp firewall; do mv /root/$c.guestbak /etc/config/$c; done; /etc/init.d/network reload; /etc/init.d/firewall reload; sleep 4');

  // ---- Extend Wi-Fi: join on the radio that heard the network, wwan in wan zone, rollback window
  const before = dx('uci show wireless | grep -c "mode=.sta."; uci get firewall.@zone[1].network');
  const net = { ssid: 'Upstairs 5G', signal: 4, locked: true, bssid: 'aa:bb:cc:00:11:22', radio: 'radio1', bandLabel: '5 GHz', encryption: 'sae-mixed' };
  let shortKey = '';
  try { await L.repeater.joinNetwork(net, 'short'); } catch (e) { shortKey = e.message; }
  ok('extend: short password refused before anything is staged', /8 characters/.test(shortKey) && dx('uci show wireless | grep -c "mode=.sta."') === before.split('\n')[0], shortKey);
  await L.repeater.joinNetwork(net, 'upstairs-secret');
  await sleep(2500);
  const sta = dx('uci show wireless | grep -E "wifi-iface\\[" | sort | tr "\\n" " "; echo; uci get firewall.@zone[1].network; uci get network.wwan.proto');
  ok('extend: client iface on radio1 with announced encryption, wwan=dhcp in wan zone', /device='radio1'/.test(sta) && /encryption='sae-mixed'/.test(sta) && /network='wwan'/.test(sta) && /\bwwan\b/.test(sta.split('\n')[1]) && /dhcp/.test(sta), sta);
  // do not confirm -> explicit rollback restores the previous config
  await L.ubus.uciRollback();
  await sleep(3000);
  const rolled = dx('uci show wireless | grep -c "mode=.sta."; uci get firewall.@zone[1].network; uci -q get network.wwan.proto || echo none');
  ok('extend: rollback restores wireless, zone and network', rolled === before + '\nnone', rolled);
  // and the keep path
  await L.repeater.joinNetwork(net, 'upstairs-secret');
  await L.ubus.uciConfirm();
  await sleep(1500);
  await L.repeater.joinNetwork({ ...net, ssid: 'Other', radio: 'radio0', encryption: 'psk2' }, 'other-secret-1');
  await L.ubus.uciConfirm();
  await sleep(1500);
  const again = dx('uci show wireless | grep -c "mode=.sta."; uci show wireless | grep -E "\\.ssid=.Other.|device=.radio0." | wc -l; uci get firewall.@zone[1].network');
  ok('extend: re-join reuses the one client iface and moves it to the other radio', again.split('\n')[0] === '1' && /wwan/.test(again) && (again.match(/wwan/g) || []).length === 1, again);

  // ---- WireGuard client: zone membership + full removal
  const conf = '[Interface]\nPrivateKey = cOFA+3p5IjkzIjkzIjkzIjkzIjkzIjkzIjkzIjkzIjk=\nAddress = 10.8.0.2/32, fd00::2/128\nDNS = 1.1.1.1\n\n[Peer]\nPublicKey = 6jV2UEdzKtF5qK9Wn0aQm0aQm0aQm0aQm0aQm0aQm0a=\nEndpoint = [2001:db8::1]:51820\nAllowedIPs = 0.0.0.0/0, ::/0\n';
  await L.vpn.addWgClient('My Provider', conf);
  await sleep(2500);
  const wg = dx('uci get network.vpnc_my_provide.proto; uci show network | grep -E "endpoint_host|endpoint_port|allowed_ips" | tr "\\n" " "; echo; uci get firewall.@zone[1].network; fw4 check 2>&1 | tail -1');
  ok('wg client: iface + IPv6 endpoint parsed + in wan zone, ruleset valid', /^wireguard/.test(wg) && /endpoint_host='2001:db8::1'/.test(wg) && /endpoint_port='51820'/.test(wg) && /vpnc_my_provide\b/.test(wg.split('\n')[2]) && /passes/.test(wg), wg);
  const st = await L.vpn.loadVpn();
  const cl = st.wg.find((w) => w.role === 'client');
  await L.vpn.deleteWgClient(cl.id);
  await sleep(2500);
  const wgGone = dx('uci show network | grep -c "vpnc_my_provide"; uci get firewall.@zone[1].network');
  ok('wg client: removal deletes iface, peer and zone entry', wgGone.split('\n')[0] === '0' && !/vpnc/.test(wgGone), wgGone);

  // ---- Dual WAN: metrics on both network interfaces
  await L.dualwan.saveDualWan('failover', 'wan', 'wanb');
  await sleep(3000);
  const dw = dx('uci get network.wan.metric; uci get network.wanb.metric; uci show mwan3 | grep -E "metric|use_member|=interface" | tr "\\n" " "; echo; mwan3 interfaces 2>&1 | grep -E "interface (wan|wanb) " | tr "\\n" " "; logread | grep -ci "mwan3.*no metric\\|metric.*not\\|missing metric" ');
  ok('dual wan: distinct route metrics written, mwan3 tracks both', /^10\n20/.test(dw) && /interface wan /.test(dw) && /interface wanb /.test(dw), dw);
  dx('uci set network.wan.metric=5; uci set network.wanb.metric=7; uci commit network');
  await L.dualwan.saveDualWan('balance', 'wan', 'wanb');
  await sleep(2000);
  ok('dual wan: existing distinct metrics are kept', dx('uci get network.wan.metric; uci get network.wanb.metric') === '5\n7');

  // ---- IPv6 relay: both halves, and clean switch back
  let c6 = await L.ipv6.loadIpv6();
  await L.ipv6.saveIpv6({ ...c6, lanMode: 'relay' });
  await sleep(2000);
  const r6 = dx('uci show dhcp.lan | grep -E "\\.(ra|dhcpv6|ndp)=" | tr "\\n" " "; echo; uci show dhcp.wan6 | grep -E "\\.(ra|dhcpv6|ndp|master|interface|ignore)=" | tr "\\n" " "');
  ok('ipv6 relay: lan relays (ra/dhcpv6/ndp) and wan6 is master', (r6.split('\n')[0].match(/relay/g) || []).length === 3 && /master='1'/.test(r6) && (r6.split('\n')[1].match(/relay/g) || []).length === 3, r6);
  c6 = await L.ipv6.loadIpv6();
  await L.ipv6.saveIpv6({ ...c6, lanMode: 'server', dns: ['2606:4700:4700::1111'] });
  await sleep(2000);
  const s6 = dx('uci show dhcp.lan | grep -E "\\.(ra|dhcpv6|ndp|dns)=" | tr "\\n" " "; echo; uci show dhcp.wan6 | grep -cE "\\.(ra|dhcpv6|ndp|master)="');
  ok('ipv6 server: relay leftovers removed', /ra='server'/.test(s6) && !/ndp/.test(s6) && s6.split('\n')[1] === '0', s6);

  // ---- Static routes, IPv4 and IPv6
  const R = L.routes, blank = { id: '', gateway: '', iface: 'lan', metric: '', enabled: true, extra: [], active: null };
  const why = (r, others = []) => R.routeProblem({ ...blank, ...r }, others);
  ok('routes: input checks', !why({ target: '10.9.0.0/16', gateway: '192.168.1.2' }) && !why({ target: '10.9.0.7' }) && !why({ target: 'fd00:9::/64', gateway: 'fe80::1' })
    && /10\.9\.0\.0\/16/.test(why({ target: '10.9.1.0/16' })) && why({ target: '10.9.0.0/33' }) && why({ target: 'fd00::1::2/64' }) && why({ target: 'x' }) && /IPv4/.test(why({ target: '10.9.0.0/16', gateway: 'fe80::1' }))
    && /already/.test(why({ target: 'FD00:9:0::/64' }, [{ ...blank, id: 'a', target: 'fd00:9::/64' }])) && !why({ target: '10.9.0.0/16', metric: '5' }, [{ ...blank, id: 'a', target: '10.9.0.0/16' }]));
  // As LuCI or an older config may have left it: target + netmask, and options this screen does not manage.
  dx('uci add network route; uci set network.@route[-1].interface=lan; uci set network.@route[-1].target=10.77.0.0; uci set network.@route[-1].netmask=255.255.0.0; uci set network.@route[-1].gateway=192.168.1.2; uci set network.@route[-1].mtu=1400; uci commit network; /etc/init.d/network reload; sleep 3');
  const kernel = () => dx('ip route show | grep -E "^10\\.(77|78)"; ip -6 route show | grep "^fd00:78"').replace(/ +/g, ' ');
  const list = async () => (await R.loadRoutes()).routes, keep = async () => { await L.ubus.uciConfirm(); await sleep(3000); };
  let rt = (await list())[0];
  ok('routes: existing route is read', rt.target === '10.77.0.0/16' && rt.gateway === '192.168.1.2' && rt.active === true && rt.extra.join() === 'mtu 1400', JSON.stringify(rt) + ' ' + kernel());
  await R.saveRoute({ ...rt, gateway: '192.168.1.3', metric: '7' }, rt); await keep();
  ok('routes: changed, other options kept', /10\.77\.0\.0\/16 via 192\.168\.1\.3 .*metric 7/.test(kernel()) && dx('uci show network | grep -E "route.*(mtu|netmask)"') === "network.@route[0].mtu='1400'", kernel());
  await R.saveRoute({ ...blank, target: '10.78.0.0/24', gateway: '192.168.1.4' }); await keep();
  await R.saveRoute({ ...blank, target: 'fd00:78::/64' }); await keep();
  ok('routes: IPv4 and IPv6 added', /10\.78\.0\.0\/24 via 192\.168\.1\.4/.test(kernel()) && /fd00:78::\/64 dev br-lan/.test(kernel()) && (await list()).length === 3 && (await list()).every((r) => r.active), kernel());
  rt = (await list())[0];
  await R.saveRoute({ ...rt, enabled: false }, rt); await keep();
  ok('routes: turned off but not removed', !/10\.77/.test(kernel()) && (await list())[0].enabled === false && (await list())[0].active === false, kernel());
  await R.deleteRoute((await list())[1].id); await L.ubus.uciRollback(); await sleep(3000);
  ok('routes: a refused removal comes back', /10\.78/.test(kernel()) && (await list()).length === 3, kernel());
  for (let n = 3; n; n--) { await R.deleteRoute((await list())[0].id); await L.ubus.uciConfirm(); }
  await sleep(3000);
  ok('routes: removed', kernel() === '' && dx('uci show network | grep -c "=route"') === '0', kernel());

  // ---- DHCP per network
  const lan = await L.lan.loadLan(), D = L.dhcp;
  dx("uci -q delete dhcp.lan.dhcp_option; uci add_list dhcp.lan.dhcp_option='42,192.168.1.1'; uci add_list dhcp.lan.dhcp_option='tag:tv,66,192.168.1.9'; uci commit dhcp");
  const dconf = () => dx('cat /var/etc/dnsmasq.conf.* | grep -E "dhcp-(range|option)"'), dopt = () => dx('uci -q get dhcp.lan.dhcp_option');
  const nets = async () => (await D.loadDhcp()), dnet = async (n = 'lan') => (await nets()).find((x) => x.name === n);
  const keepDhcp = async (c, o) => { const r = await D.saveDhcp(c, o); await L.ubus.uciConfirm(); await sleep(2000); return r; };
  // The same dnsmasq process for 3 seconds; a slow machine restarts it more than once.
  const dnsmasqBack = async () => {
    const pid = () => dx(`ubus call service list '{"name":"dnsmasq"}' | sed -n 's/.*"pid": \\([0-9]*\\).*/\\1/p'`);
    for (let n = 0, same = 0, last = ''; n < 30; n++) {
      const now = pid();
      same = now && now === last ? same + 1 : 0; last = now;
      if (same === 3) return true;
      await sleep(1000);
    }
    return false;
  };
  let dl = await dnet();
  ok('dhcp: only inside networks, options read', (await nets())[0].name === 'lan' && !(await nets()).some((x) => /^wan|loopback/.test(x.name)) && dl.ntp === '192.168.1.1' && dl.custom.length === 1 && dl.enabled, (await nets()).map((x) => x.name).join());
  const bad = (x) => D.dhcpProblem({ ...dl, ...x }, dl);
  ok('dhcp: input checks', !bad({}) && bad({ start: '200', limit: '100' }) && bad({ gateway: '10.0.0.1' }) && bad({ dns: '1.1.1' }) && bad({ domain: 'a b' }) && bad({ leasetime: 'x' }) && bad({ custom: [{ code: '300', value: 'x' }] }) && /Gateway/.test(bad({ custom: [{ code: '3', value: '1.1.1.1' }] })) && !bad({ custom: [{ code: '66', value: 'boot' }] })
    && JSON.stringify(D.dhcpRange({ ...dl, start: '100', limit: '150' })) === '{"first":"192.168.1.100","last":"192.168.1.249"}');
  await keepDhcp({ ...dl, start: '50', limit: '20', leasetime: '30m', dns: '192.168.1.53, 9.9.9.9', gateway: '192.168.1.2', domain: 'home.lan', knownOnly: true, custom: [...dl.custom, { code: '66', value: 'boot.lan' }] }, dl);
  ok('dhcp: range, options and known devices only reach dnsmasq', dopt() === '3,192.168.1.2 6,192.168.1.53,9.9.9.9 15,home.lan 42,192.168.1.1 tag:tv,66,192.168.1.9 66,boot.lan' && /192\.168\.1\.50,static,255\.255\.255\.0,30m/.test(dconf()) && /lan,66,boot\.lan/.test(dconf()), dopt() + ' ' + dconf());
  dl = await dnet();
  const saved = dx('uci show dhcp.lan');
  ok('dhcp: an option dnsmasq refuses is undone at once', (await D.saveDhcp({ ...dl, custom: [{ code: '28', value: 'abc' }] }, dl)) === false && await dnsmasqBack() && dx('uci show dhcp.lan') === saved, dx('uci show dhcp.lan'));
  dl = await dnet();
  await keepDhcp({ ...dl, enabled: false, start: 'x' }, dl);
  const off = dx('uci get dhcp.lan.dhcpv4; uci get dhcp.lan.start; uci -q get dhcp.lan.ignore') + ' ' + dconf();
  dl = await dnet();
  ok('dhcp: off for IPv4 only, other settings kept', /^disabled\n50 /.test(off) && !/set:lan,/.test(off.replace(/dhcp-option.*/g, '')) && !dl.enabled, off);
  await keepDhcp({ ...dl, enabled: true, start: '100', limit: '150', leasetime: '12h', dns: '', gateway: '', domain: '', knownOnly: false, custom: [] }, dl);
  ok('dhcp: on again, back to the router keeps the other option', dopt() === '42,192.168.1.1' && /192\.168\.1\.100,192\.168\.1\.249,255\.255\.255\.0,12h/.test(dconf()), dopt() + ' ' + dconf());
  // A network without a dhcp section, and a lease that becomes a fixed address.
  dx("uci set network.iot=interface; uci set network.iot.proto=static; uci set network.iot.device=br-iot; uci set network.iot.ipaddr=192.168.7.1; uci set network.iot.netmask=255.255.255.0; uci set network.briot=device; uci set network.briot.type=bridge; uci set network.briot.name=br-iot; uci set network.briot.bridge_empty=1; uci commit network; /etc/init.d/network reload; sleep 3");
  const iot = await dnet('iot');
  await keepDhcp({ ...iot, enabled: true, limit: '10' }, iot);
  ok('dhcp: first use on another network', iot.enabled === false && iot.id === '' && /192\.168\.7\.100,192\.168\.7\.109/.test(dconf()) && (await dnet('iot')).enabled, dconf());
  dx('/etc/init.d/dnsmasq stop; echo "$(($(date +%s)+3600)) 02:00:00:00:00:31 192.168.1.131 camera *" >> /tmp/dhcp.leases; /etc/init.d/dnsmasq start; sleep 2');
  const cam = async () => (await D.loadAddresses()).find((a) => a.mac === '02:00:00:00:00:31');
  const c1 = await cam();
  await L.devices.reserveIp(c1.mac, c1.ip, c1.name, c1.hostId, c1.dns); await sleep(1500);
  const c2 = await cam();
  await L.devices.removeReservation(c2.mac, c2.hostId); await sleep(1500);
  ok('dhcp: lease listed, made fixed and back', !c1.fixed && c1.name === 'camera' && c1.expires > 3000 && c2.fixed && c2.ip === '192.168.1.131' && c2.leaseIp === c2.ip && !(await cam()).fixed, JSON.stringify([c1, c2]));

  // ---- Networks next to lan, with their own ports (dummy devices stand in for the ports)
  const N = L.networks;
  dx('for p in tp1 tp2 tp3; do ip link add $p type dummy; uci add_list network.@device[0].ports=$p; done; uci commit network; /etc/init.d/network reload; sleep 4; for c in network dhcp firewall; do cp /etc/config/$c /root/$c.netbak; done');
  const onBridge = (n) => dx(`ls /sys/class/net/br-${n}/brif 2>/dev/null | grep tp | tr '\\n' ' '`).trim();
  const zoneRules = (n) => dx(`nft list chain inet fw4 ${n} 2>&1`);
  // What the running firewall still says about a network. A reload empties the
  // chains of a removed zone but leaves them there; without rules they do nothing.
  const inNft = (n) => dx('nft list ruleset 2>/dev/null').split('\n').filter((l) => l.includes(n));
  const nftRules = (n) => inNft(n).filter((l) => !/^\s*chain \S+ \{$/.test(l));
  const show = () => dx('for c in network dhcp firewall; do uci show $c; done');
  const netNow = async (n) => (await N.loadNetworks()).nets.find((x) => x.name === n);
  const settled = async (test) => { for (let i = 0; i < 15 && !(await test()); i++) await sleep(1000); await sleep(1500); };
  const clean = show();
  let ns = await N.loadNetworks();
  const nf = { name: 'iptv', ipaddr: N.freeAddress(ns), netmask: '255.255.255.0', dhcp: true, ports: ['tp2'], internet: true, fromMain: false, toMain: false, separate: false };
  ok('networks: lan and its ports are read', !ns.locked && ns.nets[0].name === 'lan' && ns.nets[0].ports.join() === 'tp1,tp2,tp3' && ns.mainZone === 'lan' && ns.wanZone === 'wan' && !ns.nets.some((x) => /^wan/.test(x.name)), JSON.stringify([ns.locked, ns.ports, ns.nets.map((x) => x.name)]));
  const nbad = (x) => N.networkProblem(ns, { ...nf, ...x });
  ok('networks: input checks', !nbad({}) && nbad({ name: 'lan' }) && nbad({ name: 'iot' }) && nbad({ name: 'Te lang voor dit' }) && /used by lan/.test(nbad({ ipaddr: '192.168.1.129', netmask: '255.255.255.128' })) && /used by wan/.test(nbad({ ipaddr: ns.elsewhere.find((x) => x.name === 'wan').ipaddr }))
    && nbad({ ipaddr: '192.168.20.0' }) && nbad({ ipaddr: '192.168.20.255' }) && /at least one port/.test(nbad({ ports: ['tp1', 'tp2', 'tp3'] })) && N.portsProblem(ns, { tp1: 'iot', tp2: 'iot', tp3: 'iot' }) && !N.portsProblem(ns, { tp1: 'iot' }));
  await N.createNetwork(ns, nf); await L.ubus.uciConfirm();
  await settled(() => onBridge('iptv') === 'tp2' && /accept_to_wan/.test(zoneRules('forward_iptv')) && /192\.168\.20\.100/.test(dconf()));
  const live1 = [onBridge('iptv'), onBridge('lan'), dx('ip -4 addr show br-iptv | grep -o "inet [^ ]*"')].join('; ');
  ok('networks: created with its port, address and DHCP', live1 === 'tp2; tp1 tp3; inet 192.168.20.1/24' && /192\.168\.20\.100,192\.168\.20\.249/.test(dconf()), live1 + ' ' + dconf());
  ok('networks: internet only, nothing to or from lan', /accept_to_wan/.test(zoneRules('forward_iptv')) && !/accept_to_lan/.test(zoneRules('forward_iptv')) && !/accept_to_iptv/.test(zoneRules('forward_lan')) && /reject/.test(zoneRules('forward_iptv')), zoneRules('forward_iptv'));
  ok('networks: the router answers DHCP and DNS there, nothing else', /udp dport 67 .*accept/.test(zoneRules('input_iptv')) && /dport 53 .*accept/.test(zoneRules('input_iptv')) && /reject_from_iptv/.test(zoneRules('input_iptv')) && (zoneRules('input_iptv').match(/dport/g) || []).length === 2 + (zoneRules('input_iptv').match(/dport 53/g) || []).length - 1, zoneRules('input_iptv'));
  let tv = await netNow('iptv');
  ok('networks: read back as chosen', tv.internet && !tv.fromMain && !tv.toMain && tv.ports.join() === 'tp2' && !!tv.dhcp && !tv.shares.length, JSON.stringify(tv));
  await N.updateNetwork(await N.loadNetworks(), tv, { ...nf, ipaddr: '192.168.21.1', internet: false, fromMain: true }); await L.ubus.uciConfirm();
  await settled(() => /accept_to_iptv/.test(zoneRules('forward_lan')) && /192\.168\.21\.100/.test(dconf()));
  ok('networks: address and access changed', dx('ip -4 addr show br-iptv | grep -o "inet [^ ]*"') === 'inet 192.168.21.1/24' && /accept_to_iptv/.test(zoneRules('forward_lan')) && !/accept_to_wan/.test(zoneRules('forward_iptv')) && /192\.168\.21\.100/.test(dconf()), zoneRules('forward_iptv') + dconf());
  const saved1 = show();
  await N.movePorts(await N.loadNetworks(), { tp3: 'iptv' });
  await settled(() => onBridge('iptv') === 'tp2 tp3');
  const trial = onBridge('iptv') + '; ' + onBridge('lan');
  await L.ubus.uciRollback();
  await settled(() => onBridge('iptv') === 'tp2');
  ok('networks: a refused port change comes back', trial === 'tp2 tp3; tp1' && onBridge('iptv') === 'tp2' && onBridge('lan') === 'tp1 tp3' && show() === saved1, trial + ' -> ' + onBridge('iptv') + '; ' + onBridge('lan'));
  await N.movePorts(await N.loadNetworks(), { tp2: 'lan' }); await L.ubus.uciConfirm();
  await settled(() => onBridge('iptv') === '');
  ok('networks: without ports it stays up', onBridge('lan') === 'tp1 tp2 tp3' && dx('ip -4 addr show br-iptv | grep -c "inet "') === '1' && (await netNow('iptv')).ports.length === 0, onBridge('lan'));
  await N.movePorts(await N.loadNetworks(), { tp2: 'iptv' }); await L.ubus.uciConfirm();
  await N.removeNetwork(await N.loadNetworks(), await netNow('iptv')); await L.ubus.uciConfirm();
  await settled(() => onBridge('lan') === 'tp1 tp2 tp3' && !nftRules('iptv').length);
  ok('networks: removed, nothing left behind', show() === clean && onBridge('lan') === 'tp1 tp2 tp3' && !nftRules('iptv').length && !/iptv/.test(dx('ls /sys/class/net')),
    JSON.stringify({ same: show() === clean, lan: onBridge('lan'), devices: dx('ls /sys/class/net | grep iptv'), rules: nftRules('iptv'), nft: inNft('iptv') }));
  // As made in LuCI: straight on a port, in the zone of lan.
  dx("uci del_list network.@device[0].ports=tp1; uci set network.cam=interface; uci set network.cam.proto=static; uci set network.cam.device=tp1; uci set network.cam.ipaddr=192.168.40.1/24; uci commit network; uci add_list firewall.@zone[0].network=cam; uci commit firewall; /etc/init.d/network reload; /etc/init.d/firewall reload; sleep 3");
  let camNet = await netNow('cam');
  const asMade = camNet.ports.join() === 'tp1' && camNet.shares.includes('lan') && camNet.toMain;
  await N.movePorts(await N.loadNetworks(), { tp3: 'cam' }); await L.ubus.uciConfirm();
  await N.updateNetwork(await N.loadNetworks(), await netNow('cam'), { ...nf, name: 'cam', ipaddr: '192.168.40.1', separate: true }); await L.ubus.uciConfirm();
  await settled(() => onBridge('cam') === 'tp1 tp3' && /accept_to_wan/.test(zoneRules('forward_cam')));
  camNet = await netNow('cam');
  ok('networks: one made in LuCI gets a bridge and its own zone', asMade && onBridge('cam') === 'tp1 tp3' && camNet.zone === 'cam' && !camNet.toMain && !/cam/.test(dx('uci get firewall.@zone[0].network')) && !/accept_to_lan/.test(zoneRules('forward_cam')), JSON.stringify(camNet) + ' ' + zoneRules('forward_cam'));
  dx('uci add network bridge-vlan; uci commit network');
  ok('networks: ports divided with VLANs are left alone', (await N.loadNetworks()).locked === 'vlan');
  dx('for c in network dhcp firewall; do mv /root/$c.netbak /etc/config/$c; done; for p in tp1 tp2 tp3; do uci del_list network.@device[0].ports=$p; done; uci commit network; /etc/init.d/network reload; /etc/init.d/firewall reload; /etc/init.d/dnsmasq restart; sleep 4; for p in tp1 tp2 tp3; do ip link del $p; done');

  // ---- DNS servers of the router itself, on the WAN
  dx("uci -q delete network.wan.peerdns; uci -q delete network.wan.dns; uci add_list network.wan.dns=1.1.1.1; uci -q get network.wan6 || uci set network.wan6=interface; uci set network.wan6.proto=dhcpv6; uci -q delete network.wan6.peerdns; uci commit network");
  const w1 = await L.wan.loadWan();
  await L.wan.saveWan({ ...w1, dns: '9.9.9.9 2620:fe::fe' });
  await L.ubus.uciConfirm();
  await sleep(4000);
  const wdns = dx('uci get network.wan.dns; uci get network.wan6.peerdns; grep nameserver /tmp/resolv.conf.d/resolv.conf.auto');
  ok('wan dns: static keeps its servers, primary and secondary in order, none of the ISP over IPv6', w1.proto === 'static' && !w1.peerdns && w1.dns === '1.1.1.1' && wdns === '9.9.9.9 2620:fe::fe\n0\nnameserver 9.9.9.9\nnameserver 2620:fe::fe', wdns);

  // ---- Devices: a taken address is reported, a block sits before the zone rules
  const [M1, M2] = ['02:00:00:00:00:11', '02:00:00:00:00:12'];
  await L.devices.reserveIp(M1, '192.168.1.71', 'printer', null);
  const taken = [await L.devices.ipTakenBy(M2, '192.168.1.71'), await L.devices.ipTakenBy(M1, '192.168.1.71'), await L.devices.ipTakenBy(M2, '192.168.1.72'), await L.devices.ipTakenBy(M2, lan.ipaddr)];
  ok('devices: address in use is named, own and free ones pass', /fixed IP of printer/.test(taken[0]) && taken[1] === '' && taken[2] === '' && /router itself/.test(taken[3]), taken.join(' / '));
  const own = async () => (await L.devices.loadDevices()).find((r) => r.mac === M1);
  await L.devices.reserveIp(M1, '192.168.1.71', 'printer', (await own()).reserveId, '192.168.1.53');
  await sleep(1500);
  const dnsOn = dx('grep -hE "dhcp-(host|option)" /var/etc/dnsmasq.conf.* | grep untangled_dns; nft list ruleset | grep "DNS: printer"; fw4 check 2>&1 | tail -1');
  ok('devices: own DNS server in dnsmasq and fw4', (await own()).dns === '192.168.1.53' && /set:untangled_dns_/.test(dnsOn) && /tag:untangled_dns_\w+,6,192\.168\.1\.53/.test(dnsOn) && /dnat ip to 192\.168\.1\.53:53/.test(dnsOn) && /masquerade/.test(dnsOn) && /ipv6 udp dport 53/.test(dnsOn) && /passes/.test(dnsOn), dnsOn);
  await L.devices.reserveIp(M1, '192.168.1.71', 'printer', (await own()).reserveId, '192.168.1.53 9.9.9.9');
  await sleep(1500);
  const dns2 = dx('grep -h "dhcp-option=tag:untangled_dns" /var/etc/dnsmasq.conf.*; nft list ruleset | grep "dnat.*DNS: printer"');
  const two = (await own()).dns;
  await L.devices.reserveIp(M1, '192.168.1.71', 'printer', (await own()).reserveId, '192.168.1.53');
  await sleep(1500);
  ok('devices: secondary DNS server handed out and not redirected, gone again after', two === '192.168.1.53 9.9.9.9' && /,6,192\.168\.1\.53,9\.9\.9\.9/.test(dns2) && /ip daddr != 9\.9\.9\.9.*dnat ip to 192\.168\.1\.53:53/.test(dns2) && !/9\.9\.9\.9/.test(dx('uci show firewall; nft list ruleset; uci show dhcp | grep untangled_dns')), dns2);
  await L.devices.reserveIp(M1, '192.168.1.71', 'printer', (await own()).reserveId, '');
  await sleep(1500);
  ok('devices: own DNS server removed without a trace', (await own()).reservedIp === '192.168.1.71' && dx('uci show | grep -c untangled_dns') === '0' && dx('nft list ruleset | grep -c "DNS: printer"') === '0');
  // rpcd calls a save without a difference NO_DATA; that is no error.
  const same = await L.devices.reserveIp(M1, '192.168.1.71', 'printer', (await own()).reserveId).then(async () => L.devices.renameDevice(M1, 'printer', (await own()).reserveId)).then(() => '', (e) => e.message);
  ok('devices: saving a fixed IP or name without a change is no error', same === '', same);
  dx("uci set dhcp.laptop=host; uci set dhcp.laptop.name=laptop; uci add_list dhcp.laptop.mac=02:00:00:00:00:21; uci add_list dhcp.laptop.mac=02:00:00:00:00:22; uci set dhcp.laptop.ip=192.168.1.81; uci commit dhcp");
  await L.devices.reserveIp('02:00:00:00:00:21', '192.168.1.82', 'laptop', 'laptop');
  const macs = dx('uci get dhcp.laptop.mac; uci get dhcp.laptop.ip');
  ok('devices: an entry with two MAC addresses keeps both', macs === '02:00:00:00:00:21 02:00:00:00:00:22\n192.168.1.82', macs);
  dx('uci delete dhcp.laptop; uci commit dhcp');
  await L.devices.setBlocked(M1, 'printer', true, null);
  await sleep(1500);
  const chain = dx('nft list chain inet fw4 forward').split('\n');
  const at = chain.findIndex((l) => /Block: printer/.test(l)), zone = chain.findIndex((l) => /jump forward_/.test(l));
  await L.devices.setBlocked(M1, 'printer', false, null);
  await sleep(1500);
  ok('devices: block rule comes before the zone rules, unblock removes it', at > 0 && (zone < 0 || at < zone) && dx('nft list ruleset | grep -c "Block: printer"') === '0', chain[at]);

  // ---- Bandwidth limits
  const FILE = '/etc/nftables.d/90-untangled-limits.nft';
  const limitRules = () => dx('nft list chain inet fw4 untangled_limits 2>&1');
  await L.limits.saveLimit({ kind: 'device', id: M1, dev: '', down: 20, up: 0.5 });
  await L.limits.saveLimit({ kind: 'network', id: 'lan', dev: 'br-lan', down: 50, up: 0 });
  const lim = await L.limits.loadLimits(), nft = limitRules();
  ok('limits: both stored and read back', lim.limits.length === 2 && lim.limits.some((l) => l.id === M1 && l.down === 20 && l.up === 0.5) && lim.networks.some((n) => n.name === 'lan') && !lim.networks.some((n) => /^wan|loopback/.test(n.name)), JSON.stringify(lim));
  ok('limits: loaded by fw4', /ether saddr 02:00:00:00:00:11 limit rate over 62500 bytes/.test(nft) && /oifname "br-lan" limit rate over 6250000 bytes/.test(nft) && /ip6 daddr @untangled_020000000011_6 jump/.test(nft) && !/iifname/.test(nft), nft);
  const fileBefore = dx('md5sum ' + FILE);
  let refused = '';
  await L.limits.saveLimit({ kind: 'network', id: 'x', dev: 'a" accept #', down: 1, up: 0 }).catch((e) => (refused = e.message));
  ok('limits: a value that does not belong in the file is refused', /Invalid/.test(refused) && dx('md5sum ' + FILE) === fileBefore, refused);
  dx('echo "broken rule here" > /etc/nftables.d/95-test.nft'); refused = '';
  await L.limits.saveLimit({ kind: 'device', id: M1, dev: '', down: 5, up: 0 }).catch((e) => (refused = e.message));
  ok('limits: undone when fw4 rejects the rules', /nothing was changed/.test(refused) && dx('md5sum ' + FILE) === fileBefore, refused);
  dx('rm /etc/nftables.d/95-test.nft');
  await L.limits.saveLimit({ kind: 'device', id: M1, dev: '', down: 0, up: 0 });
  await L.limits.saveLimit({ kind: 'network', id: 'lan', dev: 'br-lan', down: 0, up: 0 });
  // fw4 empties its table on a reload, so names stay behind without rules.
  ok('limits: removed, no rule left', (await L.limits.loadLimits()).limits.length === 0 && dx('nft list ruleset | grep -cE "limit rate over|@untangled_"') === '0' && /passes/.test(dx('fw4 check 2>&1')));

  // ---- Attended sysupgrade: what is asked for, and what survives
  const A = L.attended;
  ok('upgrade: only newer releases, own series first', A.newerReleases(['25.12.7', '24.10.8'], '24.10.7').join() === '24.10.8,25.12.7' && !A.newerReleases(['25.12.7', '24.10.8'], '25.12.7').length
    && A.newerReleases(['25.12.10', '24.10.8'], '25.12.9').join() === '25.12.10' && A.newerReleases(['25.12.0'], '25.12.0-rc2').length === 1);
  ok('upgrade: own packages left out, what it needs asked for, renames applied', A.packagesToRequest(['tl-router-ui-full', 'nano'], ['nano', 'tl-router-ui', 'cgi-io', 'ucode-mod-uloop']).join() === 'cgi-io,nano,ucode-mod-uloop'
    && A.packagesToRequest(['nano'], ['nano', 'cgi-io']).join() === 'nano' && A.applyPackageChanges(['auc', 'nano', 'gone'], [{ source: 'auc', target: 'owut', revision: 5 }, { source: 'gone', revision: 5 }, { source: 'nano', target: 'x', revision: 9 }], 6).join() === 'owut,nano');
  const imgs = ['combined', 'combined-efi'].flatMap((type) => ['ext4', 'squashfs'].map((filesystem) => ({ type, filesystem })));
  const efiImg = A.selectImage(imgs, { target: 'x86/64', filesystem: 'squashfs', efi: true });
  ok('upgrade: image fits the way the router starts', efiImg.type === 'combined-efi' && efiImg.filesystem === 'squashfs' && !A.selectImage(imgs, { target: 'x86/64', filesystem: 'ubifs', efi: false }));
  await L.firmware.setKeepSelf(L.firmware.UPGRADE_KEEP);
  dx('/etc/init.d/tl-router-ui-devices enable; mkdir -p /www/tl-router-ui/assets; touch /www/tl-router-ui/assets/a.js; sysupgrade -b /tmp/keep-test.tgz');
  const inBackup = () => dx('tar tzf /tmp/keep-test.tgz | grep -c tl-router-ui/assets/a.js; tar tzf /tmp/keep-test.tgz | grep -E "acl.d/untangled.json|sbin/tl-router-ui-devices|init.d/tl-router-ui-devices|rc.d/S96tl-router-ui" | wc -l').replace(/\s+/g, ' ');
  const kept = inBackup();
  await L.firmware.setKeepSelf('');
  dx('sysupgrade -b /tmp/keep-test.tgz');
  ok('upgrade: TL Router UI goes along, and not in an ordinary backup', kept === '1 4' && inBackup() === '0 0', kept + ' / ' + inBackup());
  dx('rm -f /tmp/keep-test.tgz /www/tl-router-ui/assets/a.js');

  // ---- USB / SMB with samba4 as the installed server
  const u = await L.usb.loadUsb();
  ok('usb: only the real mount is listed', u.mounts.length === 1 && u.mounts[0].mountpoint === '/mnt/usb', JSON.stringify(u.mounts.map((m) => m.mountpoint)));
  ok('usb: shareablePath', L.usb.shareablePath('/mnt/usb/media', u.mounts) && !L.usb.shareablePath('/overlay', u.mounts) && !L.usb.shareablePath('/mnt/usb/../../etc', u.mounts) && !L.usb.shareablePath('/mnt', u.mounts));
  // Not every release has samba4-server in its feed (25.12.7 does not).
  if (dx('[ -x /etc/init.d/samba4 ] && echo yes') !== 'yes') {
    skip('usb: samba4 sharing', 'samba4-server is not installed on this router');
  } else {
    ok('usb: detects samba4', u.smb.installed && u.smb.server === 'samba4', JSON.stringify(u.smb));
    await L.usb.setSmb(true, '/mnt/usb', u.smb.id, u.smb.server);
    await sleep(2500);
    const smb = dx('uci show samba4 | grep -E "sambashare|UnTangled|/mnt/usb" | tr "\\n" " "; echo; uci -q show ksmbd | grep -c share; grep -c "UnTangled" /var/etc/smb.conf /etc/samba/smb.conf 2>/dev/null | tr "\\n" " "');
    ok('usb: share written to samba4 (not ksmbd) and rendered into smb.conf', /=sambashare/.test(smb) && /path='\/mnt\/usb'/.test(smb) && /:[1-9]/.test(smb), smb);
    const u2 = await L.usb.loadUsb();
    await L.usb.setSmb(false, '/mnt/usb', u2.smb.id, u2.smb.server);
    await sleep(1500);
    ok('usb: turning sharing off removes the samba4 share', dx('uci show samba4 | grep -c "=sambashare"') === '0');
  }

  console.log(res.every(Boolean) ? '=== ALL LIBRARY CHECKS PASSED' + (skipped ? ' (' + skipped + ' skipped)' : '') + ' ===' : '=== SOME LIBRARY CHECKS FAILED ===');
  process.exit(res.every(Boolean) ? 0 : 1);
})().catch((e) => { console.log('LIBRARY CHECKS CRASHED', e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e); process.exit(1); });
