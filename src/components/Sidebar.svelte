<script lang="ts">
  import Icon from './Icon.svelte';
  import { nav } from '../lib/nav';
  import { plugins, buildNav } from '../lib/plugins';
  import { route, go, navCollapsed } from '../lib/stores';

  export let open: boolean = false;
  export let onNavigate: () => void = () => {};

  const version = __APP_VERSION__;

  $: groups = buildNav(nav, $plugins);

  function navigate(id: string) {
    go(id);
    onNavigate();
  }
</script>

<nav class="sidebar" class:open aria-label="Main navigation">
  {#each groups as group}
    <div class="nav-sec" class:bottom={group.bottom}>
      <div class="nav-label">{group.label}</div>
      {#each group.items as item}
        <button class="nav-item" class:active={$route === item.id} on:click={() => navigate(item.id)}
          aria-label={item.label} title={$navCollapsed ? item.label : undefined}>
          <Icon name={item.icon} />
          <span class="nl">{item.label}</span>
          {#if item.soon && !$navCollapsed}<span class="tag">soon</span>{/if}
        </button>
      {/each}
    </div>
  {/each}

  <button class="nav-item nav-toggle" on:click={() => navCollapsed.update((c) => !c)}
    aria-label={$navCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!$navCollapsed}
    title={$navCollapsed ? 'Expand sidebar' : undefined}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 17l-5-5 5-5M18 17l-5-5 5-5" /></svg>
    <span class="nl">Collapse</span>
  </button>

  <div class="nav-foot">
    <div>TL Router UI {version} · <a href="https://github.com/Thoiss/tl-router-ui" target="_blank" rel="noopener">GitHub</a></div>
    <div>Fork of <a href="https://github.com/bidhata/untangled" target="_blank" rel="noopener">UnTangled</a> by <a href="mailto:me@krishnendu.com">Krish Paul</a></div>
  </div>
</nav>
