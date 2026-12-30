<script lang="ts">
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import { loadLan, saveLan, type LanCfg } from '../lib/lan';
  import { isIpv4, isNetmask } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import LanNetworks from '../components/LanNetworks.svelte';
  import { loadNetworks, addressProblem } from '../lib/networks';

  let cfg: LanCfg | null = null;
  let orig = '';
  let loading = true;
  let error = '';
  let busy = false;

  async function load() {
    loading = true;
    try { cfg = await loadLan(); orig = JSON.stringify(cfg); error = ''; }
    catch { error = 'Could not read the LAN configuration.'; }
    finally { loading = false; }
  }
  onMount(load);
  $: dirty = cfg ? JSON.stringify(cfg) !== orig : false;

  function problem(c: LanCfg): string {
    if (!isIpv4(c.ipaddr)) return 'Enter a valid router address (e.g. 192.168.1.1)';
    if (!isNetmask(c.netmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0)';
    return '';
  }
  async function apply() {
    if (!cfg) return;
    const bad = problem(cfg);
    if (bad) { toast(bad); return; }
    busy = true;
    try {
      const clash = addressProblem(await loadNetworks(), 'lan', cfg);
      if (clash) { toast(clash); return; }
      await saveLan(cfg);
      const snap = JSON.stringify(cfg);
      startRollbackConfirm('LAN settings', {
        onKeep: () => (orig = snap),
        onRevert: load
      });
    } catch { toast('Could not apply changes'); }
    finally { busy = false; }
  }
</script>

<div class="page-head"><div><div class="breadcrumb">Network</div><h1>LAN</h1><p>The address of the router on your home network, and separate networks with their own ports.</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading configuration…</div></div>
{:else if error || !cfg}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <div class="panel" style="max-width:720px"><div class="panel-b">
    <div class="form-row"><div class="lbl">Router address<Help text="The router's own address on your network, and the one you type to reach this page. Changing it disconnects you briefly." /></div><div class="ctl"><input type="text" bind:value={cfg.ipaddr} /></div></div>
    <div class="form-row"><div class="lbl">Subnet mask</div><div class="ctl"><input type="text" bind:value={cfg.netmask} /></div></div>
    <p class="hint" style="margin:10px 0 0">Which addresses and DNS servers devices get is set on the <a href="#dhcp">DHCP</a> page.</p>
    <div class="form-actions"><button class="btn primary" on:click={apply} disabled={!dirty || busy}>{busy ? 'Applying…' : 'Apply'}</button></div>
  </div></div>
  <LanNetworks />
{/if}
