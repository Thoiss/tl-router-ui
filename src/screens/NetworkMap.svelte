<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import ThroughputPanel from '../components/ThroughputPanel.svelte';
  import InterfaceStatus from '../components/InterfaceStatus.svelte';
  import {
    getBoard, getSysInfo, getWan, formatUptime, isPrivateIp, getPublicIp, wifiDiag,
    bandName, bandStroke, bandClass,
    type BoardInfo, type SysInfo, type WanStatus, type Band
  } from '../lib/net';
  import { getMap, type DecoUnit, type MapClient } from '../lib/deco';

  let loading = true;
  let error = '';
  let board: BoardInfo | null = null;
  let sys: SysInfo | null = null;
  let wan: WanStatus | null = null;
  let clients: MapClient[] = [];
  let units: DecoUnit[] = []; // of a Deco mesh, if there is one
  let publicIp: string | null = null; // only looked up when the WAN address is private/CGNAT
  let diag = ''; // why Wi-Fi classification failed, if it did
  let selected: string = 'router'; // 'router' | 'internet' | client id | MAC of a Deco unit
  let expandedBand: string | null = null; // which hub (band, or MAC of a Deco unit) is expanded on the map
  let timer: ReturnType<typeof setInterval> | undefined;

  async function loadAll() {
    try {
      const [b, s, w, c] = await Promise.all([getBoard(), getSysInfo(), getWan(), getMap(true)]);
      board = b; sys = s; wan = w; clients = c.clients; units = c.units; diag = wifiDiag;
      error = '';
      if (isPrivateIp(w.ipv4)) publicIp = await getPublicIp();
    } catch (e) {
      error = 'Could not read status from the router. Check the connection and try again.';
    } finally {
      loading = false;
    }
  }
  async function refreshLight() {
    try {
      const [s, w, c] = await Promise.all([getSysInfo(), getWan(), getMap()]);
      sys = s; wan = w; clients = c.clients; units = c.units; diag = wifiDiag;
    } catch { /* keep last good values */ }
  }

  onMount(() => {
    // CPU usage needs two samples; refresh once more after a second so the
    // tile doesn't wait for the first 5 s poll.
    loadAll().then(() => setTimeout(refreshLight, 1000));
    timer = setInterval(refreshLight, 5000);
  });
  onDestroy(() => clearInterval(timer));

  // ---- topology geometry ----
  // The map groups devices by band into "hubs" so it stays readable no matter
  // how many clients there are. A hub can be expanded to reveal its devices.
  const VW = 800, RX = 400, Y = 360;
  const BAND_ORDER: Band[] = ['5', '24', '6', 'wired', '?'];
  const HUB_SPREAD = 660, DEV_SPREAD = 720, DEV_PER_ROW = 8, ROW_GAP = 92;

  // Build the list of non-empty band groups, in a stable display order.
  // Behind a Deco mesh every unit is a hub too, with its own devices.
  interface Hub { band: string; name: string; stroke: string; items: MapClient[]; unit?: DecoUnit; }
  $: groups = [
    ...BAND_ORDER
      .map((band): Hub => ({ band, name: bandName[band], stroke: bandStroke[band], items: clients.filter((c) => !c.deco && c.band === band) }))
      .filter((g) => g.items.length > 0),
    ...units.map((unit): Hub => ({
      band: unit.mac, name: unit.name, unit, items: clients.filter((c) => c.deco === unit.mac),
      stroke: unit.online ? 'var(--accent)' : 'var(--muted)'
    }))
  ];

  // Devices revealed under the currently expanded hub.
  $: expandedItems = groups.find((g) => g.band === expandedBand)?.items ?? [];
  $: expandedRows = Math.ceil(expandedItems.length / DEV_PER_ROW) || 0;
  // Taller canvas only when a hub is expanded and spills onto extra rows.
  // 100 = room for the first device row AND its name label (label sits 40 below
  // the node; with 70 the last row's names fell outside the viewBox and were clipped).
  $: svgH = 470 + (expandedBand ? 100 + Math.max(0, expandedRows - 1) * ROW_GAP : 0);

  function spreadX(i: number, n: number, spread: number) {
    return n <= 1 ? RX : RX - spread / 2 + (spread / (n - 1)) * i;
  }
  function hubX(i: number, n: number) {
    return spreadX(i, n, HUB_SPREAD);
  }
  function devX(i: number, n: number) {
    const col = i % DEV_PER_ROW;
    const row = Math.floor(i / DEV_PER_ROW);
    const len = Math.min(DEV_PER_ROW, n - row * DEV_PER_ROW);
    return spreadX(col, len, DEV_SPREAD);
  }
  function devY(i: number) {
    return Y + 150 + Math.floor(i / DEV_PER_ROW) * ROW_GAP;
  }
  function toggleBand(b: string) {
    expandedBand = expandedBand === b ? null : b;
    if (units.some((u) => u.mac === b)) selected = b;
  }
  // Names of units can be long; keep neighbours from running into each other.
  function hubLabel(name: string, n: number) {
    const max = Math.max(8, Math.floor((n > 1 ? HUB_SPREAD / (n - 1) : HUB_SPREAD) / 6.5));
    return name.length > max ? name.slice(0, max - 1) + '…' : name;
  }
  const uplink = (u: DecoUnit) => !u.online ? 'Offline' : u.main ? 'Router' : u.uplink === 'cable' ? 'Wired' : u.uplink === 'wifi' ? 'Wi-Fi' : '—';

  function bars(sig: number) {
    return [1, 2, 3, 4].map((n) => n <= sig);
  }
  // A value, not a function: the panel has to follow when another device is chosen.
  $: selectedClient = clients.find((c) => c.id === selected) || null;
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Overview</div>
    <h1>Network Map</h1>
    <p>Live view of your router, the internet connection, connected devices and every interface.</p>
  </div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="text-align:center;color:var(--muted);padding:48px">Reading status from the router…</div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px">
    <p style="color:var(--crit);margin:0 0 14px">{error}</p>
    <button class="btn primary" on:click={() => { loading = true; loadAll(); }}>Retry</button>
  </div></div>
{:else}
  <div class="tiles">
    <div class="tile">
      <div class="k"><Icon name="i-wan" size={15} /> Internet</div>
      <div class="v" style="font-size:16px;margin-top:11px;color:{wan?.up ? 'var(--good)' : 'var(--crit)'}">{wan?.up ? 'Connected' : 'Offline'}</div>
      {#if isPrivateIp(wan?.ipv4)}
        <div class="hint mono" style="margin-top:4px">{publicIp ?? wan?.ipv4}</div>
        <div class="hint" style="margin-top:2px">behind carrier NAT</div>
      {:else}
        <div class="hint mono" style="margin-top:4px">{wan?.ipv4 ?? '—'}</div>
      {/if}
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-clients" size={15} /> Clients</div>
      <div class="v">{clients.length} <small>online</small></div>
      {#if diag && clients.length && clients.every((c) => c.band === '?')}
        <div class="hint" style="margin-top:4px" title={diag}>Wi-Fi status unavailable: {diag}</div>
      {/if}
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-cpu" size={15} /> CPU</div>
      {#if sys?.cpuUsedPct != null}
        <div class="v">{sys.cpuUsedPct}<small>%</small></div>
      {:else}
        <div class="v">—</div>
      {/if}
      <div class="meter"><i style="width:{sys?.cpuUsedPct ?? 0}%"></i></div>
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-mem" size={15} /> Memory</div>
      <div class="v">{sys?.memUsedPct ?? 0}<small>%</small></div>
      <div class="meter"><i style="width:{sys?.memUsedPct ?? 0}%"></i></div>
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-clock" size={15} /> Uptime</div>
      <div class="v" style="font-size:16px;margin-top:11px">{formatUptime(sys?.uptimeSec ?? 0)}</div>
    </div>
  </div>

  <div class="grid map-grid">
    <div class="panel">
      <div class="panel-h"><h2>Topology</h2><span class="sub">{wan?.device || 'wan'}</span></div>
      <div class="mapwrap">
        <svg class="topo" viewBox="0 0 {VW} {svgH}" role="img" aria-label="Network topology">
          <!-- internet → router link -->
          <line class="link ilink" x1="400" y1="82" x2="400" y2="165" stroke-width="2.5" />
          <!-- router → band hub links -->
          {#each groups as g, i}
            <path class="link" d={`M400,245 C400,300 ${hubX(i, groups.length)},300 ${hubX(i, groups.length)},${Y - 34}`} stroke={g.stroke} stroke-width="2.5" stroke-dasharray={g.unit && (!g.unit.online || g.unit.uplink === 'wifi') ? '2 7' : undefined} />
          {/each}
          <!-- expanded hub → device links -->
          {#each expandedItems as c, i}
            <path class="link" d={`M${hubX(groups.findIndex((g) => g.band === expandedBand), groups.length)},${Y + 34} C${hubX(groups.findIndex((g) => g.band === expandedBand), groups.length)},${Y + 110} ${devX(i, expandedItems.length)},${devY(i) - 70} ${devX(i, expandedItems.length)},${devY(i) - 26}`} stroke={bandStroke[c.band]} stroke-width="2" opacity="0.8" />
          {/each}

          <!-- internet -->
          <g class="node" class:sel={selected === 'internet'} role="button" tabindex="0"
             on:click={() => (selected = 'internet')} on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = 'internet'; } }}>
            <circle class="nbg" cx="400" cy="52" r="30" />
            <use class="inet-ic" href="#d-cloud" x="384" y="36" width="32" height="32" />
            <text x="400" y="100" text-anchor="middle" font-size="12">Internet</text>
          </g>
          <!-- router -->
          <g class="node" class:sel={selected === 'router'} role="button" tabindex="0"
             on:click={() => (selected = 'router')} on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = 'router'; } }}>
            <circle class="nbg-router" cx="400" cy="205" r="40" />
            <use class="router-ic" href="#d-router" x="378" y="183" width="44" height="44" />
            <text x="400" y="268" text-anchor="middle" font-size="12.5" font-weight="700">{board?.model ?? 'Router'}</text>
          </g>
          <!-- band hubs -->
          {#each groups as g, i}
            <g class="node" class:sel={expandedBand === g.band} role="button" tabindex="0"
               aria-label={`${g.name} — ${g.items.length} devices`} aria-pressed={expandedBand === g.band}
               on:click={() => toggleBand(g.band)}
               on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBand(g.band); } }}>
              <circle class="nbg hub" cx={hubX(i, groups.length)} cy={Y} r="30" style="--band:{g.stroke}" />
              <text class="hubn" style="--band:{g.stroke}" x={hubX(i, groups.length)} y={Y + (g.unit ? 17 : 6)} text-anchor="middle" font-size={g.unit ? 15 : 18} font-weight="700">{g.items.length}</text>
              {#if g.unit}<use href="#i-deco" x={hubX(i, groups.length) - 11} y={Y - 21} width="22" height="22" color={g.stroke} />{/if}
              <text class="nlabel" x={hubX(i, groups.length)} y={Y + 50} text-anchor="middle" font-size="11">{hubLabel(g.name, groups.length)}</text>
            </g>
          {/each}
          <!-- expanded devices -->
          {#each expandedItems as c, i}
            <g class="node" class:sel={selected === c.id} role="button" tabindex="0" aria-label={c.name}
               on:click={() => (selected = c.id)} on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = c.id; } }}>
              <circle class="nbg" cx={devX(i, expandedItems.length)} cy={devY(i)} r="24" />
              <use href={'#' + c.kind} x={devX(i, expandedItems.length) - 13} y={devY(i) - 13} width="26" height="26" color={bandStroke[c.band]} />
              <text class="nlabel" x={devX(i, expandedItems.length)} y={devY(i) + 40} text-anchor="middle" font-size="10.5">{c.name.split(' ')[0]}</text>
            </g>
          {/each}
        </svg>
        <div class="legend">
          <span><i class="lg" style="background:var(--band-5)"></i> 5 GHz</span>
          <span><i class="lg" style="background:var(--band-24)"></i> 2.4 GHz</span>
          <span><i class="lg" style="background:var(--band-wired)"></i> Wired</span>
          <span style="opacity:.8">{expandedBand ? 'Tap a hub to collapse' : 'Tap a hub to expand'}</span>
          {#if units.some((u) => u.uplink === 'wifi')}<span style="opacity:.8">Dotted: Deco linked by Wi-Fi</span>{/if}
        </div>
      </div>
    </div>

    <div class="side">
    <div class="panel detail">
      <div class="panel-h"><h2>{selected === 'router' ? 'This router' : selected === 'internet' ? 'Internet' : units.some((u) => u.mac === selected) ? 'Deco unit' : 'Device'}</h2></div>
      <div class="panel-b">
        {#if selected === 'router'}
          <div class="big"><div class="devicon"><Icon name="d-router" size={24} /></div><div><b>{board?.model}</b><div class="m">{board?.hostname}</div></div></div>
          <div class="kv"><span class="l">Firmware</span><span class="r">{board?.firmware}</span></div>
          <div class="kv"><span class="l">WAN IP</span><span class="r">{wan?.ipv4 ?? '—'}</span></div>
          <div class="kv"><span class="l">Gateway</span><span class="r">{wan?.gateway ?? '—'}</span></div>
          <div class="kv"><span class="l">Uptime</span><span class="r">{formatUptime(sys?.uptimeSec ?? 0)}</span></div>
          <div class="kv"><span class="l">Clients</span><span class="r">{clients.length} online</span></div>
        {:else if selected === 'internet'}
          <div class="big"><div class="devicon"><Icon name="d-cloud" size={24} /></div><div><b>WAN · {wan?.up ? 'Connected' : 'Offline'}</b><div class="m">{wan?.proto}</div></div></div>
          {#if isPrivateIp(wan?.ipv4)}
            <div class="kv"><span class="l">Public IP</span><span class="r">{publicIp ?? '—'}</span></div>
            <div class="kv"><span class="l">Router WAN IP</span><span class="r">{wan?.ipv4}</span></div>
            <div class="hint" style="margin:6px 0 10px">Your internet provider puts this router behind carrier-grade NAT (the WAN address is private). Port forwarding, DMZ and Dynamic DNS can't be reached from the internet on this connection; a VPN such as Tailscale or WireGuard with an outside peer still works.</div>
          {:else}
            <div class="kv"><span class="l">Public IP</span><span class="r">{wan?.ipv4 ?? '—'}</span></div>
          {/if}
          <div class="kv"><span class="l">Gateway</span><span class="r">{wan?.gateway ?? '—'}</span></div>
          <div class="kv"><span class="l">DNS</span><span class="r">{wan?.dns?.join(' · ') || '—'}</span></div>
          <div class="kv"><span class="l">Uptime</span><span class="r">{formatUptime(wan?.uptimeSec ?? 0)}</span></div>
        {:else if units.some((u) => u.mac === selected)}
          {@const u = units.find((x) => x.mac === selected)!}
          <div class="big"><div class="devicon"><Icon name="i-deco" size={24} /></div><div><b>{u.name}</b><div class="m mono">{u.mac}</div></div></div>
          <div class="kv"><span class="l">Model</span><span class="r">{u.model}</span></div>
          <div class="kv"><span class="l">IP address</span><span class="r">{u.ip || '—'}</span></div>
          <div class="kv"><span class="l">Connected by</span><span class="r">{uplink(u)}</span></div>
          <div class="kv"><span class="l">Firmware</span><span class="r">{u.firmware || '—'}</span></div>
          <div class="kv"><span class="l">Clients</span><span class="r">{clients.filter((c) => c.deco === u.mac).length} online</span></div>
          <p class="hint" style="margin:10px 0 0"><a href="#deco">Open Deco</a></p>
        {:else if selectedClient}
          {@const c = selectedClient}
          <div class="big"><div class="devicon"><Icon name={c!.kind} size={24} /></div><div><b>{c!.name}</b><div class="m mono">{c!.mac}</div></div></div>
          <div class="kv"><span class="l">Connection</span><span class="r"><span class="bandchip {bandClass[c!.band]}">{c!.link === 'wifi' ? 'Wireless' : bandName[c!.band]}</span></span></div>
          {#if c!.ssid}<div class="kv"><span class="l">Network</span><span class="r">{c!.ssid}</span></div>{/if}
          <div class="kv"><span class="l">IP address</span><span class="r">{c!.ip}</span></div>
          {#if c!.deco}<div class="kv"><span class="l">Deco unit</span><span class="r">{c!.sure ? '' : 'Probably '}{units.find((u) => u.mac === c!.deco)?.name ?? '—'}</span></div>
          {:else}<div class="kv"><span class="l">Signal</span><span class="r"><span class="sig">{#each bars(c!.signal) as on, bi}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}</span></span></div>{/if}
        {:else}
          <p class="hint">Select a device on the map.</p>
        {/if}
      </div>
    </div>
    <ThroughputPanel />
    </div>
  </div>

  <InterfaceStatus />
{/if}

<style>
  .side { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
</style>
