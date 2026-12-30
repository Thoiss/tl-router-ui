<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import { loadRoutes, saveRoute, deleteRoute, routeProblem, gatewayHint, isV6, type StaticRoute, type RouteIface } from '../lib/routes';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';

  let routes: StaticRoute[] = [];
  let ifaces: RouteIface[] = [];
  let loading = true;
  let error = '';
  let busy = false;
  let form: StaticRoute | null = null;
  let before: StaticRoute | undefined;   // the route being edited, as saved
  let formEl: HTMLDivElement;

  async function load() {
    try {
      ({ routes, ifaces } = await loadRoutes());
      error = '';
    } catch {
      error = 'Could not read the network configuration.';
    } finally {
      loading = false;
    }
  }
  onMount(load);

  // The router needs a few seconds to put a change into use: read the state again then.
  let later: ReturnType<typeof setTimeout> | undefined;
  function reload() {
    clearTimeout(later);
    later = setTimeout(load, 4000);
    return load();
  }
  onDestroy(() => clearTimeout(later));

  $: hint = form ? gatewayHint(trimmed(form), ifaces) : '';
  $: dirty = !!form && (!before || JSON.stringify(form) !== JSON.stringify(before));

  const trimmed = (r: StaticRoute): StaticRoute => ({ ...r, target: r.target.trim(), gateway: r.gateway.trim(), metric: r.metric.trim() });

  async function open(r?: StaticRoute) {
    before = r;
    form = r ? { ...r } : { id: '', target: '', gateway: '', iface: ifaces.some((i) => i.name === 'lan') ? 'lan' : ifaces[0]?.name ?? '', metric: '', enabled: true, extra: [], active: null };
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
      await reload();   // also puts a switch back when saving failed
      busy = false;
    }
  }
  function save() {
    if (!form) return;
    const r = trimmed(form);
    const bad = before && isV6(before) !== isV6(r)
      ? 'An IPv4 route cannot become an IPv6 route or the other way around. Add a new one instead.'
      : routeProblem(r, routes);
    if (bad) { toast(bad); return; }
    void change('Route to ' + r.target, () => saveRoute(r, before));
  }
  const toggle = (r: StaticRoute) => change('Route to ' + r.target, () => saveRoute({ ...r, enabled: !r.enabled }, r));
  const remove = (r: StaticRoute) => change('Removing the route to ' + r.target, () => deleteRoute(r.id));

  const describe = (r: StaticRoute) =>
    [r.gateway ? `via ${r.gateway}` : 'directly', `on ${r.iface || '?'}`, r.metric && `metric ${r.metric}`, ...r.extra].filter(Boolean).join(' - ');
  $: groups = [
    { title: 'IPv4', items: routes.filter((r) => !isV6(r)) },
    { title: 'IPv6', items: routes.filter(isV6) }
  ].filter((g) => g.items.length);
</script>

<div class="page-head">
  <div><div class="breadcrumb">Network</div><h1>Static Routes</h1><p>Tell the router how to reach a network behind another device, such as a VPN server or a second router.</p></div>
  <button class="btn primary" on:click={() => open()} disabled={loading || !!error}>+ Add route</button>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading configuration…</div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  {#if form}
    <div class="panel" style="margin-bottom:18px" bind:this={formEl}>
      <div class="panel-h"><h2>{before ? 'Change route' : 'Add route'}</h2></div>
      <div class="panel-b">
        <div class="form-row">
          <div class="lbl">Destination<Help text="The network to reach, with its size: 10.0.8.0/24 or fd00:8::/64. Without a size it is a single device." /><small>IPv4 or IPv6 network</small></div>
          <div class="ctl"><input type="text" bind:value={form.target} placeholder="10.0.8.0/24" style="min-width:240px" /></div>
        </div>
        <div class="form-row">
          <div class="lbl">Gateway<Help text="The device that knows the way, for example your VPN server. Leave empty when the network is directly on the interface, such as a VPN tunnel on this router." /><small>Next device on the way</small></div>
          <div class="ctl"><input type="text" bind:value={form.gateway} placeholder="192.168.1.2" style="min-width:240px" /></div>
        </div>
        <div class="form-row">
          <div class="lbl">Interface<Help text="The network of this router that the gateway is on. Usually lan." /></div>
          <div class="ctl"><select bind:value={form.iface}>
            {#if form.iface && !ifaces.some((i) => i.name === form?.iface)}<option value={form.iface}>{form.iface} (missing)</option>{/if}
            {#each ifaces as i}<option value={i.name}>{i.name}{i.up ? '' : ' (down)'}</option>{/each}
          </select></div>
        </div>
        {#if hint}<p class="hint" style="color:var(--warn);margin:4px 0 8px">{hint}</p>{/if}
        <details class="adv" style="margin-top:4px" open={!!form.metric}>
          <summary>Advanced route settings</summary>
          <div class="advb">
            <div class="form-row" style="border:0">
              <div class="lbl">Metric<Help text="With two routes to the same network, the lowest metric wins. Leave empty for the default." /></div>
              <div class="ctl"><input type="text" bind:value={form.metric} placeholder="default" style="min-width:100px" /></div>
            </div>
            {#if form.extra.length}<p class="hint">Also set, and kept as it is: <span class="mono">{form.extra.join(', ')}</span></p>{/if}
          </div>
        </details>
        <div class="form-actions">
          <button class="btn" type="button" on:click={() => (form = null)}>Cancel</button>
          <button class="btn primary" type="button" on:click={save} disabled={!dirty || busy}>{busy ? 'Applying…' : 'Apply'}</button>
        </div>
      </div>
    </div>
  {/if}

  {#each groups as g}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>{g.title} routes</h2><span class="sub">{g.items.length}</span></div>
      <div class="panel-b" style="padding:12px 12px 4px">
        {#each g.items as r (r.id)}
          <div class="devrow2" style="cursor:default">
            <span class="ic"><Icon name="i-route" size={20} /></span>
            <span class="dn"><b class="mono">{r.target || '?'}</b><small title={describe(r)}>{describe(r)}</small></span>
            <span class="state" class:on={r.enabled && r.active} class:bad={r.enabled && r.active === false}>{!r.enabled ? 'Off' : r.active === null ? '' : r.active ? 'Active' : 'Not active'}</span>
            <label class="toggle"><input type="checkbox" checked={r.enabled} disabled={busy} on:change={() => toggle(r)} aria-label="Use the route to {r.target}" /><span class="track"></span><span class="knob"></span></label>
            <button class="btn sm" on:click={() => open(r)} disabled={busy}>Edit</button>
            <button class="btn sm" on:click={() => remove(r)} disabled={busy}>Remove</button>
          </div>
        {/each}
      </div>
    </div>
  {:else}
    <div class="panel"><div class="panel-b"><p class="hint" style="padding:16px;text-align:center">No static routes yet. You only need one for a network that this router does not know by itself.</p></div></div>
  {/each}
  <details class="adv"><summary>Advanced details</summary><div class="advb">Each entry is a <span class="mono">config route</span> or <span class="mono">config route6</span> in <span class="mono">/etc/config/network</span>, the same ones LuCI shows under Network → Routing. Routing rules are only in LuCI. A route does not open the firewall: traffic between zones still needs a forwarding there.</div></details>
{/if}

<style>
  .state { font-size:12.5px; color:var(--muted); white-space:nowrap; }
  .state.on { color:var(--good); }
  .state.bad { color:var(--warn); }
  @media (max-width:600px) { .devrow2 { flex-wrap:wrap; } .devrow2 .dn { flex-basis:calc(100% - 50px); } }
</style>
