<script lang="ts">
  // Asks before a device is removed from the network, and whether to keep it off.
  import { createEventDispatcher, onMount } from 'svelte';
  import type { DeviceRow } from '../lib/devices';

  export let device: DeviceRow;
  export let busy = false;

  const dispatch = createEventDispatcher<{ cancel: void; remove: boolean }>();
  let refuse = true;
  let cancelBtn: HTMLButtonElement;
  let dlg: HTMLDivElement;
  onMount(() => {
    const before = document.activeElement as HTMLElement | null;
    cancelBtn.focus();
    return () => before?.focus?.();
  });
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && !busy) dispatch('cancel');
    if (e.key !== 'Tab') return;
    const f = [...dlg.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')];
    const first = f[0], last = f[f.length - 1];
    if (!f.includes(document.activeElement as HTMLElement)) { e.preventDefault(); first?.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  }
</script>

<svelte:window on:keydown={onKey} />

<div class="overlay">
  <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="rd-title" bind:this={dlg}>
    <h3 id="rd-title">Remove {device.name} from the network?</h3>
    <p>It is disconnected, and its address, fixed IP, name and internet block are deleted from the router.</p>
    <label class="opt">
      <input type="checkbox" bind:checked={refuse} disabled={busy} />
      <span><b>Keep it off the network</b>
        <small>{refuse
          ? 'It gets no Wi-Fi, address or internet until you allow it again from this list. Wi-Fi drops for a few seconds for everyone. A phone that uses a new private address can come back as a new device.'
          : 'It can join again right away if it still knows the Wi-Fi password or stays plugged in.'}</small></span>
    </label>
    {#if refuse}<p class="warn">Do not do this to the device you are using now: you would lose this page.</p>{/if}
    <div class="row">
      <button class="btn" bind:this={cancelBtn} on:click={() => dispatch('cancel')} disabled={busy}>Cancel</button>
      <button class="btn rm" on:click={() => dispatch('remove', refuse)} disabled={busy}>{busy ? 'Removing…' : 'Remove'}</button>
    </div>
  </div>
</div>

<style>
  .dlg { width: min(460px, 92vw); background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 22px; box-shadow: var(--shadow-float); }
  h3 { margin: 0 0 8px; font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
  p { margin: 0 0 14px; color: var(--ink-dim); font-size: 13.5px; line-height: 1.55; }
  .opt { display: flex; gap: 10px; align-items: flex-start; padding: 12px; margin-bottom: 14px; border: 1px solid var(--line); border-radius: var(--radius-sm); cursor: pointer; }
  .opt input { margin: 2px 0 0; accent-color: var(--accent); }
  .opt b { font-weight: 500; }
  .opt small { display: block; margin-top: 3px; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .warn { font-size: 12.5px; }
  .row { display: flex; gap: 8px; justify-content: flex-end; }
  .rm { background: var(--crit); border-color: var(--crit); color: #fff; }
</style>
