<script lang="ts">
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import { loadGuests, saveGuest, addGuestBand, createGuest, type GuestNet } from '../lib/guest';
  import { keyProblem, channelOptions, htmodeOptions, pwStrength, ENC_OPTIONS, type WifiRadio } from '../lib/wireless';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';

  // Same layout as Wireless.svelte: keep the two alike.
  let guests: GuestNet[] = [];
  let originals: GuestNet[] = [];
  let free: WifiRadio[] = [];                 // bands without a guest network
  let picked: Record<string, boolean> = {};   // bands to create it on
  let sel = 0;                                // tab: the guest networks, then the free bands
  let loading = true;
  let error = '';
  let busy = false;
  let showKey = false;

  async function load() {
    loading = true;
    try {
      ({ guests, free } = await loadGuests());
      originals = guests.map((g) => ({ ...g }));
      picked = Object.fromEntries(free.map((r, i) => [r.id, i === 0]));
      if (sel >= guests.length + free.length) sel = 0;
      error = '';
    } catch {
      error = 'Could not read the wireless configuration.';
    } finally {
      loading = false;
    }
  }
  onMount(load);

  $: g = guests[sel] as GuestNet | undefined;
  $: add = g ? undefined : free[sel - guests.length];
  $: dirty = originals[sel] ? JSON.stringify(guests[sel]) !== JSON.stringify(originals[sel]) : false;
  $: strength = g ? pwStrength(g.key) : { label: '', color: '' };
  // Two guest networks on one band need their name to tell them apart.
  $: tabs = [
    ...guests.map((x) => (guests.filter((y) => y.device === x.device).length > 1 ? `${x.bandLabel} · ${x.ssid}` : x.bandLabel)),
    ...free.map((r) => r.bandLabel)
  ];

  async function apply() {
    if (!g) return;
    const bad = keyProblem(g.encryption, g.key);
    if (bad) { toast(bad); return; }
    busy = true;
    try {
      const i = sel, snap = { ...g }, old = originals[i];
      await saveGuest(snap, snap.channel !== old.channel || snap.htmode !== old.htmode);
      startRollbackConfirm('Guest network on ' + snap.bandLabel, {
        onKeep: () => {
          originals[i] = snap;
          // Another guest network on this radio moved along.
          for (const list of [guests, originals]) for (const x of list) if (x.device === snap.device) { x.channel = snap.channel; x.htmode = snap.htmode; }
          guests = guests; originals = originals;
        },
        onRevert: load
      });
    } catch {
      toast('Could not apply changes');
    } finally {
      busy = false;
    }
  }
  function revert() {
    guests[sel] = { ...originals[sel] };
    showKey = false;
    toast('Changes reverted');
  }
  async function addBand(radio: WifiRadio) {
    busy = true;
    try {
      await addGuestBand(radio, originals[0]);
      await load();
      sel = Math.max(0, guests.findIndex((x) => x.device === radio.id));
      startRollbackConfirm('Guest network on ' + radio.bandLabel, { onRevert: load });
    } catch {
      toast('Could not add the guest network to ' + radio.bandLabel);
    } finally {
      busy = false;
    }
  }
  /** The options, plus the current value when it is not one of them. */
  function security(current: string) {
    return ENC_OPTIONS.some((o) => o.v === current) ? ENC_OPTIONS : [{ v: current, label: current }, ...ENC_OPTIONS];
  }
  async function setup() {
    busy = true;
    try {
      await createGuest(free.filter((r) => picked[r.id]));
      toast('Guest network created');
      await load();
    } catch {
      toast('Could not create the guest network');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">Network</div><h1>Guest Network</h1><p>Give visitors internet access without sharing your main password or exposing your devices. Changes apply when you press Apply.</p></div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading wireless configuration…</div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else if !guests.length}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px">
    <p style="margin:0 0 6px;font-weight:600">No guest network yet</p>
    <p class="hint" style="max-width:440px;margin:0 auto 18px">Create an isolated guest Wi-Fi: visitors get internet, but can't reach your own devices or your main password.</p>
    {#if free.length > 1}
      <div style="display:flex;justify-content:center;gap:18px;margin:0 0 18px">
        {#each free as r}<label class="followlbl"><input type="checkbox" bind:checked={picked[r.id]} /> {r.bandLabel}</label>{/each}
      </div>
    {/if}
    <button class="btn primary" on:click={setup} disabled={busy || (free.length > 0 && !free.some((r) => picked[r.id]))}>{busy ? 'Creating…' : 'Create guest network'}</button>
  </div></div>
{:else}
  <div class="seg" role="tablist">
    {#each tabs as label, i}
      <button class:active={i === sel} on:click={() => { sel = i; showKey = false; }}>{label}</button>
    {/each}
  </div>

  {#if g}
    <div class="panel">
      <div class="panel-h">
        <h2>{g.bandLabel} — Guest Network Settings</h2>
        <span class="sub">{g.radioOff ? 'radio off' : g.disabled ? 'guest network off' : 'guest network on'} · {g.device}</span>
      </div>
      <div class="panel-b">
        <div class="form-row">
          <div class="lbl">Enable guest network<Help text="Switches the guest Wi-Fi on this band on or off. Your main Wi-Fi stays on." /><small>Turn guest Wi-Fi on this band on or off</small></div>
          <div class="ctl">
            <label class="toggle"><input type="checkbox" checked={!g.disabled} on:change={(e) => (guests[sel].disabled = !e.currentTarget.checked)} /><span class="track"></span><span class="knob"></span></label>
            {#if g.radioOff}<span class="hint" style="color:var(--warn)">{g.bandLabel} is turned off, so guests can't see this network. Turn it on under <a href="#wireless">Wireless</a>.</span>{/if}
          </div>
        </div>

        <div class="form-row">
          <div class="lbl">Network name (SSID)<Help text="The guest Wi-Fi name visitors see and join. 1–32 characters." /></div>
          <div class="ctl"><input type="text" bind:value={guests[sel].ssid} style="min-width:240px" /></div>
        </div>

        <div class="form-row">
          <div class="lbl">Hide SSID<Help text="Stops the name being broadcast, so guests must type it to join. Minor privacy only — not real security." /><small>Make network invisible</small></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={guests[sel].hidden} /><span class="track"></span><span class="knob"></span></label></div>
        </div>

        <div class="form-row">
          <div class="lbl">Security<Help text="How the guest Wi-Fi is encrypted. WPA2/WPA3 works with nearly every device. Open means anyone nearby can join." /></div>
          <div class="ctl"><select bind:value={guests[sel].encryption}>{#each security(originals[sel].encryption) as o}<option value={o.v}>{o.label}</option>{/each}</select></div>
        </div>

        {#if g.encryption !== 'none'}
          <div class="form-row">
            <div class="lbl">Password<Help text="The key guests type to join. Make it different from your main Wi-Fi password." /></div>
            <div class="ctl">
              {#if showKey}
                <input type="text" bind:value={guests[sel].key} style="min-width:240px" />
              {:else}
                <input type="password" bind:value={guests[sel].key} style="min-width:240px" />
              {/if}
              <button class="btn" type="button" on:click={() => (showKey = !showKey)}>{showKey ? 'Hide' : 'Show'}</button>
              <span class="strength" style="color:{strength.color}">{strength.label}</span>
            </div>
          </div>
        {/if}

        <div class="form-row">
          <div class="lbl">Channel<Help text="The radio channel. Auto picks the clearest one; set it manually only to dodge a known busy channel." /><small>Shared with your main Wi-Fi on {g.bandLabel}</small></div>
          <div class="ctl">
            <select bind:value={guests[sel].channel}>{#each channelOptions(g.band, originals[sel].channel) as c}<option value={c}>{c === 'auto' ? 'Auto' : c}</option>{/each}</select>
            <select bind:value={guests[sel].htmode}>{#each htmodeOptions(originals[sel].htmode) as h}<option value={h}>{h}</option>{/each}</select>
            <Help text="Channel width (htmode). Wider is faster but less robust; leave as the default unless you know your driver supports a specific mode." />
          </div>
        </div>

        <details class="adv" style="margin-top:4px">
          <summary>Advanced guest settings</summary>
          <div class="advb">
            <div class="form-row" style="border:0">
              <div class="lbl">Client isolation<Help text="When on, guest devices can't see or talk to each other — only the internet is reachable." /></div>
              <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={guests[sel].isolate} /><span class="track"></span><span class="knob"></span></label></div>
            </div>
          </div>
        </details>

        <div class="form-actions">
          <button class="btn" type="button" on:click={revert} disabled={!dirty || busy}>Revert</button>
          <button class="btn primary" type="button" on:click={apply} disabled={!dirty || busy}>
            {busy ? 'Applying…' : 'Apply'}
          </button>
        </div>
      </div>
    </div>
  {:else if add}
    <div class="panel">
      <div class="panel-h">
        <h2>{add.bandLabel} — Guest Network Settings</h2>
        <span class="sub">no guest network · {add.id}</span>
      </div>
      <div class="panel-b" style="text-align:center;padding:40px">
        <p class="hint" style="max-width:440px;margin:0 auto 18px">Guests can't join on {add.bandLabel} yet. Adding it copies the name, password and security from {originals[0].bandLabel}.</p>
        <button class="btn primary" on:click={() => add && addBand(add)} disabled={busy}>{busy ? 'Adding…' : `Add on ${add.bandLabel}`}</button>
      </div>
    </div>
  {/if}
{/if}

<style>.followlbl{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--ink-dim)}</style>
