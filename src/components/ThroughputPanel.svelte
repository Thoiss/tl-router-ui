<script lang="ts">
  // Internet throughput over the past hour or day, from the router's own history.
  import { onMount, onDestroy } from 'svelte';
  import TimeChart from './TimeChart.svelte';
  import { getThroughput, SERVICE_HINT, type Throughput } from '../lib/tracker';

  const RANGES = [{ min: 60, label: '1 h' }, { min: 1440, label: '24 h' }];
  let minutes = 60;
  let data: Throughput | null = null;
  let loaded = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function load() {
    const want = minutes;
    const r = await getThroughput(want);
    if (want !== minutes) return;      // another range was picked meanwhile
    data = r; loaded = true;
  }
  function pick(m: number) { minutes = m; load(); }
  onMount(() => { load(); timer = setInterval(load, 30000); });
  onDestroy(() => clearInterval(timer));

  $: series = data ? [
    { name: 'Download', slot: 1, points: data.down },
    { name: 'Upload', slot: 2, points: data.up }
  ] : [];
  const mbps = (v: number) => (v >= 10 || v === 0 ? v.toFixed(0) : v.toFixed(1));
</script>

<div class="panel">
  <div class="panel-h">
    <h2>Throughput</h2><span class="sub" style="margin:0 auto 0 0">Mbps</span>
    <div class="seg sm">
      {#each RANGES as r}<button class:active={minutes === r.min} aria-pressed={minutes === r.min} on:click={() => pick(r.min)}>{r.label}</button>{/each}
    </div>
  </div>
  {#if data}
    <div class="chartwrap">
      <TimeChart {series} from={data.now - minutes * 60} to={data.now} fmt={mbps} height={150} pad={36} label="Internet download and upload over time" />
    </div>
    <div class="legend"><span><i class="lg" style="background:var(--ser-1)"></i> Download</span><span><i class="lg" style="background:var(--ser-2)"></i> Upload</span></div>
  {:else}
    <div class="panel-b hint">{loaded ? `No history. ${SERVICE_HINT}` : 'Reading history…'}</div>
  {/if}
</div>
