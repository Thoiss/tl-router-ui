<script lang="ts">
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import DnsFields from '../components/DnsFields.svelte';
  import { loadWan, saveWan, type WanCfg } from '../lib/wan';
  import { isIpv4, isNetmask } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';

  let cfg: WanCfg | null = null;
  let orig = '';
  let loading = true;
  let error = '';
  let busy = false;
  let dnsError = '';

  async function load() {
    loading = true;
    try { cfg = await loadWan(); orig = JSON.stringify(cfg); error = ''; }
    catch { error = 'Could not read the internet configuration.'; }
    finally { loading = false; }
  }
  onMount(load);
  // With a static address the provider hands out nothing, so also no DNS servers.
  $: ownDns = !!cfg && (cfg.proto === 'static' || !cfg.peerdns);
  $: dirty = cfg ? JSON.stringify(cfg) !== orig : false;

  function problem(c: WanCfg): string {
    if (c.proto === 'static') {
      if (!isIpv4(c.ipaddr)) return 'Enter a valid IP address from your provider';
      if (!isNetmask(c.netmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0)';
      if (!isIpv4(c.gateway)) return 'Enter a valid gateway address';
    }
    if (c.proto === 'pppoe' && !c.username.trim()) return 'Enter the PPPoE username from your provider';
    if (ownDns && dnsError) return dnsError;
    return '';
  }
  async function apply() {
    if (!cfg) return;
    const bad = problem(cfg);
    if (bad) { toast(bad); return; }
    busy = true;
    try {
      await saveWan(cfg);
      const snap = JSON.stringify(cfg);
      startRollbackConfirm('Internet settings', { onKeep: () => (orig = snap), onRevert: load });
    } catch { toast('Could not apply changes'); }
    finally { busy = false; }
  }
</script>

<div class="page-head"><div><div class="breadcrumb">Network</div><h1>Internet (WAN)</h1><p>How the router connects to your internet provider.</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading configuration…</div></div>
{:else if error || !cfg}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <div class="panel" style="max-width:720px"><div class="panel-b">
    <div class="form-row"><div class="lbl">Connection type<Help text="DHCP = your ISP assigns everything automatically (most common). PPPoE = DSL/fibre with a login. Static = a fixed address your ISP gave you." /></div>
      <div class="ctl"><select bind:value={cfg.proto}><option value="dhcp">Automatic (DHCP)</option><option value="pppoe">PPPoE</option><option value="static">Static IP</option></select></div></div>

    {#if cfg.proto === 'pppoe'}
      <div class="form-row"><div class="lbl">Username<Help text="The PPPoE sign-in name from your ISP." /></div><div class="ctl"><input type="text" bind:value={cfg.username} style="min-width:240px" /></div></div>
      <div class="form-row"><div class="lbl">Password</div><div class="ctl"><input type="password" bind:value={cfg.password} style="min-width:240px" /></div></div>
    {:else if cfg.proto === 'static'}
      <div class="form-row"><div class="lbl">IP address</div><div class="ctl"><input type="text" bind:value={cfg.ipaddr} placeholder="203.0.113.42" /></div></div>
      <div class="form-row"><div class="lbl">Subnet mask</div><div class="ctl"><input type="text" bind:value={cfg.netmask} /></div></div>
      <div class="form-row"><div class="lbl">Gateway</div><div class="ctl"><input type="text" bind:value={cfg.gateway} placeholder="203.0.113.1" /></div></div>
    {/if}

    {#if cfg.proto !== 'static'}
      <div class="form-row"><div class="lbl">Use ISP's DNS<Help text="On: the router uses the DNS servers your ISP provides. Off: it uses the ones you enter below, also for IPv6." /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={cfg.peerdns} /><span class="track"></span><span class="knob"></span></label></div></div>
    {/if}
    {#if ownDns}
      <DnsFields bind:value={cfg.dns} bind:error={dnsError} ipv6
        primaryHelp="The DNS server the router itself asks, for all devices that use the router as DNS server. IPv4 or IPv6."
        secondaryHelp="Optional, for when the primary one does not answer. The router may use either one at any time and prefers the fastest." />
      {#if !cfg.dns.trim()}<p class="hint" style="color:var(--warn);margin:2px 0 8px">Without a DNS server, websites can't be found, unless you set one elsewhere on the router.</p>{/if}
    {/if}
    <p class="hint" style="margin:10px 0 0">Which DNS server your devices get is set per network on the <a href="#dhcp">DHCP</a> page.</p>

    <div class="form-actions"><button class="btn primary" on:click={apply} disabled={!dirty || busy}>{busy ? 'Applying…' : 'Apply'}</button></div>
  </div></div>
{/if}
