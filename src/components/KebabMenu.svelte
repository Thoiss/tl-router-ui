<script context="module" lang="ts">
  export interface MenuItem {
    label: string;
    action: () => void;
    icon?: string;
    checked?: boolean;    // set: the item is an on/off switch
    danger?: boolean;
    disabled?: boolean;
    title?: string;
  }
</script>

<script lang="ts">
  // "⋮" button with a menu. The menu is position:fixed so a scrolling table
  // around it cannot cut it off, and follows its button when the page scrolls.
  // It closes on Escape, Tab, a click elsewhere, or when the button leaves view.
  import { onDestroy, tick } from 'svelte';
  import Icon from './Icon.svelte';

  export let items: MenuItem[] = [];
  export let label = 'More actions';
  export let disabled = false;
  /** Told when the menu opens or closes, so a screen can hold back a refresh. */
  export let onOpenChange: (open: boolean) => void = () => {};

  let open = false;
  let btn: HTMLButtonElement;
  let menu: HTMLDivElement;
  let style = '';

  async function show() {
    open = true;
    onOpenChange(true);
    style = 'visibility:hidden';
    await tick();
    if (!place()) return;
    await tick();
    entries()[0]?.focus({ preventScroll: true });
  }
  /** Put the menu next to its button. False (and closed) when that is out of view. */
  function place(): boolean {
    if (!open || !menu) return false;
    const b = btn.getBoundingClientRect(), m = menu.getBoundingClientRect(), gap = 4, edge = 8;
    const up = b.bottom + gap + m.height > window.innerHeight - edge && b.top - gap - m.height > edge;
    style = `left:${Math.max(edge, b.right - m.width)}px;top:${up ? b.top - gap - m.height : b.bottom + gap}px`;
    const view = btn.closest('.main')?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    if (b.bottom < view.top || b.top > view.bottom || b.right < view.left || b.left > view.right) { hide(); return false; }
    return true;
  }
  function hide(refocus = false) {
    if (!open) return;
    open = false;
    onOpenChange(false);
    if (refocus) btn?.focus({ preventScroll: true });
  }
  onDestroy(() => { if (open) onOpenChange(false); });
  const entries = () => [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') { e.preventDefault(); hide(true); return; }
    if (e.key === 'Tab') { hide(); return; }
    const list = entries(), i = list.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? (i + 1) % list.length
      : e.key === 'ArrowUp' ? (i - 1 + list.length) % list.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); list[to]?.focus(); }
  }
  function outside(e: MouseEvent) {
    if (open && !menu?.contains(e.target as Node) && !btn.contains(e.target as Node)) hide();
  }
  function run(it: MenuItem) { hide(true); it.action(); }
</script>

<svelte:window on:mousedown={outside} on:resize={place} on:scroll|capture={place} />

<button type="button" class="kebab" bind:this={btn} {disabled} aria-label={label} title={label}
  aria-haspopup="menu" aria-expanded={open} on:click={() => (open ? hide() : show())}>
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="3" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="8" cy="13" r="1.4" /></svg>
</button>
{#if open}
  <div class="menu" role="menu" tabindex="-1" aria-label={label} bind:this={menu} {style} on:keydown={onKey}
    on:wheel|preventDefault|nonpassive={() => {}}>
    {#each items as it}
      <button type="button" class:danger={it.danger} disabled={it.disabled} title={it.title}
        role={it.checked == null ? 'menuitem' : 'menuitemcheckbox'} aria-checked={it.checked} on:click={() => run(it)}>
        <span class="ic">{#if it.icon}<Icon name={it.icon} size={15} />{/if}</span>
        <span class="t">{it.label}</span>
        {#if it.checked != null}<span class="sw" class:on={it.checked}></span>{/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .kebab { width: 28px; height: 28px; display: inline-grid; place-items: center; border: 0; border-radius: var(--r-ctl); background: none; color: var(--ink-dim); cursor: pointer; }
  .kebab:hover, .kebab[aria-expanded='true'] { background: var(--panel-3); color: var(--ink); }
  .kebab:focus-visible { outline: 2px solid var(--accent); }
  .kebab:disabled { opacity: .5; cursor: default; }
  .menu { position: fixed; z-index: 60; min-width: 210px; padding: 4px; background: var(--panel); border: 1px solid var(--line-strong); border-radius: var(--radius-sm); box-shadow: var(--shadow-float); }
  .menu button { width: 100%; display: flex; align-items: center; gap: 9px; height: 32px; padding: 0 10px; border: 0; border-radius: var(--r-ctl); background: none; color: var(--ink); font-size: 13px; text-align: left; cursor: pointer; }
  .menu button:hover:not(:disabled), .menu button:focus { background: var(--panel-2); outline: none; }
  .menu button:focus-visible { box-shadow: inset 0 0 0 1.5px var(--accent); }
  .menu button:disabled { color: var(--muted); cursor: default; }
  .menu .danger { color: var(--crit); }
  .ic { width: 15px; display: inline-grid; flex: none; color: var(--muted); }
  .danger .ic { color: inherit; }
  .t { flex: 1; white-space: nowrap; }
  .sw { position: relative; width: 28px; height: 16px; border-radius: 999px; background: var(--line-strong); flex: none; }
  .sw::after { content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: #fff; transition: left .15s; }
  .sw.on { background: var(--accent); }
  .sw.on::after { left: 14px; }
</style>
