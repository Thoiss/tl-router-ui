<script context="module" lang="ts">
  export interface Sort { by: string; dir: 1 | -1; }
  /** Sort on a value per row. Rows without a value come last, whichever way the list is sorted. */
  export function sortRows<T>(rows: T[], dir: 1 | -1, value: (r: T) => string | number | null, tie: (a: T, b: T) => number): T[] {
    return [...rows].sort((a, b) => {
      const x = value(a), y = value(b);
      const none = (v: string | number | null) => v == null || v === '';
      if (none(x) || none(y)) return Number(none(x)) - Number(none(y)) || tie(a, b);
      const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      return dir * d || tie(a, b);
    });
  }
</script>

<script lang="ts">
  // A table heading that sorts, with the same arrow as on the Devices page.
  export let by: string;
  export let label: string;
  export let sort: Sort | null;
  export let first: 1 | -1 = 1;         // the way the first click sorts; -1 for numbers, so the largest is on top

  $: on = sort?.by === by;
  $: next = (on ? -sort!.dir : first) as 1 | -1;
  $: down = (on ? sort!.dir : first) === -1;
</script>

<th aria-sort={!on ? 'none' : down ? 'descending' : 'ascending'}>
  <button type="button" class:on on:click={() => (sort = { by, dir: next })} title={`Sort ${next === 1 ? 'ascending' : 'descending'}`}>{label}<svg class:down width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 9V1.5M2 4.2l3-3 3 3" /></svg></button>
</th>

<style>
  button { display: inline-flex; align-items: center; gap: 5px; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
  svg { opacity: .35; transition: transform .15s; }
  svg.down { transform: rotate(180deg); }
  button:hover, .on { color: var(--ink); }
  button:hover svg { opacity: .7; }
  .on svg { opacity: 1; color: var(--accent); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 2px; }
</style>
