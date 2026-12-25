<script lang="ts">
  // Status of every network interface: internet port, LAN ports, Wi-Fi, VPN, bridges.
  import { onMount, onDestroy } from 'svelte';
  import { getInterfaces, formatBytes, bandName, bandClass, type IfaceStatus } from '../lib/net';

  let rows: IfaceStatus[] = [];
  let error = false;
  let loaded = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function load() {
    try { rows = await getInterfaces(); error = false; }
    catch { error = true; }
    loaded = true;
  }
  onMount(() => { load(); timer = setInterval(load, 5000); });
  onDestroy(() => clearInterval(timer));

  const DOT = { connected: '', nolink: 'off', disabled: 'unk' };
  const label = (r: IfaceStatus) =>
    r.state === 'disabled' ? 'Disabled'
    : r.state === 'nolink' ? (r.kind === 'Wi-Fi' ? 'Not active' : 'No link')
    : r.kind === 'Wi-Fi' ? 'Active' : r.kind === 'Bridge' || r.kind === 'VPN' ? 'Up' : 'Connected';
  // The internet connection being down is the one state that is always a fault.
  const dot = (r: IfaceStatus) => (r.kind === 'Internet' && r.state !== 'connected' ? 'down' : DOT[r.state]);
  $: up = rows.filter((r) => r.state === 'connected').length;
</script>

<div class="panel" style="margin-top:16px">
  <div class="panel-h"><h2>Interfaces</h2><span class="sub">{rows.length ? `${up} of ${rows.length} up` : ''}</span></div>
  <div style="overflow-x:auto">
    <table class="clients">
      <thead><tr><th>Interface</th><th>Type</th><th>Status</th><th>Link speed</th><th>Network</th><th>Received</th><th>Sent</th></tr></thead>
      <tbody>
        {#each rows as r (r.name)}
          <tr>
            <td><b class="ifn">{r.name}</b></td>
            <td>{r.kind}{#if r.band && r.band !== '?'} <span class="bandchip {bandClass[r.band]}" style="margin-left:4px">{bandName[r.band]}</span>{/if}</td>
            <td><span class="status"><i class="dot {dot(r)}"></i>{label(r)}</span></td>
            <td class="mono">{r.speed || '—'}</td>
            <td class="det" title={r.detail}>{r.detail || '—'}</td>
            <td class="mono">{r.rxBytes ? formatBytes(r.rxBytes) : '—'}</td>
            <td class="mono">{r.txBytes ? formatBytes(r.txBytes) : '—'}</td>
          </tr>
        {/each}
        {#if !rows.length}
          <tr><td colspan="7" style="color:var(--muted);padding:22px">{error ? 'Could not read the interfaces from the router.' : loaded ? 'No interfaces found.' : 'Reading interfaces…'}</td></tr>
        {/if}
      </tbody>
    </table>
  </div>
</div>

<style>
  .ifn { font-weight: 500; }
  .det { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-dim); }
</style>
