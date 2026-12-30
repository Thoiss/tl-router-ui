<script lang="ts">
  // Bandwidth limits per device or per network (QoS page).
  import { onMount } from 'svelte';
  import Help from './Help.svelte';
  import { loadLimits, saveLimit, turnOffOffload, MIN_MBPS, MAX_MBPS, type Limit, type Network } from '../lib/limits';
  import { loadDevices, type DeviceRow } from '../lib/devices';
  import { toast } from '../lib/toast';

  type Num = number | null | undefined;   // an empty number field
  interface Row extends Limit { draftDown: Num; draftUp: Num; }

  let rows: Row[] = [];
  let networks: Network[] = [];
  let devices: DeviceRow[] = [];
  let offload = false;
  let loading = true, failed = false;
  let busy = '';                          // key of the row being saved
  let error = { key: '', msg: '' };
  let target = '', newDown: Num = null, newUp: Num = null;

  const key = (l: { kind: string; id: string }) => `${l.kind} ${l.id}`;
  const toRow = (l: Limit): Row => ({ ...l, draftDown: l.down || null, draftUp: l.up || null });

  async function load() {
    loading = true;
    try {
      const [s, d] = await Promise.all([loadLimits(), loadDevices().catch(() => [])]);
      rows = s.limits.map(toRow); networks = s.networks; offload = s.offload;
      devices = d.filter((x) => !x.refused).sort((a, b) => a.name.localeCompare(b.name));
      failed = false;
    } catch { failed = true; }
    loading = false;
  }
  onMount(load);

  $: nameOf = (l: Limit) => (l.kind === 'network' ? l.id : devices.find((d) => d.mac === l.id)?.name || l.id);
  $: detailOf = (l: Limit) => (l.kind === 'network' ? `Network - ${l.dev}` : l.id);
  /** The device a network runs on now, when that is not what its rules match. */
  $: movedTo = (l: Limit) => { const n = networks.find((x) => x.name === l.id); return l.kind === 'network' && n && n.dev !== l.dev ? n.dev : ''; };
  $: used = new Set(rows.map(key));
  $: freeNets = networks.filter((n) => !used.has(`network ${n.name}`));
  $: freeDevs = devices.filter((d) => !used.has(`device ${d.mac}`));

  const bad = (n: Num) => !!n && (n < MIN_MBPS || n > MAX_MBPS);
  const show = (n: number) => (n ? `${n} Mbps` : 'no limit');

  async function save(limit: Limit, name: string): Promise<boolean> {
    const k = key(limit), remove = !limit.down && !limit.up;
    busy = k;
    try {
      const active = await saveLimit(limit);
      // Keep what is typed but not saved in the other rows.
      rows = active.map((l) => (key(l) === k ? undefined : rows.find((r) => key(r) === key(l))) ?? toRow(l));
      toast(remove ? `Limit removed for ${name}` : `${name}: download ${show(limit.down)}, upload ${show(limit.up)}`);
      return true;
    } catch (e) { error = { key: k, msg: (e as Error).message || 'Could not save the limit.' }; return false; }
    finally { busy = ''; }
  }
  /** Read the two fields; '' when they are fine. */
  function check(down: Num, up: Num): string {
    if (bad(down) || bad(up)) return `Enter a speed between ${MIN_MBPS} and ${MAX_MBPS} Mbps, or leave it empty for no limit.`;
    if (!down && !up) return 'Fill in a download or upload speed.';
    return '';
  }
  function saveRow(r: Row) {
    const msg = check(r.draftDown, r.draftUp);
    error = { key: key(r), msg };
    if (!msg) save({ kind: r.kind, id: r.id, dev: movedTo(r) || r.dev, down: r.draftDown || 0, up: r.draftUp || 0 }, nameOf(r));
  }
  async function add() {
    const [kind, id] = target.split(' ') as [Limit['kind'], string];
    const msg = target ? check(newDown, newUp) : 'Choose a device or network first.';
    error = { key: msg ? 'new' : '', msg };
    if (msg) return;
    const limit: Limit = { kind, id, dev: networks.find((n) => kind === 'network' && n.name === id)?.dev ?? '', down: newDown || 0, up: newUp || 0 };
    if (await save(limit, nameOf(limit))) { target = ''; newDown = newUp = null; }
    else error = { ...error, key: 'new' };
  }
  async function offloadOff() {
    busy = 'offload';
    try { await turnOffOffload(); offload = false; toast('Flow offloading turned off'); }
    catch { toast('Could not turn off flow offloading'); }
    finally { busy = ''; }
  }
  const changed = (r: Row) => (r.draftDown || 0) !== r.down || (r.draftUp || 0) !== r.up;
</script>

<div class="panel" style="max-width:720px;margin-top:16px">
  <div class="panel-h"><h2>Bandwidth limits<Help text="A maximum internet speed for one device, or for everything on a network together. Traffic inside your home, such as to a NAS, is not limited." /></h2></div>
  {#if loading}
    <div class="panel-b" style="color:var(--muted)">Reading limits…</div>
  {:else if failed}
    <div class="panel-b"><p style="color:var(--crit);margin:0 0 12px">Could not read the bandwidth limits.</p><button class="btn" on:click={load}>Retry</button></div>
  {:else}
    {#if offload}
      <div class="offload" role="alert">
        <span><b>Flow offloading is on, so limits do not work.</b> It sends traffic past the firewall rules that do the limiting. Without it, very fast lines (around 1 Gbps) can be slower on a light router.</span>
        <button class="btn sm" on:click={offloadOff} disabled={!!busy}>Turn off</button>
      </div>
    {/if}
    <div style="overflow-x:auto;position:relative">
      <table class="clients">
        <thead><tr><th>Applies to</th><th>Download (Mbps)</th><th>Upload (Mbps)</th><th></th></tr></thead>
        <tbody>
          {#each rows as r (key(r))}
            <tr>
              <td><b class="who">{nameOf(r)}</b><div class="hint">{detailOf(r)}</div>
                {#if movedTo(r)}<div class="err">This network moved to {movedTo(r)}. Save again to keep the limit working.</div>{/if}
                {#if error.key === key(r) && error.msg}<div class="err" role="alert">{error.msg}</div>{/if}</td>
              <td><input class="rate" type="number" min="0" step="any" bind:value={r.draftDown} placeholder="No limit" aria-label={`Download limit for ${nameOf(r)}`} on:keydown={(e) => e.key === 'Enter' && saveRow(r)} /></td>
              <td><input class="rate" type="number" min="0" step="any" bind:value={r.draftUp} placeholder="No limit" aria-label={`Upload limit for ${nameOf(r)}`} on:keydown={(e) => e.key === 'Enter' && saveRow(r)} /></td>
              <td class="act">
                <button class="btn sm" on:click={() => saveRow(r)} disabled={!!busy || (!changed(r) && !movedTo(r))}>Save</button>
                <button class="btn sm ghost" title="Remove limit" on:click={() => save({ ...r, down: 0, up: 0 }, nameOf(r))} disabled={!!busy}>✕</button>
              </td>
            </tr>
          {/each}
          <tr class="new">
            <td><select bind:value={target} aria-label="Device or network to limit">
                <option value="">Choose a device or network…</option>
                {#if freeNets.length}<optgroup label="Networks">{#each freeNets as n}<option value={`network ${n.name}`}>{n.name} ({n.dev})</option>{/each}</optgroup>{/if}
                {#if freeDevs.length}<optgroup label="Devices">{#each freeDevs as d}<option value={`device ${d.mac}`}>{d.name}{d.ip ? ` (${d.ip})` : ''}</option>{/each}</optgroup>{/if}
              </select>
              {#if error.key === 'new' && error.msg}<div class="err" role="alert">{error.msg}</div>{/if}</td>
            <td><input class="rate" type="number" min="0" step="any" bind:value={newDown} placeholder="No limit" aria-label="Download limit" on:keydown={(e) => e.key === 'Enter' && add()} /></td>
            <td><input class="rate" type="number" min="0" step="any" bind:value={newUp} placeholder="No limit" aria-label="Upload limit" on:keydown={(e) => e.key === 'Enter' && add()} /></td>
            <td class="act"><button class="btn sm primary" on:click={add} disabled={!!busy}>Add</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="panel-b" style="padding-top:4px">
      <details class="adv"><summary>Advanced details</summary><div class="advb">
        Limits are nftables rules in <span class="mono">/etc/nftables.d/90-untangled-limits.nft</span>, loaded by the firewall. Traffic above the limit is dropped, so the sender slows down. They work with or without Smart Queue.
        A <b>device</b> is recognised by its MAC address; a phone that uses a new random address for a network has to be added again.
        A <b>network</b> limit is shared by everything on it. A single LAN port or Wi-Fi name can only be limited when it has its own network, such as a guest network.
        Downloads done by the router itself are not limited.
      </div></details>
    </div>
  {/if}
</div>

<style>
  .who { font-weight: 500; }
  .rate { width: 104px; min-width: 104px; height: 28px; padding: 0 8px; }
  .new select { width: 100%; max-width: 250px; height: 28px; padding-top: 0; padding-bottom: 0; }
  .act { white-space: nowrap; text-align: right; }
  .err { margin-top: 4px; max-width: 260px; color: var(--crit); font-size: 12px; line-height: 1.4; }
  .offload { display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--line-soft); font-size: 12.5px; line-height: 1.45; }
  .offload b { color: var(--crit); font-weight: 500; }
  .offload .btn { flex: none; }
</style>
