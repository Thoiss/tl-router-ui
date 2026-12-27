<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { getLog, mergeLog, LOG_LEVELS, logLevelClass, logTimeMs, formatClock, type LogEntry } from '../lib/net';

  let entries: LogEntry[] = [];
  let loading = true;
  let error = '';
  let query = '';
  let maxLevel = 7; // 7=all, 4=warnings+, 3=errors only
  let follow = true;
  let copied = false;
  let listEl: HTMLDivElement;
  let atBottom = true;   // scrolled up = reading: stay there, new lines wait below
  let seen = 0;          // id of the newest line when the bottom was last in view
  let timer: ReturnType<typeof setInterval> | undefined;

  const LINES = 300, MAX_LINES = 5000;   // read per refresh / kept while reading

  function onScroll() {
    atBottom = !listEl || listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 8;
    if (atBottom) seen = entries.at(-1)?.id ?? 0;
  }
  function toBottom() {
    listEl?.scrollTo({ top: listEl.scrollHeight });
    onScroll();
  }

  async function load() {
    try {
      const read = await getLog(LINES);
      onScroll();   // where is the reader right now?
      const stick = atBottom;
      // Old lines only go while the bottom is in view: dropping them above the
      // reader would move the text.
      entries = mergeLog(entries, read).slice(stick ? -LINES : -MAX_LINES);
      error = '';
      loading = false;
      await tick();
      if (stick) toBottom();
    } catch {
      error = 'Could not read the system log from the router.';
    } finally {
      loading = false;
    }
  }

  $: filtered = entries.filter(
    (e) => e.priority <= maxLevel && (!query || e.msg.toLowerCase().includes(query.toLowerCase()))
  );

  $: waiting = atBottom ? 0 : filtered.filter((e) => e.id > seen).length;

  // Another filter means another list: keep showing its end if that was in view.
  async function filterChanged() {
    const stick = atBottom;
    await tick();
    if (stick) toBottom(); else onScroll();
  }

  async function copyVisible() {
    const text = filtered.map((e) => `${formatClock(logTimeMs(e.time))} ${LOG_LEVELS[e.priority] ?? ''} ${e.msg}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch { /* clipboard blocked */ }
  }

  onMount(() => {
    load();
    timer = setInterval(() => { if (follow) load(); }, 3000);
  });
  onDestroy(() => clearInterval(timer));
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">System</div>
    <h1>System Log</h1>
    <p>Live kernel and system messages from the router (<code>logread</code> over ubus).</p>
  </div>
</div>

<div class="panel">
  <div class="panel-h" style="flex-wrap:wrap;gap:12px">
    <h2>Log</h2>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-left:auto">
      <input type="text" bind:value={query} on:input={filterChanged} placeholder="Filter messages…" style="min-width:180px" />
      <select bind:value={maxLevel} on:change={filterChanged}>
        <option value={7}>All levels</option>
        <option value={4}>Warnings &amp; errors</option>
        <option value={3}>Errors only</option>
      </select>
      <label class="followlbl"><input type="checkbox" bind:checked={follow} /> Follow</label>
      <button class="btn" on:click={load}>Refresh</button>
      <button class="btn" on:click={copyVisible}>{copied ? 'Copied' : 'Copy'}</button>
    </div>
  </div>

  {#if loading}
    <div class="panel-b" style="color:var(--muted);text-align:center;padding:40px">Reading log…</div>
  {:else if error && !entries.length}
    <div class="panel-b" style="color:var(--crit)">{error}</div>
  {:else}
    <div class="logwrap">
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="logbox" bind:this={listEl} on:scroll={onScroll} tabindex="0" role="region" aria-label="Log messages">
      {#each filtered as e, i (e.id || `line ${i}`)}
        <div class="logrow">
          <span class="lt mono">{formatClock(logTimeMs(e.time))}</span>
          <span class="lvchip {logLevelClass(e.priority)}">{LOG_LEVELS[e.priority] ?? '—'}</span>
          <span class="lm mono">{e.msg}</span>
        </div>
      {/each}
      {#if !filtered.length}
        <div class="logrow" style="color:var(--muted)">No messages match.</div>
      {/if}
    </div>
    {#if !atBottom}
      <button class="btn sm primary latest" on:click={toBottom}>{waiting ? `${waiting} new` : 'Latest'} ↓</button>
    {/if}
    </div>
    <div class="panel-b" style="padding:10px 16px;border-top:1px solid var(--line-soft)">
      <span class="hint">{filtered.length} of {entries.length} lines{!follow ? '' : atBottom ? ' · following' : ' · staying here while you read'}</span>
      {#if error}<span class="hint" style="color:var(--crit)"> · {error}</span>{/if}
    </div>
  {/if}
</div>

<style>
  .logwrap { position:relative; }
  .latest { position:absolute; bottom:12px; left:50%; transform:translateX(-50%); box-shadow:0 2px 8px rgba(0,0,0,.2); }
  .followlbl { display:flex; align-items:center; gap:6px; font-size:12.5px; color:var(--ink-dim); }
</style>
