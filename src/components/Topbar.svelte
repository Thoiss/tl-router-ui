<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import { theme, toggleTheme, paletteOpen, session, go } from '../lib/stores';
  import { logout } from '../lib/ubus';
  import { getBoard, getWan } from '../lib/net';

  export let onMenu: () => void = () => {};

  let model = '';
  let firmware = '';
  let wanUp: boolean | null = null; // null = unknown (not yet loaded)
  let timer: ReturnType<typeof setInterval> | undefined;

  async function refreshWan() {
    try {
      wanUp = (await getWan()).up;
    } catch {
      /* keep last known value */
    }
  }

  onMount(() => {
    getBoard()
      .then((b) => { model = b.model; firmware = b.firmware; })
      .catch(() => { /* leave blank until ubus is reachable */ });
    refreshWan();
    timer = setInterval(refreshWan, 5000);
  });
  onDestroy(() => clearInterval(timer));

  async function doLogout() {
    await logout();
    session.set({ username: null });
  }
</script>

<header class="topbar">
  <button class="hamburger" on:click={onMenu} aria-label="Open menu"><Icon name="i-menu" size={20} /></button>
  <button class="tb-brand" on:click={() => go('map')} aria-label="Network Map">
    <span class="logo"><Icon name="i-wifi" /></span><b>TL Router UI</b>
  </button>
  <span class="tb-sep"></span>
  <div class="model" title={firmware}>{model || 'Router'}</div>
  <div class="top-spacer"></div>
  <button class="tbtn" id="cmdBtn" on:click={() => paletteOpen.set(true)} aria-label="Search">
    <Icon name="i-search" /><span class="lbltxt">Search</span><kbd class="kbd">⌘K</kbd>
  </button>
  <span class="pill"><span class="dot" class:down={wanUp === false}></span> {wanUp === null ? 'Checking…' : wanUp ? 'Internet online' : 'Internet offline'}</span>
  <button class="tbtn icbtn" on:click={toggleTheme} aria-label="Toggle theme" title="Toggle theme">
    <Icon name={$theme === 'dark' ? 'i-sun' : 'i-moon'} />
  </button>
  <button class="tbtn" on:click={doLogout} title="Sign out" aria-label={`Sign out ${$session.username ?? ''}`}><span class="avatar" data-initial={($session.username ?? '?').slice(0, 1)}></span><span class="user-name">{$session.username}</span><Icon name="i-logout" /></button>
</header>
