<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import DnsFields from '../components/DnsFields.svelte';
  import { loadDhcp, saveDhcp, dhcpProblem, dhcpRange, inNetwork, loadAddresses, type DhcpNet, type AddressRow } from '../lib/dhcp';
  import { reserveIp, removeReservation, ipTakenBy } from '../lib/devices';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm, confirmState } from '../lib/confirm';

  let nets: DhcpNet[] = [];
  let originals: DhcpNet[] = [];
  let sel = 0;
  let addresses: AddressRow[] | null = null;
  let loading = true;
  let error = '';
  let busy = false;
  let ownDns = false;   // "use the router" is off, also while the fields are still empty
  let dnsError = '';

  const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
  const title = (n: string) => (n === 'lan' ? 'LAN' : n.charAt(0).toUpperCase() + n.slice(1));

  async function load() {
    try {
      nets = await loadDhcp();
      originals = copy(nets);
      if (sel >= nets.length) sel = 0;
      ownDns = !!nets[sel]?.dns;
      error = '';
    } catch {
      error = 'Could not read the DHCP configuration.';
    } finally {
      loading = false;
    }
  }
  const refresh = () => loadAddresses().then((a) => (addresses = a), () => (addresses ??= []));
  let poll: ReturnType<typeof setInterval>;
  onMount(() => { void load(); void refresh(); poll = setInterval(refresh, 10000); });
  onDestroy(() => clearInterval(poll));

  $: c = nets[sel];
  $: dirty = !!c && JSON.stringify(c) !== JSON.stringify(originals[sel]);
  $: range = c ? dhcpRange(c) : null;
  $: here = c && addresses ? addresses.filter((a) => inNetwork(a.ip, c)) : [];
  $: fixedCount = here.filter((a) => a.fixed).length;

  function pick(i: number) { sel = i; ownDns = !!nets[i].dns; }
  function revert() { nets[sel] = copy(originals[sel]); ownDns = !!nets[sel].dns; }

  async function apply() {
    const bad = (ownDns && c.enabled && dnsError) || dhcpProblem(c, originals[sel]);
    if (bad) { toast(bad); return; }
    busy = true;
    try {
      if (await saveDhcp(c, originals[sel])) {
        startRollbackConfirm(`DHCP of ${title(c.name)}`, { onKeep: load, onRevert: load });
      } else {
        toast('The DHCP server does not start with these settings, so they were undone. Check the DHCP options.');
      }
    } catch { toast('Could not apply changes'); }
    finally { busy = false; }
  }

  async function fix(a: AddressRow) {
    busy = true;
    try {
      const taken = await ipTakenBy(a.mac, a.ip);
      if (taken) { toast(taken); return; }
      await reserveIp(a.mac, a.ip, a.name, a.hostId, a.dns);
      toast(`${a.name || a.mac} always gets ${a.ip} now`);
    } catch { toast('Could not save the fixed address'); }
    finally { await refresh(); busy = false; }
  }
  async function unfix(a: AddressRow) {
    busy = true;
    try { await removeReservation(a.mac, a.hostId!); toast(`${a.name || a.mac} no longer has a fixed address`); }
    catch { toast('Could not remove the fixed address'); }
    finally { await refresh(); busy = false; }
  }
  function left(a: AddressRow): string {
    if (!a.leaseIp) return 'not in use now';
    if (a.expires === null) return 'does not expire';
    const m = Math.round(a.expires / 60);
    return m < 60 ? `${m} min left` : m < 2880 ? `${Math.round(m / 60)} h left` : `${Math.round(m / 1440)} days left`;
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">Network</div><h1>DHCP</h1><p>Which addresses and settings devices get when they connect. Changes apply when you press Apply.</p></div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading configuration…</div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else if !c}
  <div class="panel"><div class="panel-b"><p class="hint" style="padding:16px;text-align:center">There is no network on which this router can hand out addresses.</p></div></div>
{:else}
  <div class="seg" role="tablist">
    {#each nets as n, i}<button class:active={i === sel} on:click={() => pick(i)}>{title(n.name)}</button>{/each}
  </div>

  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h"><h2>{title(c.name)} — DHCP Settings</h2><span class="sub">router {c.ipaddr}</span></div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">Hand out addresses<Help text="When on, the router automatically gives each device an address. Turn off only if another device on this network does this. IPv6 is not affected." /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={nets[sel].enabled} /><span class="track"></span><span class="knob"></span></label></div>
      </div>
      {#if c.enabled}
        <div class="form-row">
          <div class="lbl">First address<Help text="Where the range starts, counted from the start of the network: 100 is .100 in a network with mask 255.255.255.0." /></div>
          <div class="ctl"><input type="text" bind:value={nets[sel].start} style="min-width:120px" /></div>
        </div>
        <div class="form-row">
          <div class="lbl">Number of addresses</div>
          <div class="ctl"><input type="text" bind:value={nets[sel].limit} style="min-width:120px" />
            {#if range}<span class="hint">{range.first} – {range.last}</span>{:else}<span class="hint" style="color:var(--warn)">Does not fit in this network</span>{/if}</div>
        </div>
        <div class="form-row">
          <div class="lbl">Lease time<Help text="How long a device keeps its address before renewing: 30m, 12h or 7d. At least 2m." /></div>
          <div class="ctl"><input type="text" bind:value={nets[sel].leasetime} style="min-width:120px" /></div>
        </div>
        <div class="form-row">
          <div class="lbl">Use the router as DNS server<Help text="On: devices ask the router, which passes the question on to the DNS servers of the internet connection. Off: devices get the DNS servers you enter below, for example your own AdGuard Home or Pi-hole." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" checked={!ownDns} on:change={(e) => { ownDns = !e.currentTarget.checked; nets[sel].dns = ownDns ? originals[sel].dns : ''; }} /><span class="track"></span><span class="knob"></span></label></div>
        </div>
        {#if ownDns}
          <DnsFields bind:value={nets[sel].dns} bind:error={dnsError} required example="192.168.1.53"
            primaryHelp="The IPv4 address devices ask for names, for example your own AdGuard Home or Pi-hole."
            secondaryHelp="Optional, for when the primary one does not answer. Devices may use either one at any time, so if the primary one blocks ads, use a second one that does that too." />
        {/if}
        <div class="form-row">
          <div class="lbl">Gateway<Help text="The device that connects this network to the internet. Leave empty for this router." /></div>
          <div class="ctl"><input type="text" bind:value={nets[sel].gateway} placeholder="{c.ipaddr} (this router)" style="min-width:240px" /></div>
        </div>

        <details class="adv" style="margin-top:10px">
          <summary>Advanced DHCP settings</summary>
          <div class="advb">
            <div class="form-row">
              <div class="lbl">Known devices only<Help text="Only devices with a fixed address get one. A new device can connect, but gets no address." /></div>
              <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={nets[sel].knownOnly} /><span class="track"></span><span class="knob"></span></label>
                {#if c.knownOnly && !originals[sel].knownOnly}<span class="hint" style="color:var(--warn)">{fixedCount} of {here.length} devices below {fixedCount === 1 ? 'has' : 'have'} a fixed address. The others lose their connection when their lease ends.</span>{/if}</div>
            </div>
            <div class="form-row">
              <div class="lbl">Search domain<Help text="Added to short names, so 'nas' also finds nas.home.lan. Leave empty for the domain of the router." /></div>
              <div class="ctl"><input type="text" bind:value={nets[sel].domain} placeholder="home.lan" spellcheck="false" style="min-width:240px" /></div>
            </div>
            <div class="form-row">
              <div class="lbl">Time servers (NTP)<Help text="IPv4 addresses separated by a space. Cameras and other devices without internet can get the time from these." /></div>
              <div class="ctl"><input type="text" bind:value={nets[sel].ntp} placeholder={c.ipaddr} spellcheck="false" style="min-width:240px" /></div>
            </div>
            <div class="form-row">
              <div class="lbl">Other subnet mask<Help text="The mask devices get, when it has to differ from the one of this network. Leave empty normally." /></div>
              <div class="ctl"><input type="text" bind:value={nets[sel].netmask} placeholder={c.mask} style="min-width:240px" /></div>
            </div>
            <div class="form-row">
              <div class="lbl">Always hand out (force)<Help text="The router stays quiet when it finds another DHCP server at start. Turn on to hand out addresses anyway. Two servers on one network can give devices wrong settings." /></div>
              <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={nets[sel].force} /><span class="track"></span><span class="knob"></span></label></div>
            </div>
            <div class="form-row">
              <div class="lbl">Other DHCP options<Help text="Number and value, for example 66 with the address of a TFTP server. Separate several values with a comma." /></div>
              <div class="ctl opts">
                {#each c.custom as _, i}
                  <div class="opt">
                    <input type="text" bind:value={nets[sel].custom[i].code} placeholder="66" aria-label="Option number" class="code" />
                    <input type="text" bind:value={nets[sel].custom[i].value} placeholder="192.168.1.10" aria-label="Option value" spellcheck="false" />
                    <button class="btn sm" type="button" on:click={() => (nets[sel].custom = c.custom.filter((_, n) => n !== i))}>Remove</button>
                  </div>
                {/each}
                <button class="btn sm" type="button" on:click={() => (nets[sel].custom = [...c.custom, { code: '', value: '' }])}>+ Add option</button>
              </div>
            </div>
          </div>
        </details>
        <p class="hint" style="margin:10px 0 0">Devices get new settings when they renew their address or reconnect. IPv6 is set on the <a href="#ipv6">IPv6</a> page.</p>
      {/if}
      <div class="form-actions">
        <button class="btn" type="button" on:click={revert} disabled={!dirty || busy}>Revert</button>
        <button class="btn primary" type="button" on:click={apply} disabled={!(dirty || (ownDns && !c.dns)) || busy}>{busy ? 'Applying…' : 'Apply'}</button>
      </div>
    </div>
  </div>

  <div class="panel">
    <div class="panel-h"><h2>Addresses</h2><span class="sub">{here.length} total, {fixedCount} fixed</span></div>
    <div class="panel-b" style="padding:12px 12px 4px">
      {#each here as a (a.mac)}
        <div class="devrow2" style="cursor:default">
          <span class="dn"><b>{a.name || a.mac}</b><small><span class="mono">{a.ip}</span> - <span class="mono">{a.mac}</span></small></span>
          <span class="state">{#if a.fixed}<b>Fixed</b>{' - '}{/if}{a.fixed && a.leaseIp && a.leaseIp !== a.ip ? `has ${a.leaseIp} until it renews` : left(a)}</span>
          {#if a.fixed}
            <button class="btn sm" on:click={() => unfix(a)} disabled={busy || $confirmState.active}>Remove fixed</button>
          {:else}
            <button class="btn sm" on:click={() => fix(a)} disabled={busy || $confirmState.active}>Make fixed</button>
          {/if}
        </div>
      {:else}
        <p class="hint" style="padding:16px;text-align:center">{addresses ? 'No addresses handed out on this network yet.' : 'Reading addresses…'}</p>
      {/each}
      {#if here.length}<p class="hint" style="margin:4px 4px 10px">Choose another fixed address, or a DNS server for one device, under <a href="#devices">Devices</a>.</p>{/if}
    </div>
  </div>
{/if}

<style>
  .state { font-size:12.5px; color:var(--muted); }
  .state b { font-weight:500; color:var(--accent); }
  .opts { flex-direction:column; align-items:flex-start; }
  .opt { display:flex; gap:8px; width:100%; }
  .opt input { min-width:0; flex:1; }
  .opt .code { flex:0 0 90px; }
  @media (max-width:600px) { .devrow2 { flex-wrap:wrap; } .devrow2 .dn { flex-basis:100%; } .state { flex:1; } }
</style>
