<script lang="ts">
  // New firmware with the installed packages, built by the OpenWrt server.
  import { onDestroy } from 'svelte';
  import Help from './Help.svelte';
  import { loadUpgradeInfo, findUpgrades, buildImage, installImage, waitForRouter, type Candidate, type Image, type Progress, type UpgradeInfo } from '../lib/attended';

  let stage: 'idle' | 'searching' | 'none' | 'choose' | 'building' | 'built' | 'installing' | 'flashing' = 'idle';
  let info: UpgradeInfo | null = null;
  let candidates: Candidate[] = [];
  let version = '';
  let progress: Progress = { text: '', pct: 0 };
  let image: Image | null = null;
  let keep = true;
  let error = '';
  let details = '';
  let stop = new AbortController();
  onDestroy(() => stop.abort());

  function failed(e: any, back: typeof stage) {
    if (stop.signal.aborted) return;
    error = e?.message || 'Something went wrong.'; details = e?.details ?? ''; stage = back;
  }
  function begin(next: typeof stage) { error = details = ''; stage = next; stop = new AbortController(); }

  async function search() {
    begin('searching');
    try {
      info = await loadUpgradeInfo();
      candidates = await findUpgrades(info);
      version = candidates[0]?.version ?? '';
      stage = candidates.length ? 'choose' : 'none';
    } catch (e) { failed(e, 'idle'); }
  }
  async function build() {
    if (!info) return;
    begin('building');
    progress = { text: 'Sending the request', pct: 0 };
    try { image = await buildImage(info, version, (p) => (progress = p), stop.signal); stage = 'built'; }
    catch (e) { failed(e, 'choose'); }
  }
  function cancel() { stop.abort(); error = details = ''; stage = 'choose'; }
  async function install() {
    if (!image) return;
    if (!confirm(`Install OpenWrt ${image.version}? The router restarts and the network is down for a few minutes.${keep ? '' : ' All settings and TL Router UI itself will be erased.'}`)) return;
    begin('installing');
    try { await installImage(image, keep, (text) => (progress = { text, pct: 0 })); }
    catch (e) { return failed(e, 'built'); }
    stage = 'flashing';
    if (keep) await waitForRouter(stop.signal).then(() => location.reload(), () => {});
  }
</script>

<div class="panel" style="max-width:720px;margin-bottom:16px">
  <div class="panel-h"><h2>Upgrade OpenWrt</h2></div>
  <div class="panel-b">
    {#if stage === 'flashing'}
      <p style="margin:0"><b>Installing OpenWrt {image?.version}…</b></p>
      <p class="hint" style="margin:6px 0 0">Do not unplug the router. It restarts by itself, which takes a few minutes.
        {keep ? 'This page reloads when the router is back.' : 'After that it has its factory settings, usually at 192.168.1.1, without TL Router UI.'}</p>
    {:else if stage === 'installing'}
      <p style="margin:0"><b>{progress.text}</b></p>
      <p class="hint" style="margin:6px 0 0">Keep this page open.</p>
    {:else if stage === 'building'}
      <div style="display:flex;justify-content:space-between;gap:12px"><b>{progress.text}…</b><span class="hint">{progress.pct}%</span></div>
      <div class="meter" role="progressbar" aria-label="Building the firmware" aria-valuenow={progress.pct} aria-valuemin="0" aria-valuemax="100"><i style="width:{progress.pct}%"></i></div>
      <p class="hint" style="margin:10px 0 0">This takes a few minutes. Your router keeps working as usual.</p>
      <div class="form-actions"><button class="btn" on:click={cancel}>Cancel</button></div>
    {:else if stage === 'built' && image}
      <div class="kv"><span class="l">Ready to install</span><span class="r">OpenWrt {image.version} {image.revision}</span></div>
      <div class="kv"><span class="l">File</span><span class="r"><a href={image.url} style="color:var(--accent)">{image.name}</a></span></div>
      <div class="form-row"><div class="lbl">Keep settings<Help text="On: your settings and TL Router UI stay. Off: the router starts with factory settings, without TL Router UI." /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" aria-label="Keep settings" bind:checked={keep} /><span class="track"></span><span class="knob"></span></label></div></div>
      <p class="hint" style="margin:6px 0 0">Download a backup first, under Backup &amp; restore.</p>
      <div class="form-actions"><button class="btn" on:click={cancel}>Cancel</button><button class="btn primary" on:click={install}>Install</button></div>
    {:else if stage === 'choose'}
      <div class="form-row"><div class="lbl">New version<Help text="The first one is the safest: the newest release in the series you have now. A newer series brings larger changes." /></div>
        <div class="ctl"><select aria-label="New version" bind:value={version}>{#each candidates as c}<option value={c.version}>{c.version}{c.revision ? ` ${c.revision}` : ''}</option>{/each}</select></div></div>
      <p class="hint" style="margin:6px 0 0">Builds this version with the {info?.packages.length} packages you have now. For that, your router model and package list go to {info ? new URL(info.server).host : ''}.</p>
      <div class="form-actions"><button class="btn primary" on:click={build}>Build firmware</button></div>
    {:else}
      <p style="margin:0">{stage === 'none' ? `You have the newest version, ${info?.version}.` : 'Get a newer OpenWrt with the packages and settings you have now.'}</p>
      <div class="form-actions"><button class="btn primary" on:click={search} disabled={stage === 'searching'}>{stage === 'searching' ? 'Searching…' : 'Search for upgrade'}</button></div>
    {/if}
    {#if error}
      <p style="color:var(--crit);margin:12px 0 0" role="alert">{error}</p>
      {#if details}<details class="adv"><summary>Server log</summary><pre class="advb mono" style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:260px;overflow:auto;margin:0">{details}</pre></details>{/if}
    {/if}
  </div>
</div>
