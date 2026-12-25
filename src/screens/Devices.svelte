<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import KebabMenu, { type MenuItem } from '../components/KebabMenu.svelte';
  import RemoveDevice from '../components/RemoveDevice.svelte';
  import { bandName, bandClass } from '../lib/net';
  import {
    loadDevices, reserveIp, removeReservation, renameDevice, setBlocked, wake, type DeviceRow
  } from '../lib/devices';
  import { removeDevice, allowDevice, SERVICE_HINT } from '../lib/tracker';
  import { toast } from '../lib/toast';

  let rows: DeviceRow[] = [];
  let loading = true;
  let error = '';
  let busy = ''; // mac currently being acted on
  let editing = ''; // mac whose name is being edited
  let draftName = '';
  let query = '';
  let removing: DeviceRow | null = null; // asked for in the dialog
  let timer: ReturnType<typeof setInterval> | undefined;

  async function load() {
    try { rows = await loadDevices(); error = ''; }
    catch { error = 'Could not read the device list from the router.'; }
    finally { loading = false; }
  }
  // Keep the status current, but never replace a row somebody is working on.
  const inUse = () => !!busy || !!editing || !!removing || rows.some((r) => r.reservedIp && r.draftIp !== r.reservedIp);
  async function refresh() {
    if (inUse()) return;
    try {
      const next = await loadDevices();
      if (!inUse()) { rows = next; error = ''; }
    } catch { /* keep the last good list */ }
  }
  onMount(() => { load(); timer = setInterval(refresh, 10000); });
  onDestroy(() => clearInterval(timer));

  const IP_RE = /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/;

  async function doReserve(r: DeviceRow) {
    const ip = (r.reservedIp ? r.draftIp : r.ip).trim();
    if (!IP_RE.test(ip)) { toast('Enter a valid IP address (e.g. 192.168.1.50)'); return; }
    busy = r.mac;
    try { await reserveIp(r.mac, ip, r.name, r.reserveId); toast(`Fixed IP ${ip} set for ${r.name}`); await load(); }
    catch { toast('Could not set the fixed IP'); }
    finally { busy = ''; }
  }
  async function doUnreserve(r: DeviceRow) {
    if (!r.reserveId) return;
    busy = r.mac;
    try { await removeReservation(r.reserveId); toast(`Fixed IP removed for ${r.name}`); await load(); }
    catch { toast('Could not remove the fixed IP'); }
    finally { busy = ''; }
  }
  async function toggleBlock(r: DeviceRow) {
    busy = r.mac;
    const next = !r.blocked;
    try {
      await setBlocked(r.mac, r.name, next, r.blockId);
      toast(next ? `${r.name} blocked from the internet` : `${r.name} unblocked`);
      await load();
    } catch { toast('Could not change the block setting'); }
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
  function startRename(r: DeviceRow) { editing = r.mac; draftName = r.name === r.mac ? '' : r.name; }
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
        [r.name, r.ip, r.reservedIp ?? '', r.ssid].some((v) => v.toLowerCase().includes(q)) ||
        r.mac.toLowerCase().includes(q) || (macLike && r.mac.toLowerCase().replace(/:/g, '').includes(qMac)))
    : rows;
  $: onlineCount = rows.filter((r) => r.online).length;
  $: statusKnown = !rows.some((r) => r.online === null);
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">General</div>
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
    <div style="overflow-x:auto">
      <table class="clients devtable">
        <thead>
          <tr>
            <th>Device</th>
            <th>Last network</th>
            <th>Status</th>
            <th>IP address</th>
            <th>Fixed IP<Help text="Always give this device the same local address. Useful for port forwarding, printers, servers and NAS." /></th>
            <th><span class="sr">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {#each shown as r (r.mac)}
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
                {#if r.band === 'wired'}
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
              <td class="mono nw">{r.ip || '—'}</td>
              <td>
                {#if r.refused}
                  <span class="hint">—</span>
                {:else if r.reservedIp}
                  <div class="fixip">
                    <input class="ipin" type="text" bind:value={r.draftIp} spellcheck="false" aria-label={`Fixed IP for ${r.name}`} />
                    <button class="btn sm" on:click={() => doReserve(r)} disabled={busy === r.mac}>Save</button>
                    <button class="btn sm ghost" title="Remove fixed IP" on:click={() => doUnreserve(r)} disabled={busy === r.mac}>✕</button>
                  </div>
                {:else}
                  <button class="btn sm" on:click={() => doReserve(r)} disabled={busy === r.mac || !r.ip} title={r.ip ? `Always give this device ${r.ip}` : 'No address known yet'}>Reserve</button>
                {/if}
              </td>
              <td class="act"><KebabMenu items={menu(r)} label={`Actions for ${r.name}`} disabled={busy === r.mac} /></td>
            </tr>
          {/each}
          {#if !shown.length}
            <tr><td colspan="6" style="color:var(--muted);padding:22px">{rows.length ? `No devices match “${query.trim()}”.` : 'No devices seen yet.'}</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>
  {#if !statusKnown}<p class="hint" style="margin-top:12px">For some devices the router cannot tell whether they are online. {SERVICE_HINT}</p>{/if}

  <details class="adv" style="max-width:900px"><summary>Advanced details</summary><div class="advb">
    <b>Status</b> comes from the router: Wi-Fi devices are online while connected, wired ones for up to 5 minutes after their last traffic.
    <b>Fixed IP</b> is a <span class="mono">config host</span> entry in <span class="mono">/etc/config/dhcp</span> (static DHCP lease by MAC).
    <b>Block internet</b> is a <span class="mono">config rule</span> in <span class="mono">/etc/config/firewall</span> (<span class="mono">src lan → dest wan</span>, <span class="mono">src_mac</span>, target <span class="mono">REJECT</span>), named <span class="mono">Block: …</span>.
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
  .act { text-align: right; width: 44px; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .fixip { display: flex; gap: 6px; align-items: center; }
  .ipin { min-width: 116px; width: 116px; height: 26px; padding: 0 8px; font-size: 12px; }
  .renamebtn { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0 4px; font-size: 12px; opacity: 0; }
  .cname:hover .renamebtn, .renamebtn:focus-visible { opacity: 1; }
  .renamebox { display: inline-flex; gap: 6px; align-items: center; }
  .nameden { min-width: 150px; height: 26px; padding: 0 8px; }
</style>
