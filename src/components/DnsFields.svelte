<script lang="ts">
  // Primary + secondary DNS server, as one space-separated value: what comes
  // first is the primary one. Servers after the second are shown and kept.
  import Help from './Help.svelte';
  import { isIpv4, isIpv6 } from '../lib/validate';

  export let value = '';
  export let error = '';           // why this cannot be saved, or ''
  export let required = false;
  export let ipv6 = false;         // IPv6 addresses are fine too
  export let example = '1.1.1.1';
  export let primaryHelp = '';
  export let secondaryHelp = '';

  const split = (s: string) => s.split(/[\s,]+/).filter(Boolean);
  let first = '', second = '', more = '';
  let written: string | null = null;
  // Follow the value when the screen changes it (load, revert, another tab).
  function read(v: string) {
    if (v === written) return;
    const [a = '', b = '', ...rest] = split(v);
    first = a; second = b; more = rest.join(' ');
    written = v;
  }
  $: read(value);
  function write() {
    written = [...new Set(split([first, second, more].join(' ')))].join(' ');
    value = written;
  }
  function check(a: string, b: string): string {
    if (!a) return required || b ? `Enter the primary DNS server (e.g. ${example})` : '';
    const bad = [a, b].find((d) => d && !isIpv4(d) && !(ipv6 && isIpv6(d)));
    if (bad) return `"${bad}" is not a valid ${ipv6 ? 'IP' : 'IPv4'} address for a DNS server`;
    return a === b ? 'The secondary DNS server is the same as the primary one' : '';
  }
  $: error = check(first.trim(), second.trim());
</script>

<div class="form-row">
  <div class="lbl">Primary DNS server<Help text={primaryHelp} /></div>
  <div class="ctl"><input type="text" bind:value={first} on:input={write} placeholder={example} spellcheck="false" style="min-width:240px" /></div>
</div>
<div class="form-row">
  <div class="lbl">Secondary DNS server<Help text={secondaryHelp} /><small>Optional</small></div>
  <div class="ctl"><input type="text" bind:value={second} on:input={write} placeholder="none" spellcheck="false" style="min-width:240px" /></div>
</div>
{#if more}<p class="hint" style="margin:2px 0 8px">Also set, and kept as it is: <span class="mono">{more}</span></p>{/if}
