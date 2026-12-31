<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import TimeChart from '../components/TimeChart.svelte';
  import SortHead, { sortRows, type Sort } from '../components/SortHead.svelte';
  import { getDevices, getClients, formatBytes, bandName, type Client } from '../lib/net';
  import { getWanPort } from '../lib/wanPort';
  import { getTracked, SERVICE_HINT, type Point, type Tracked } from '../lib/tracker';

  const WINDOW = 60;            // seconds in the graph
  const DEVICE_EVERY = 2;       // read the per-device counters every other second

  // Live rates of one interface ('if:eth1') or device ('dev:AA:…'). Each keeps
  // its own last minute, so switching the graph shows the recent past at once.
  interface Flow { down: Point[]; up: Point[]; peak: number; last: { t: number; down: number; up: number }; }
  const flows = new Map<string, Flow>();
  interface IfRow { key: string; name: string; down: number; up: number; total: number; }
  interface DevRow { key: string; client: Client; down: number | null; up: number | null; total: number | null; }

  let ifRows: IfRow[] = [];
  let devRows: DevRow[] = [];
  let wanDev = '';
  let selected = '';            // defaults to the internet connection
  let picked = false;           // the user chose it
  let query = '';
  let error = '';
  let service: boolean | null = null;
  let now = Date.now() / 1000;
  let clients = new Map<string, Client>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let clientTimer: ReturnType<typeof setInterval> | undefined;

  /** Add a counter reading; `down`/`up` are bytes. Returns the rates in Mbps. */
  function feed(key: string, t: number, down: number, up: number): { down: number; up: number } {
    const f = flows.get(key);
    if (!f) {
      flows.set(key, { down: [], up: [], peak: 0, last: { t, down, up } });
      return { down: 0, up: 0 };
    }
    const dt = t - f.last.t;
    const reset = down < f.last.down || up < f.last.up;
    const d = reset || dt <= 0 ? 0 : ((down - f.last.down) * 8) / dt / 1e6;
    const u = reset || dt <= 0 ? 0 : ((up - f.last.up) * 8) / dt / 1e6;
    const recent = (p: Point) => p[0] >= t - WINDOW - 5;
    f.down = [...f.down.filter(recent), [t, d]];
    f.up = [...f.up.filter(recent), [t, u]];
    f.peak = Math.max(f.peak, d);
    f.last = { t, down, up };
    return { down: d, up: u };
  }

  let sampling = false;
  let ticks = 0;
  async function sample() {
    // On a slow link a read can outlast the 1 s tick; overlapping samples would
    // compute rates from the wrong pair of counters and draw spikes.
    if (sampling) return;
    sampling = true;
    try {
      if (!wanDev) wanDev = await getWanPort();
      const withDevices = ticks++ % DEVICE_EVERY === 0 && service !== false;
      const [devs, tracked] = await Promise.all([
        getDevices().then((v) => ({ v, t: Date.now() / 1000 })),
        withDevices ? getTracked().then((v) => ({ v, t: Date.now() / 1000 })) : null
      ]);
      ifRows = devs.v
        .filter((d) => d.name !== 'lo')
        .map((d) => {
          const key = `if:${d.name}`;
          return { key, name: d.name, ...feed(key, devs.t, d.rxBytes, d.txBytes), total: d.rxBytes + d.txBytes };
        })
        .filter((r) => r.total > 0)
        .sort((a, b) => Number(b.name === wanDev) - Number(a.name === wanDev) || b.total - a.total);
      if (tracked) {
        service = !!tracked.v;
        if (tracked.v) readDevices(tracked.v, tracked.t);
      }
      if (!picked) selected = `if:${wanDev || ifRows[0]?.name || ''}`;
      now = Date.now() / 1000;
      error = '';
    } catch {
      error = 'Could not read traffic counters from the router.';
    } finally {
      sampling = false;
    }
  }

  function readDevices(tracked: Map<string, Tracked>, t: number) {
    const rows: DevRow[] = [];
    for (const [mac, d] of tracked) {
      if (!d.online) continue;
      const key = `dev:${mac}`;
      const client = clients.get(mac) ?? {
        id: mac.replace(/:/g, ''), mac, name: d.name || d.ip || mac, ip: d.ip, kind: 'd-generic',
        band: d.band, signal: 0, online: true, ssid: d.net, port: d.port, first: d.first
      };
      const known = d.down != null && d.up != null;
      const rate = known ? feed(key, t, d.down!, d.up!) : null;
      rows.push({ key, client, down: rate?.down ?? null, up: rate?.up ?? null, total: known ? d.down! + d.up! : null });
    }
    // By volume, not by the momentary rate: rows that swap places every two
    // seconds cannot be read or clicked.
    devRows = rows.sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || a.client.name.localeCompare(b.client.name));
  }

  async function readClients() {
    try { clients = new Map((await getClients()).map((c) => [c.mac, c])); } catch { /* names fall back to the lease */ }
  }

  function select(key: string) { selected = key; picked = true; }

  $: q = query.trim().toLowerCase();
  $: hit = (...v: string[]) => !q || v.some((x) => x.toLowerCase().includes(q));
  $: shownDevs = devRows.filter((r) => hit(r.client.name, r.client.ip, r.client.mac, r.client.mac.replace(/:/g, '-'), r.client.ssid, r.client.port));
  $: shownIfs = ifRows.filter((r) => hit(r.name, r.name === wanDev ? 'internet' : ''));

  // Until a heading is clicked: by volume, with the internet connection first.
  let devSort: Sort | null = null;
  let ifSort: Sort | null = null;
  const where = (c: Client) => (c.band === 'wired' ? `Wired · ${c.port}` : `${c.ssid || 'Wi-Fi'} · ${bandName[c.band]}`);
  const DEV_VALUE: Record<string, (r: DevRow) => string | number | null> = {
    name: (r) => r.client.name, ip: (r) => r.client.ip, conn: (r) => where(r.client),
    down: (r) => r.down, up: (r) => r.up, total: (r) => r.total
  };
  const IF_VALUE: Record<string, (r: IfRow) => string | number | null> = {
    name: (r) => r.name, down: (r) => r.down, up: (r) => r.up, total: (r) => r.total
  };
  // Speeds change all the time. While the mouse is on a list its rows keep their
  // place, so the one you want to click does not move away.
  let hold = '';
  const order: Record<string, { keys: string[]; sort: Sort | null }> = {};
  function arrange<T extends { key: string }>(list: string, rows: T[], sort: Sort | null, value: typeof DEV_VALUE | typeof IF_VALUE, held: string): T[] {
    const was = order[list];
    const at = (r: T) => { const i = was.keys.indexOf(r.key); return i < 0 ? was.keys.length : i; };
    const out = held === list && was?.sort === sort ? [...rows].sort((a, b) => at(a) - at(b))
      : sort ? sortRows(rows, sort.dir, value[sort.by] as unknown as (r: T) => string | number | null, (a, b) => a.key.localeCompare(b.key)) : rows;
    order[list] = { keys: out.map((r) => r.key), sort };
    return out;
  }
  $: devView = arrange('dev', shownDevs, devSort, DEV_VALUE, hold);
  $: ifView = arrange('if', shownIfs, ifSort, IF_VALUE, hold);

  // The same choice as clicking a row, next to the graph. In a fixed order: a
  // list that changes while it is open is hard to use.
  $: ifOptions = sortRows(ifRows, 1, (r) => (r.name === wanDev ? ' ' : r.name), () => 0);
  $: devOptions = sortRows(devRows.filter((r) => r.total != null), 1, (r) => r.client.name, (a, b) => a.key.localeCompare(b.key));
  $: listed = ifOptions.some((r) => r.key === selected) || devOptions.some((r) => r.key === selected);

  $: selDev = devRows.find((r) => r.key === selected);
  $: title = selected.startsWith('dev:') ? (selDev?.client.name ?? selected.slice(4)) : selected.slice(3);
  // `now` changes with every sample: read the selected flow again then.
  $: flow = now ? flows.get(selected) : undefined;
  $: curDown = flow?.down[flow.down.length - 1]?.[1] ?? null;
  $: curUp = flow?.up[flow.up.length - 1]?.[1] ?? null;
  // On the internet connection the router's receive/send IS the household's
  // download/upload, and a device's counters are from the device's side. On any
  // other interface it is not (a LAN port's "received" is a device uploading).
  $: plain = selected.startsWith('dev:') || (!!wanDev && selected === `if:${wanDev}`);
  $: names = plain ? ['Download', 'Upload'] : ['Received', 'Sent'];
  $: series = [
    { name: names[0], slot: 1, points: flow?.down ?? [] },
    { name: names[1], slot: 2, points: flow?.up ?? [] }
  ];

  const mbps = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(1));
  const axis = (v: number) => (v >= 10 || v === 0 ? v.toFixed(0) : String(+v.toFixed(2)));

  onMount(() => {
    readClients().then(sample);
    timer = setInterval(sample, 1000);
    clientTimer = setInterval(readClients, 30000);
  });
  onDestroy(() => { clearInterval(timer); clearInterval(clientTimer); });
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Overview</div>
    <h1>Traffic Monitor</h1>
    <p>Live throughput per device and per interface. Choose what the graph shows above it, or click a row.</p>
  </div>
</div>

{#if error}
  <div class="panel"><div class="panel-b" style="color:var(--crit)">{error}</div></div>
{:else}
  <div class="traffic-big">
    <div class="tbox"><div class="k"><i style="--c:var(--ser-1)"></i> {names[0]}</div><div class="v">{mbps(curDown)}<small> Mbps</small></div></div>
    <div class="tbox"><div class="k"><i style="--c:var(--ser-2)"></i> {names[1]}</div><div class="v">{mbps(curUp)}<small> Mbps</small></div></div>
    <div class="tbox"><div class="k">Peak {names[0].toLowerCase()}</div><div class="v">{mbps(flow?.peak)}<small> Mbps</small></div></div>
    <div class="tbox"><div class="k">Showing</div><div class="v sel" title={title}>{title || '—'}</div></div>
  </div>

  <div class="panel">
    <div class="panel-h" style="flex-wrap:wrap">
      <h2>Throughput</h2>
      <select class="show" aria-label="Show in the graph" value={selected} on:change={(e) => select(e.currentTarget.value)}>
        {#if !listed}<option value={selected}>{title || '—'}</option>{/if}
        <optgroup label="Interfaces">{#each ifOptions as r (r.key)}<option value={r.key}>{r.name}{r.name === wanDev ? ' (internet)' : ''}</option>{/each}</optgroup>
        {#if devOptions.length}<optgroup label="Devices">{#each devOptions as r (r.key)}<option value={r.key}>{r.client.name}</option>{/each}</optgroup>{/if}
      </select>
      <span class="sub" style="margin:0 auto 0 0">last 60 s · Mbps</span>
      <div class="lgd"><span><i style="--c:var(--ser-1)"></i>{names[0]}</span><span><i style="--c:var(--ser-2)"></i>{names[1]}</span></div>
    </div>
    <div class="chartwrap"><TimeChart {series} from={now - WINDOW} to={now} fmt={axis} height={240} label={`Live throughput of ${title}`} /></div>
  </div>

  <div class="find">
    <Icon name="i-search" size={15} />
    <input type="search" bind:value={query} placeholder="Filter by interface, device name, IP or MAC" aria-label="Filter by interface, device name, IP or MAC" spellcheck="false" />
  </div>

  <div class="panel">
    <div class="panel-h"><h2>Devices</h2><span class="sub">{q ? `${shownDevs.length} of ${devRows.length}` : `${devRows.length} online`} · totals since each device connected</span></div>
    <div style="overflow-x:auto">
      <table class="clients pick">
        <thead><tr>
          <SortHead by="name" label="Device" bind:sort={devSort} />
          <SortHead by="ip" label="IP address" bind:sort={devSort} />
          <SortHead by="conn" label="Connection" bind:sort={devSort} />
          <SortHead by="down" label="Download" first={-1} bind:sort={devSort} />
          <SortHead by="up" label="Upload" first={-1} bind:sort={devSort} />
          <SortHead by="total" label="Total transferred" first={-1} bind:sort={devSort} />
        </tr></thead>
        <tbody on:pointerenter={(e) => (hold = e.pointerType === 'mouse' ? 'dev' : '')} on:pointerleave={() => (hold = '')}>
          {#each devView as r (r.key)}
            <!-- The whole row is clickable for the mouse; keyboard users reach the same action via the name button, whose click bubbles up here. -->
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
            <tr class:sel={r.key === selected} class:mute={r.total == null} on:click={() => r.total != null && select(r.key)}>
              <td><div class="cname"><span class="mi"><Icon name={r.client.kind} size={17} /></span><span><button class="ifname" disabled={r.total == null} aria-pressed={r.key === selected}>{r.client.name}</button><small class="mono">{r.client.mac}</small></span></div></td>
              <td class="mono">{r.client.ip || '—'}</td>
              <td class="nw">{where(r.client)}</td>
              {#if r.total == null}
                <td colspan="3" class="hint">Not measurable: shares {r.client.port || 'its port'} with other devices</td>
              {:else}
                <td class="mono nw">{mbps(r.down)} Mbps</td>
                <td class="mono nw">{mbps(r.up)} Mbps</td>
                <td class="mono nw">{formatBytes(r.total)}</td>
              {/if}
            </tr>
          {/each}
          {#if !shownDevs.length}
            <tr class="none"><td colspan="6">{service === false ? `No figures per device. ${SERVICE_HINT}` : devRows.length ? `No devices match “${query.trim()}”.` : service ? 'No devices online.' : 'Collecting counters…'}</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>

  <div class="panel" style="margin-top:16px">
    <div class="panel-h"><h2>Interfaces</h2><span class="sub">{q ? `${shownIfs.length} of ${ifRows.length} · ` : ''}totals since boot</span></div>
    <div style="overflow-x:auto">
      <table class="clients pick">
        <thead><tr>
          <SortHead by="name" label="Interface" bind:sort={ifSort} />
          <SortHead by="down" label="Received" first={-1} bind:sort={ifSort} />
          <SortHead by="up" label="Sent" first={-1} bind:sort={ifSort} />
          <SortHead by="total" label="Total transferred" first={-1} bind:sort={ifSort} />
        </tr></thead>
        <tbody on:pointerenter={(e) => (hold = e.pointerType === 'mouse' ? 'if' : '')} on:pointerleave={() => (hold = '')}>
          {#each ifView as r (r.key)}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
            <tr class:sel={r.key === selected} on:click={() => select(r.key)}>
              <td><button class="ifname" aria-pressed={r.key === selected}>{r.name}</button>{#if r.name === wanDev} <span class="hint">{" · internet"}</span>{/if}</td>
              <td class="mono">{mbps(r.down)} Mbps</td>
              <td class="mono">{mbps(r.up)} Mbps</td>
              <td class="mono">{formatBytes(r.total)}</td>
            </tr>
          {/each}
          {#if !shownIfs.length}
            <tr class="none"><td colspan="4">{ifRows.length ? `No interfaces match “${query.trim()}”.` : 'Collecting counters…'}</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>
  <p class="hint" style="margin-top:12px">Interfaces are counted from the router's side: what it takes in and what it puts out. Devices are counted from theirs, and include traffic inside your home. Wi-Fi devices are measured one by one; a wired device only when it is alone on its LAN port. With hardware flow offloading on, wired figures can read too low.</p>
{/if}

<style>
  .ifname { background: none; border: 0; padding: 0; color: inherit; font: inherit; font-weight: 500; cursor: pointer; text-align: left; }
  .ifname:disabled { cursor: default; }
  .sel.v { font-size: 16px; line-height: 1.6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .show { max-width: min(280px, 100%); font-weight: 500; }
  .nw { white-space: nowrap; }
  tr.mute, tr.none { cursor: default !important; }
  tr.none td { color: var(--muted); padding: 22px; }
  .find { display: flex; align-items: center; gap: 8px; margin: 16px 0 12px; padding: 0 10px; height: 36px; max-width: 420px; background: var(--panel); border: 1px solid var(--line-strong); border-radius: var(--r-ctl); color: var(--muted); }
  .find:focus-within { border-color: var(--accent); }
  .find input { flex: 1; min-width: 0; border: 0; outline: none; background: none; color: var(--ink); font-size: 13px; box-shadow: none; padding: 0; height: 100%; }
</style>
