<script lang="ts">
  // On the LAN page: which port belongs to which network, and the networks themselves.
  import { onDestroy, onMount, tick } from 'svelte';
  import Help from './Help.svelte';
  import Icon from './Icon.svelte';
  import { MAIN, loadNetworks, movePorts, createNetwork, updateNetwork, removeNetwork, networkProblem, portsProblem, freeAddress,
    type LanSetup, type LanNet, type NetForm } from '../lib/networks';
  import { getAllClients, getInterfaces, type Client, type IfaceStatus } from '../lib/net';
  import { toast } from '../lib/toast';
  import { confirmState, startRollbackConfirm } from '../lib/confirm';

  let setup: LanSetup | null = null;
  let clients: Client[] = [];
  let status: IfaceStatus[] = [];
  let error = false;
  let busy = false;
  let to: Record<string, string> = {};   // port -> network, as chosen on screen
  let form: NetForm | null = null;
  let before: LanNet | undefined;        // the network being edited
  let formWas = '';
  let formEl: HTMLDivElement;

  async function load() {
    try {
      const s = await loadNetworks();
      setup = s;
      to = Object.fromEntries(s.ports.map((p) => [p.name, p.net]));
      error = false;
    } catch { error = true; }
    // Only to help recognise a port: not worth an error or a wait.
    void getAllClients().then((c) => (clients = c), () => {});
    void getInterfaces().then((i) => (status = i), () => {});
  }
  onMount(load);

  // Links and devices need a few seconds after a change: read them again then.
  let later: ReturnType<typeof setTimeout> | undefined;
  function reload() {
    clearTimeout(later);
    later = setTimeout(() => { if (!moved.length) void load(); }, 5000);
    return load();
  }
  onDestroy(() => clearTimeout(later));

  $: wait = busy || $confirmState.active;
  $: moved = setup ? setup.ports.filter((p) => to[p.name] !== p.net) : [];
  $: dirty = !!form && (!before || JSON.stringify(form) !== formWas);

  function portInfo(name: string, all: Client[], st: IfaceStatus[]): string {
    const s = st.find((x) => x.name === name);
    const here = all.filter((c) => c.port === name && c.online).map((c) => c.name || c.mac);
    const link = !s ? '' : s.state === 'connected' ? s.speed || 'Connected' : 'Nothing connected';
    return [link, here.slice(0, 2).join(', ') + (here.length > 2 ? ` and ${here.length - 2} more` : '')].filter(Boolean).join(' · ');
  }
  function describe(n: LanNet): string {
    return [
      n.ports.length ? n.ports.join(', ') : 'no ports',
      n.wifi.length && `Wi-Fi ${[...new Set(n.wifi)].join(', ')}`,
      !n.zone ? 'not in a firewall zone' : !n.internet && 'no internet',
      n.name !== MAIN && n.zone && (n.toMain ? `can reach ${MAIN}` : `separated from ${MAIN}`)
    ].filter(Boolean).join(' · ');
  }

  async function open(n?: LanNet) {
    if (!setup) return;
    before = n;
    form = n
      ? { name: n.name, ipaddr: n.ipaddr, netmask: n.netmask, dhcp: !!n.dhcp, ports: [], internet: n.internet, fromMain: n.fromMain, toMain: n.toMain, separate: false }
      : { name: '', ipaddr: freeAddress(setup), netmask: '255.255.255.0', dhcp: true, ports: [], internet: true, fromMain: false, toMain: false, separate: false };
    formWas = JSON.stringify(form);
    await tick();
    formEl?.scrollIntoView({ block: 'nearest' });
    formEl?.querySelector('input')?.focus();
  }

  /** Every change goes live on trial: it is undone unless the user keeps it. */
  async function change(label: string, fn: () => Promise<void>) {
    busy = true;
    try {
      await fn();
      form = null;
      startRollbackConfirm(label, { onKeep: reload, onRevert: reload });
    } catch {
      toast('Could not apply changes');
    } finally {
      await reload();
      busy = false;
    }
  }
  function applyPorts() {
    const s = setup;
    if (!s) return;
    const bad = portsProblem(s, to);
    if (bad) { toast(bad); return; }
    const changed = Object.fromEntries(moved.map((p) => [p.name, to[p.name]]));
    void change('Ports', () => movePorts(s, changed));
  }
  function save() {
    const s = setup, b = before;
    if (!form || !s) return;
    const f = { ...form, name: form.name.trim().toLowerCase(), ipaddr: form.ipaddr.trim(), netmask: form.netmask.trim() };
    const bad = networkProblem(s, f, b);
    if (bad) { toast(bad); return; }
    void change('Network ' + f.name, () => (b ? updateNetwork(s, b, f) : createNetwork(s, f)));
  }
  function remove(n: LanNet) {
    const s = setup;
    if (!s) return;
    if (!confirm(`Remove the network ${n.name}?${n.ports.length ? ` ${n.ports.join(', ')} goes back to ${MAIN}, so devices on it can reach your other devices again.` : ''} Its DHCP and firewall settings are removed too.`)) return;
    void change('Removing the network ' + n.name, () => removeNetwork(s, n));
  }
  const LOCKED = {
    vlan: 'This router divides its ports with VLANs. Change those in LuCI, under Network → Interfaces → Devices.',
    switch: 'This router has an older type of switch. Change its ports in LuCI, under Network → Switch.',
    bridge: `The network ${MAIN} is not a bridge, so ports cannot be moved here.`
  };
  $: shared = before?.shares.length && !form?.separate;
</script>

{#if error}
  <div class="panel top"><div class="panel-b" style="text-align:center;padding:30px"><p style="color:var(--crit);margin:0 0 14px">Could not read the networks.</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else if setup}
  <div class="panel top">
    <div class="panel-h"><h2>Ports</h2><span class="sub">{setup.ports.length}</span></div>
    <div class="panel-b">
      {#if setup.locked}
        <p class="hint" style="margin:0 0 8px">{LOCKED[setup.locked]}</p>
      {/if}
      {#each setup.ports as p (p.name)}
        <div class="form-row">
          <div class="lbl"><span class="mono">{p.name}</span><small>{portInfo(p.name, clients, status)}</small></div>
          <div class="ctl">
            <select bind:value={to[p.name]} disabled={wait || !!setup.locked} aria-label="Network of port {p.name}">
              {#if !p.net}<option value="">Not used</option>{/if}
              {#each setup.nets as n}<option value={n.name}>{n.name}</option>{/each}
            </select>
            {#if to[p.name] !== p.net}<span class="hint" style="color:var(--accent)">was {p.net || 'not used'}</span>{/if}
          </div>
        </div>
      {:else}
        {#if !setup.locked}<p class="hint" style="margin:0">No LAN ports found.</p>{/if}
      {/each}
      {#if moved.length}
        <p class="hint" style="margin:8px 0 0">Unplug a device from a moved port for a moment, so that it asks for a new address. Do not move the port of the computer you are using now.</p>
      {/if}
      {#if !setup.locked}
        <div class="form-actions">
          <button class="btn" type="button" on:click={() => setup && (to = Object.fromEntries(setup.ports.map((p) => [p.name, p.net])))} disabled={!moved.length || wait}>Revert</button>
          <button class="btn primary" type="button" on:click={applyPorts} disabled={!moved.length || wait}>{busy ? 'Applying…' : 'Apply'}</button>
        </div>
      {/if}
    </div>
  </div>

  <div class="panel top">
    <div class="panel-h"><h2>Networks</h2><button class="btn sm add" on:click={() => open()} disabled={wait}>+ Add network</button></div>
    <div class="panel-b" style="padding:12px 12px 4px">
      {#each setup.nets as n (n.name)}
        <div class="devrow2" style="cursor:default">
          <span class="ic"><Icon name="i-lan" size={20} /></span>
          <span class="dn"><b>{n.name}</b> <span class="mono hint">{n.ipaddr}</span><small title={describe(n)}>{describe(n)}</small></span>
          {#if n.name === MAIN}
            <span class="hint">Main network</span>
          {:else}
            <button class="btn sm" on:click={() => open(n)} disabled={wait}>Edit</button>
            <button class="btn sm" on:click={() => remove(n)} disabled={wait || n.wifi.length > 0} title={n.wifi.length ? 'A Wi-Fi network uses it. Remove that first.' : ''}>Remove</button>
          {/if}
        </div>
      {/each}
    </div>
  </div>

  {#if form}
    <div class="panel top" bind:this={formEl}>
      <div class="panel-h"><h2>{before ? `Change ${before.name}` : 'Add network'}</h2></div>
      <div class="panel-b">
        {#if !before}
          <div class="form-row">
            <div class="lbl">Name<Help text="A short name, for example iptv or iot. It cannot be changed later." /></div>
            <div class="ctl"><input type="text" bind:value={form.name} placeholder="iptv" maxlength="11" autocapitalize="off" spellcheck="false" /></div>
          </div>
        {/if}
        <div class="form-row">
          <div class="lbl">Router address<Help text="The address of the router on this network. It has to be a different range than your other networks: 192.168.20.1 next to 192.168.1.1." /></div>
          <div class="ctl"><input type="text" bind:value={form.ipaddr} /></div>
        </div>
        <div class="form-row">
          <div class="lbl">Subnet mask</div>
          <div class="ctl"><input type="text" bind:value={form.netmask} /></div>
        </div>
        {#if !before}
          <div class="form-row">
            <div class="lbl">Hand out addresses<Help text="Devices on this network get their address from the router (DHCP). Leave on unless every device has a fixed address." /></div>
            <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={form.dhcp} aria-label="Hand out addresses" /><span class="track"></span><span class="knob"></span></label></div>
          </div>
          {#if !setup.locked && setup.ports.length}
            <div class="form-row">
              <div class="lbl">Ports<Help text="The ports that go to this network. Everything connected to such a port, also behind a switch, is on this network." /></div>
              <div class="ctl ports">
                {#each setup.ports as p (p.name)}
                  <label><input type="checkbox" value={p.name} bind:group={form.ports} /> <span class="mono">{p.name}</span> <span class="hint">{[p.net && p.net !== MAIN ? `now ${p.net}` : '', portInfo(p.name, clients, status)].filter(Boolean).join(' · ')}</span></label>
                {/each}
              </div>
            </div>
          {/if}
        {/if}

        {#if before?.shares.length}
          <div class="form-row">
            <div class="lbl">Own firewall zone<Help text="Networks in the same zone share their firewall rules. With its own zone you choose here what this network can reach." /><small>Now shared with {before.shares.join(', ')}</small></div>
            <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={form.separate} aria-label="Own firewall zone" /><span class="track"></span><span class="knob"></span></label></div>
          </div>
        {/if}
        {#if !shared}
          <div class="form-row">
            <div class="lbl">Internet access</div>
            <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={form.internet} disabled={!setup.wanZone} aria-label="Internet access" /><span class="track"></span><span class="knob"></span></label></div>
          </div>
          <div class="form-row">
            <div class="lbl">Reachable from {MAIN}<Help text="Your own devices can open connections to this network, for example to control a TV box from your phone. Not the other way around. Apps that search the network for a device may still not find it." /></div>
            <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={form.fromMain} disabled={!setup.mainZone} aria-label="Reachable from {MAIN}" /><span class="track"></span><span class="knob"></span></label></div>
          </div>
          <div class="form-row">
            <div class="lbl">Can reach {MAIN}<Help text="Devices on this network can open connections to your own devices. Leave off to keep them separated." /></div>
            <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={form.toMain} disabled={!setup.mainZone} aria-label="Can reach {MAIN}" /><span class="track"></span><span class="knob"></span></label>
              {#if form.toMain}<span class="hint" style="color:var(--warn)">This network is not separated from your own devices.</span>{/if}</div>
          </div>
        {/if}
        {#if before}<p class="hint" style="margin:8px 0 0">Choose its ports above. The addresses it hands out are on the <a href="#dhcp">DHCP</a> page.</p>{/if}
        <div class="form-actions">
          <button class="btn" type="button" on:click={() => (form = null)}>Cancel</button>
          <button class="btn primary" type="button" on:click={save} disabled={!dirty || wait}>{busy ? 'Applying…' : 'Apply'}</button>
        </div>
      </div>
    </div>
  {/if}

  <details class="adv" style="max-width:720px"><summary>Advanced details</summary><div class="advb">A network is a <span class="mono">config interface</span> on its own bridge (<span class="mono">br-name</span>) in <span class="mono">/etc/config/network</span>, with a pool in <span class="mono">/etc/config/dhcp</span> and a zone in <span class="mono">/etc/config/firewall</span>. A new zone only lets devices ask the router for an address and names (DHCP and DNS): they cannot open this page. Several networks over one cable (VLANs) are set in LuCI.</div></details>
{/if}

<style>
  .top { max-width:720px; margin-top:18px; }
  .add { margin-left:auto; }
  .ports { flex-direction:column; align-items:flex-start; gap:6px; }
  .ports label { font-size:13px; cursor:pointer; }
  @media (max-width:600px) { .devrow2 { flex-wrap:wrap; } .devrow2 .dn { flex-basis:calc(100% - 50px); } }
</style>
