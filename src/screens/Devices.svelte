<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import KebabMenu, { type MenuItem } from '../components/KebabMenu.svelte';
  import RemoveDevice from '../components/RemoveDevice.svelte';
  import { bandName, bandClass } from '../lib/net';
  import {
    loadDevices, ipTakenBy, reserveIp, removeReservation, renameDevice, setBlocked, wake, type DeviceRow
  } from '../lib/devices';
  import { getDecoLinks, type DecoLink } from '../lib/deco';
  import { isIpv4 } from '../lib/validate';
  import { removeDevice, allowDevice, SERVICE_HINT } from '../lib/tracker';
  import { toast } from '../lib/toast';

  let rows: DeviceRow[] = [];
  let deco: Record<string, DecoLink> = {}; // by MAC: the Deco unit a device is behind
  let loading = true;
  let error = '';
  let busy = ''; // mac currently being acted on
  let editing = ''; // mac whose name is being edited
  let edit: { mac: string; what: 'ip' | 'dns' } | null = null; // open field: one at a time
  let draftName = '';
  let query = '';
  let removing: DeviceRow | null = null; // asked for in the dialog
  let menuOpen = '';  // mac whose menu is open
  let ipError = { mac: '', msg: '', dns: false };
  let timer: ReturnType<typeof setInterval> | undefined;

  async function load() {
    try { const next = await loadDevices(); deco = await getDecoLinks(next, loading); rows = next; error = ''; }
    catch { error = 'Could not read the device list from the router.'; }
    finally { loading = false; }
  }
  /** The DNS servers as typed, in the form of `dns`. */
  const drafted = (r: DeviceRow) => [r.draftDns, r.draftDns2].map((d) => d.trim()).filter(Boolean).join(' ');
  const clearError = (r: DeviceRow) => { if (ipError.mac === r.mac) ipError = { mac: '', msg: '', dns: false }; };
  // Keep the status current, but never replace a row somebody is working on.
  const inUse = () => !!busy || !!editing || !!removing || !!menuOpen || !!edit;
  async function refresh() {
    if (inUse()) return;
    try {
      const next = await loadDevices();
      const links = await getDecoLinks(next);
      if (!inUse()) { rows = next; deco = links; error = ''; }
    } catch { /* keep the last good list */ }
  }
  onMount(() => { load(); timer = setInterval(refresh, 10000); });
  onDestroy(() => clearInterval(timer));

  /** Open the field for the fixed IP or DNS of a row, with what is set now. */
  function startEdit(r: DeviceRow, what: 'ip' | 'dns') {
    const [draftDns = '', draftDns2 = ''] = r.dns.split(' ');
    rows = rows.map((x) => (x.mac === r.mac ? { ...x, draftIp: r.reservedIp ?? r.ip, draftDns, draftDns2 } : x));
    ipError = { mac: '', msg: '', dns: false };
    edit = { mac: r.mac, what };
  }
  function stopEdit() { edit = null; ipError = { mac: '', msg: '', dns: false }; }
  const focus = (el: HTMLInputElement) => { el.focus(); el.select(); };

  async function doReserve(r: DeviceRow) {
    const ip = (r.reservedIp ? r.draftIp : r.ip).trim();
    const fail = (msg: string) => { ipError = { mac: r.mac, msg, dns: false }; };
    ipError = { mac: '', msg: '', dns: false };
    if (!isIpv4(ip)) { fail('Enter a valid IP address (e.g. 192.168.1.50).'); return; }
    if (r.dns.split(' ').includes(ip)) { fail(`${ip} is a DNS server set for this device. Choose another address.`); return; }
    if (ip === r.reservedIp) { stopEdit(); return; }   // nothing changed
    busy = r.mac;
    try {
      const taken = await ipTakenBy(r.mac, ip);
      if (taken) { fail(`${taken} Choose another address.`); return; }
      await reserveIp(r.mac, ip, r.name, r.reserveId, r.dns);
      toast(`Fixed IP ${ip} set for ${r.name}`);
      stopEdit();
      await load();
    } catch { toast('Could not set the fixed IP'); }
    finally { busy = ''; }
  }
  /** Give a device with a fixed IP its own DNS servers, or '' for the default. */
  async function saveDns(r: DeviceRow, dns: string) {
    if (!r.reservedIp) return;
    const servers = dns.split(/\s+/).filter(Boolean);
    const fail = (msg: string) => { ipError = { mac: r.mac, msg, dns: true }; };
    ipError = { mac: '', msg: '', dns: false };
    if (dns && !r.draftDns.trim()) { fail('Enter the primary DNS server too.'); return; }
    if (servers.length > 2 || !servers.every(isIpv4)) { fail('Enter one IPv4 address in each field (e.g. 1.1.1.1), or leave both empty for the default.'); return; }
    if (servers.length === 2 && servers[0] === servers[1]) { fail('The secondary DNS server is the same as the primary one.'); return; }
    if (servers.includes(r.reservedIp)) { fail('A device cannot be its own DNS server here: its lookups would go round in circles.'); return; }
    if (servers.join(' ') === r.dns) { stopEdit(); return; }   // nothing changed
    busy = r.mac;
    try {
      await reserveIp(r.mac, r.reservedIp, r.name, r.reserveId, dns);
      toast(dns ? `${r.name} now uses DNS server ${servers.join(' and ')}` : `${r.name} uses the default DNS server`);
      stopEdit();
      await load();
    } catch { toast('Could not set the DNS server'); }
    finally { busy = ''; }
  }
  async function doUnreserve(r: DeviceRow) {
    if (!r.reserveId) return;
    ipError = { mac: '', msg: '', dns: false };
    busy = r.mac;
    try { await removeReservation(r.mac, r.reserveId); toast(`Fixed IP removed for ${r.name}`); stopEdit(); await load(); }
    catch { toast('Could not remove the fixed IP'); }
    finally { busy = ''; }
  }
  async function toggleBlock(r: DeviceRow) {
    busy = r.mac;
    const next = !r.blocked;
    try {
      const cut = await setBlocked(r.mac, r.name, next, r.blockId);
      toast(!next ? `${r.name} unblocked`
        : cut || r.online === false ? `${r.name} blocked from the internet`
        : `${r.name} blocked. What it already has open can keep working for a while.`);
      await load();
    } catch (e) { toast(`Could not change the block setting: ${(e as Error).message}`); }
    finally { busy = ''; }
  }
  async function doWake(r: DeviceRow) {
    busy = r.mac;
    try { await wake(r.mac); toast(`Wake signal sent to ${r.name}`); }
    catch { toast('Could not wake device — install the "etherwake" package'); }
    finally { busy = ''; }
  }
  async function doRemove(r: DeviceRow, refuse: boolean) {
    busy = r.mac;
    try {
      await removeDevice(r.mac, refuse);
      toast(refuse ? `${r.name} removed and kept off the network` : `${r.name} removed; it can join again`);
      removing = null;
      await load();
    } catch { removing = null; toast(`Could not remove ${r.name}. ${SERVICE_HINT}`); }
    finally { busy = ''; }
  }
  async function doAllow(r: DeviceRow) {
    busy = r.mac;
    try { await allowDevice(r.mac); toast(`${r.name} can join the network again`); await load(); }
    catch { toast(`Could not allow ${r.name}. ${SERVICE_HINT}`); }
    finally { busy = ''; }
  }
  function startRename(r: DeviceRow) { stopEdit(); editing = r.mac; draftName = r.name === r.mac ? '' : r.name; }
  async function saveRename(r: DeviceRow) {
    busy = r.mac;
    try { await renameDevice(r.mac, draftName, r.reserveId); editing = ''; toast('Device renamed'); await load(); }
    catch { toast('Could not rename the device'); }
    finally { busy = ''; }
  }

  function menu(r: DeviceRow): MenuItem[] {
    if (r.refused) return [{ label: 'Allow on network again', icon: 'i-check', action: () => doAllow(r) }];
    return [
      { label: 'Block internet', icon: 'i-shield', checked: r.blocked, action: () => toggleBlock(r), title: 'Cuts this device off from the internet; it can still reach the router' },
      { label: 'Wake', icon: 'i-power', action: () => doWake(r), title: 'Sends a Wake-on-LAN signal; the device must support it' },
      { label: 'Remove from network', icon: 'i-logout', danger: true, action: () => (removing = r) }
    ];
  }

  $: q = query.trim().toLowerCase();
  // MAC addresses are written with colons, dashes or nothing at all.
  $: qMac = q.replace(/[^0-9a-f]/g, '');
  $: macLike = qMac.length >= 2 && /^[0-9a-f]{2}([:-]?[0-9a-f]{0,2})*$/.test(q);
  $: shown = q
    ? rows.filter((r) =>
        [r.name, r.ip, r.reservedIp ?? '', r.ssid, deco[r.mac]?.unit ?? ''].some((v) => v.toLowerCase().includes(q)) ||
        r.mac.toLowerCase().includes(q) || (macLike && r.mac.toLowerCase().replace(/:/g, '').includes(qMac)))
    : rows;

  // Without a chosen column the list keeps the order of loadDevices().
  type SortKey = 'name' | 'network' | 'status' | 'first' | 'ip' | 'fixed' | 'dns';
  const columns: { key: SortKey; label: string; help?: string }[] = [
    { key: 'name', label: 'Device' },
    { key: 'network', label: 'Last network' },
    { key: 'status', label: 'Status' },
    { key: 'first', label: 'First seen', help: 'When the router first saw this device. Devices that were there before TL Router UI was installed show the time of that installation. After “Remove from network” it starts again.' },
    { key: 'ip', label: 'IP address' },
    { key: 'fixed', label: 'Fixed IP', help: 'Always give this device the same local address. Useful for port forwarding, printers, servers and NAS.' },
    { key: 'dns', label: 'DNS', help: 'The DNS servers this device has to use, whatever is set on the device itself: a primary and maybe a secondary one. “default”: it follows the DHCP page. To change it, give the device a fixed IP first.' }
  ];
  let sortKey: SortKey | null = null;
  let sortDir: 1 | -1 = 1;
  function sortBy(key: SortKey) {
    sortDir = sortKey === key && sortDir === 1 ? -1 : 1;
    sortKey = key;
  }
  // '' means "no value": such rows stay at the bottom in both directions.
  const ipValue = (ip: string | null) => (ip && isIpv4(ip) ? ip.split('.').map((o) => o.padStart(3, '0')).join('.') : '');
  function sortValue(r: DeviceRow, key: SortKey, deco: Record<string, DecoLink>): string {
    switch (key) {
      case 'name': return r.name;
      case 'network': return deco[r.mac] ? `${deco[r.mac].unit} ${deco[r.mac].how} ${bandName[deco[r.mac].band]}` : r.band === 'wired' ? `Wired ${r.port}` : r.ssid || r.band !== '?' ? `${r.ssid || 'Wi-Fi'} ${bandName[r.band]}` : '';
      case 'status': return `${r.refused ? 3 : r.online ? 0 : r.online === null ? 1 : 2}${r.blocked ? 1 : 0}`;
      case 'first': return r.first ? String(r.first).padStart(12, '0') : '';
      case 'ip': return ipValue(r.ip);
      case 'fixed': return r.refused ? '' : ipValue(r.reservedIp);
      case 'dns': return r.refused ? '' : ipValue(r.dns.split(' ')[0]) || 'default';
    }
  }
  function sorted(list: DeviceRow[], key: SortKey | null, dir: 1 | -1, deco: Record<string, DecoLink>): DeviceRow[] {
    if (!key) return list;
    return [...list].sort((a, b) => {
      const x = sortValue(a, key, deco), y = sortValue(b, key, deco);
      if (!x || !y) return Number(!x) - Number(!y) || a.name.localeCompare(b.name);
      return dir * x.localeCompare(y, undefined, { numeric: true }) || a.name.localeCompare(b.name);
    });
  }
  const day = (t: number) => new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const clock = (t: number) => new Date(t * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  $: view = sorted(shown, sortKey, sortDir, deco);
  $: onlineCount = rows.filter((r) => r.online).length;
  $: statusKnown = !rows.some((r) => r.online === null);
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Overview</div>
    <h1>Devices</h1>
    <p>Everything on your network. Give a device a fixed address, block its internet, wake it up, or remove it.</p>
  </div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading devices…</div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={() => { loading = true; load(); }}>Retry</button></div></div>
{:else}
  <div class="panel">
    <div class="panel-h">
      <h2>All devices</h2><span class="sub" style="margin:0 auto 0 0">{q ? `${shown.length} of ${rows.length}` : `${onlineCount} online · ${rows.length} total`}</span>
      <input class="tsearch" type="search" placeholder="Name, MAC, IP or SSID" bind:value={query} aria-label="Search devices by name, MAC, IP or SSID" spellcheck="false" />
    </div>
    <div style="overflow-x:auto;position:relative">
      <table class="clients devtable">
        <thead>
          <tr>
            {#each columns as c}
              <th aria-sort={sortKey !== c.key ? 'none' : sortDir === 1 ? 'ascending' : 'descending'}>
                <button type="button" class="sortbtn" class:on={sortKey === c.key} on:click={() => sortBy(c.key)}
                  title={`Sort ${sortKey === c.key && sortDir === 1 ? 'descending' : 'ascending'}`}>{c.label}<svg class:desc={sortKey === c.key && sortDir === -1} width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 9V1.5M2 4.2l3-3 3 3" /></svg></button>{#if c.help}<Help text={c.help} />{/if}
              </th>
            {/each}
            <th><span class="sr">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {#each view as r (r.mac)}
            <tr class:offline={r.online === false}>
              <td>
                <div class="cname">
                  <span class="mi"><Icon name={r.kind} size={17} /></span>
                  <span>
                    {#if editing === r.mac}
                      <span class="renamebox">
                        <input class="nameden" type="text" bind:value={draftName} placeholder="Device name" spellcheck="false" />
                        <button class="btn sm" on:click={() => saveRename(r)} disabled={busy === r.mac}>Save</button>
                        <button class="btn sm ghost" title="Cancel" on:click={() => (editing = '')} disabled={busy === r.mac}>✕</button>
                      </span>
                    {:else}
                      <b>{r.name}</b>
                      {#if !r.refused}<button class="renamebtn" title="Rename device" on:click={() => startRename(r)}>✎</button>{/if}
                    {/if}
                    <small class="mono">{r.mac}</small>
                  </span>
                </div>
              </td>
              <td class="nw">
                {#if deco[r.mac]}
                  {@const d = deco[r.mac]}
                  {d.how || 'Unknown'}{#if d.how === 'Wireless' && d.band !== '?'} <span class="bandchip {bandClass[d.band]}" style="margin-left:4px">{bandName[d.band]}</span>{/if}
                  <small class="time" title={d.sure ? undefined : 'The Deco is not certain which unit this device is on'}>{d.sure ? '' : 'Probably '}{d.unit}</small>
                {:else if r.band === 'wired'}
                  Wired{#if r.port}<span class="hint">{` · ${r.port}`}</span>{/if}
                {:else if r.ssid || r.band !== '?'}
                  {r.ssid || 'Wi-Fi'}{#if r.band !== '?'} <span class="bandchip {bandClass[r.band]}" style="margin-left:4px">{bandName[r.band]}</span>{/if}
                {:else}<span class="hint">—</span>{/if}
              </td>
              <td class="nw">
                {#if r.refused}
                  <span class="status"><i class="dot down"></i>Removed</span>
                {:else}
                  <span class="status"><i class="dot {r.online ? '' : r.online === null ? 'unk' : 'off'}"></i>{r.online ? 'Online' : r.online === null ? 'Unknown' : 'Offline'}</span>
                  {#if r.blocked}<span class="statechip st-paused">Internet blocked</span>{/if}
                {/if}
              </td>
              <td class="nw">{#if r.first}{day(r.first)}<small class="time">{clock(r.first)}</small>{:else}<span class="hint">—</span>{/if}</td>
              <td class="mono nw">{r.ip || '—'}</td>
              <td>
                {#if r.refused}
                  <span class="hint">—</span>
                {:else if r.reservedIp && edit?.mac === r.mac && edit.what === 'ip'}
                  <div class="fixip">
                    <input class="ipin" type="text" class:bad={ipError.mac === r.mac && !ipError.dns} bind:value={r.draftIp} use:focus spellcheck="false" aria-label={`Fixed IP for ${r.name}`}
                      aria-invalid={ipError.mac === r.mac && !ipError.dns} on:input={() => clearError(r)}
                      on:keydown={(e) => { if (e.key === 'Enter') doReserve(r); if (e.key === 'Escape') stopEdit(); }} />
                    <button class="btn sm" on:click={() => doReserve(r)} disabled={busy === r.mac}>Save</button>
                    <button class="btn sm ghost" title="Cancel" aria-label="Cancel" on:click={stopEdit} disabled={busy === r.mac}>✕</button>
                  </div>
                  <button class="btn sm ghost below" title={r.dns ? 'Also removes the DNS servers of this device' : undefined} on:click={() => doUnreserve(r)} disabled={busy === r.mac}>Remove fixed IP</button>
                {:else if r.reservedIp}
                  <span class="editval"><span class="mono">{r.reservedIp}</span>
                    <button class="editbtn" title="Change fixed IP" aria-label={`Change fixed IP of ${r.name}`} on:click={() => startEdit(r, 'ip')} disabled={!!busy}>✎</button></span>
                {:else}
                  <button class="btn sm" on:click={() => doReserve(r)} disabled={busy === r.mac || !r.ip} title={r.ip ? `Always give this device ${r.ip}` : 'No address known yet'}>Reserve</button>
                {/if}
                {#if ipError.mac === r.mac && !ipError.dns}<div class="iperr" role="alert">{ipError.msg}</div>{/if}
              </td>
              <td>
                {#if r.refused}
                  <span class="hint">—</span>
                {:else}
                  {#if r.reservedIp && edit?.mac === r.mac && edit.what === 'dns'}
                    <div class="fixip">
                      <input class="ipin" type="text" class:bad={ipError.mac === r.mac && ipError.dns} bind:value={r.draftDns} use:focus placeholder="Primary" spellcheck="false" aria-label={`Primary DNS server for ${r.name}`}
                        aria-invalid={ipError.mac === r.mac && ipError.dns} on:input={() => clearError(r)}
                        on:keydown={(e) => { if (e.key === 'Enter') saveDns(r, drafted(r)); if (e.key === 'Escape') stopEdit(); }} />
                      <button class="btn sm" on:click={() => saveDns(r, drafted(r))} disabled={busy === r.mac}>Save</button>
                      <button class="btn sm ghost" title="Cancel" aria-label="Cancel" on:click={stopEdit} disabled={busy === r.mac}>✕</button>
                    </div>
                    <div class="fixip dnsedit">
                      <input class="ipin" type="text" class:bad={ipError.mac === r.mac && ipError.dns} bind:value={r.draftDns2} placeholder="Secondary" spellcheck="false" aria-label={`Secondary DNS server for ${r.name}`}
                        title="Optional. The device may use either one at any time, so a second server that does not block ads lets some through."
                        aria-invalid={ipError.mac === r.mac && ipError.dns} on:input={() => clearError(r)}
                        on:keydown={(e) => { if (e.key === 'Enter') saveDns(r, drafted(r)); if (e.key === 'Escape') stopEdit(); }} />
                    </div>
                    {#if r.dns}<button class="btn sm ghost below" on:click={() => saveDns(r, '')} disabled={busy === r.mac}>Use default DNS</button>{/if}
                  {:else}
                    <span class="editval"><span class="dnsval mono" class:own={r.dns} title={r.reservedIp ? undefined : 'Reserve a fixed IP to choose a DNS server for this device'}>{r.dns.replace(' ', ', ') || 'default'}</span>
                      {#if r.reservedIp}<button class="editbtn" title="Change DNS servers" aria-label={`Change DNS servers of ${r.name}`} on:click={() => startEdit(r, 'dns')} disabled={!!busy}>✎</button>{/if}</span>
                  {/if}
                  {#if ipError.mac === r.mac && ipError.dns}<div class="iperr" role="alert">{ipError.msg}</div>{/if}
                {/if}
              </td>
              <td class="act"><KebabMenu items={menu(r)} label={`Actions for ${r.name}`} disabled={busy === r.mac}
                onOpenChange={(o) => (menuOpen = o ? r.mac : menuOpen === r.mac ? '' : menuOpen)} /></td>
            </tr>
          {/each}
          {#if !shown.length}
            <tr><td colspan="8" style="color:var(--muted);padding:22px">{rows.length ? `No devices match “${query.trim()}”.` : 'No devices seen yet.'}</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>
  {#if !statusKnown}<p class="hint" style="margin-top:12px">For some devices the router cannot tell whether they are online. {SERVICE_HINT}</p>{/if}

  <details class="adv" style="max-width:900px"><summary>Advanced details</summary><div class="advb">
    <b>Status</b> comes from the router: Wi-Fi devices are online while connected, wired ones for up to 5 minutes after their last traffic.
    <b>Fixed IP</b> is a <span class="mono">config host</span> entry in <span class="mono">/etc/config/dhcp</span> (static DHCP lease by MAC).
    <b>DNS</b> for one device is a <span class="mono">config tag</span> in the same file, plus firewall sections named <span class="mono">untangled_dns_…</span> that redirect its DNS traffic to the primary server, except what it sends to the secondary one, and refuse DNS over IPv6. Encrypted DNS (DoH, such as “secure DNS” in a browser, or DoT) cannot be redirected; switch that off on the device.
    <b>Block internet</b> is a <span class="mono">config rule</span> in <span class="mono">/etc/config/firewall</span> (<span class="mono">src * → dest wan</span>, <span class="mono">src_mac</span>, target <span class="mono">REJECT</span>), named <span class="mono">Block: …</span>; connections the device has open are ended at the same time.
    <b>Wake</b> runs <span class="mono">etherwake</span> on the router, so that package must be installed.
    <b>Remove from network</b> disconnects the device and deletes its lease, fixed IP, name and block. Kept off, its MAC is also put on the deny list of every Wi-Fi network, ignored by DHCP and blocked from the internet. A wired device with a hand-set address can then still reach your local network; unplug it.
  </div></details>
{/if}

{#if removing}
  <RemoveDevice device={removing} busy={busy === removing.mac}
    on:cancel={() => (removing = null)} on:remove={(e) => removing && doRemove(removing, e.detail)} />
{/if}

<style>
  .devtable tr.offline .cname b { color: var(--muted); }
  .nw { white-space: nowrap; }
  .time { display: block; color: var(--muted); font-size: 12px; }
  .act { text-align: right; width: 44px; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .devtable th, .devtable td { padding-left: 8px; padding-right: 8px; }
  .devtable th:first-child, .devtable td:first-child { padding-left: 12px; }
  .devtable .statechip { display: block; width: max-content; margin: 4px 0 0; }
  .fixip { display: flex; gap: 4px; align-items: center; }
  .fixip .btn { padding: 0 8px; }
  .ipin { min-width: 110px; width: 110px; height: 26px; padding: 0 8px; font-size: 12px; }
  .ipin.bad { border-color: var(--crit); }
  .dnsval { color: var(--muted); }
  .dnsval.own { color: var(--ink); }
  .dnsedit, .below { margin-top: 5px; }
  .editval { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  .editbtn { background: none; border: 0; border-radius: 4px; color: var(--muted); cursor: pointer; padding: 3px 6px; font-size: 13px; line-height: 1; }
  .editbtn:hover { color: var(--ink); }
  .editbtn:focus-visible { outline: 2px solid var(--accent); }
  .iperr { margin-top: 5px; max-width: 260px; color: var(--crit); font-size: 12px; line-height: 1.4; }
  .sortbtn { display: inline-flex; align-items: center; gap: 5px; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
  .sortbtn svg { opacity: .35; transition: transform .15s; }
  .sortbtn:hover, .sortbtn.on { color: var(--ink); }
  .sortbtn:hover svg { opacity: .7; }
  .sortbtn.on svg { opacity: 1; color: var(--accent); }
  .sortbtn svg.desc { transform: rotate(180deg); }
  .sortbtn:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 2px; }
  .renamebtn { margin-right: -24px; background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0 4px; font-size: 12px; opacity: 0; }
  .cname:hover .renamebtn, .renamebtn:focus-visible { opacity: 1; }
  .renamebox { display: inline-flex; gap: 6px; align-items: center; }
  .nameden { min-width: 150px; height: 26px; padding: 0 8px; }
</style>
