// TL Router UI Deco: which device is on which unit of a TP-Link Deco mesh.
// The router side is the `untangled.deco` ubus helper of the tl-router-ui-deco
// package; without it this screen says how to install it. It only shows things:
// nothing here can change a Deco.

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const PROBLEMS = {
  login: ['The Deco refused the password.', 'Use the password of the owner of the Deco network (your TP-Link account), not that of a manager. To keep the Deco from locking, there is no new attempt until you change the password or press Refresh.'],
  unreachable: ['The Deco does not answer.', 'Check the address, and that the Deco is on.'],
  unsupported: ['This device does not talk like a Deco.', 'Check the address. Some Deco models are not supported.'],
  busy: ['The Deco answers, but signing in takes too long.', 'If this stays, restart the main Deco.'],
  packages: ['A Python package is missing on the router.', 'Its download was probably cut off. Run apk fix on the router, then press Refresh.'],
  read: ['Signed in, but the Deco did not send its data.', 'Somebody may have signed in as owner at the same moment. Try again in a minute.']
};
const FIELDS = { host: 'Fill in an address, for example 192.168.1.20', password: 'Fill in the password', save: 'The router could not save this' };

const ago = (t) => {
  const s = Math.max(0, Math.round(Date.now() / 1000 - t));
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const ipKey = (ip) => (ip ? String(ip).split('.').map((n) => n.padStart(3, '0')).join('.') : '');
const linkName = (c) => (c.link === 'cable' ? 'Wired' : c.link === 'wifi' ? 'Wireless' : c.link || '');
// The same arrow as on the Devices page: faint until the table is sorted by that column.
const ARROW = '<svg class="dc-arrow" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 9V1.5M2 4.2l3-3 3 3"/></svg>';
const speed = (c) => (c.down || c.up) ? `↓ ${esc(c.down)} ↑ ${esc(c.up)} KB/s` : '—';

export default {
  id: 'deco',
  title: 'Deco',
  group: 'Wi-Fi',
  icon: 'i-deco',
  order: 6,
  commands: [{ label: 'Open Deco', run: () => { location.hash = 'deco'; } }],

  mount(container, api) {
    let alive = true, timer = 0, status = null, drawn = '';
    let editing = false;            // the connection form is open
    let waiting = null;             // { tried, until }: a reading was asked for
    let query = '', only = '', sort = 'name', up = true;
    const $ = (s) => container.querySelector(s);
    const call = (method, params = {}) => api.ubus.call('untangled.deco', method, params);

    const head = (extra = '') => `<div class="page-head"><div><div class="breadcrumb">Wi-Fi</div><h1>Deco</h1>
      <p>See which device is on which unit of your TP-Link Deco mesh.</p></div>${extra}</div>`;

    const missing = () => {
      container.innerHTML = head() + `<div class="panel" style="max-width:720px"><div class="panel-b">
        <p style="margin:0 0 6px"><b>The Deco package is not on this router yet.</b></p>
        <p class="hint" style="margin:0">On the router: <code>apk add tl-router-ui-deco</code>. It needs about 35 MB, most of it Python.
          Then sign out here and sign in again.</p></div></div>`;
    };

    const form = () => {
      drawn = '';
      const known = status && status.configured;
      container.innerHTML = head() + `<form class="panel dc-form" style="max-width:720px" autocomplete="off">
        <div class="panel-h"><h2>${known ? 'Connection' : 'Connect your Deco'}</h2></div>
        <div class="panel-b">
          <div class="form-row"><label class="lbl" for="dc-host">Address<small>of the main Deco</small></label>
            <div class="ctl"><input id="dc-host" type="text" required placeholder="192.168.1.20" value="${esc(known ? status.host : '')}"></div></div>
          <div class="form-row"><label class="lbl" for="dc-pass">Owner password<small>of your TP-Link account in the Deco app</small></label>
            <div class="ctl"><input id="dc-pass" type="password" maxlength="125" autocomplete="new-password" ${known ? 'placeholder="unchanged"' : 'required'}></div></div>
          <p class="hint">The password is stored on this router, in a file that only root can read. A backup of the router holds it too.<br>
            A Deco allows one owner at a time: a reading, every five minutes, can sign you out of the Deco app. A separate manager account for the app prevents that.</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">
            <button class="btn primary" type="submit">${known ? 'Save' : 'Connect'}</button>
            ${known ? '<button class="btn dc-cancel" type="button">Cancel</button><button class="btn dc-forget" type="button" style="margin-left:auto">Disconnect</button>' : ''}
          </div>
        </div></form>`;
      $('.dc-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('.dc-form .primary');
        btn.disabled = true;
        const tried = (status && status.tried) || 0;
        try {
          const r = await call('configure', { host: $('#dc-host').value.trim(), password: $('#dc-pass').value });
          if (!alive) return;
          if (r && r.ok) { editing = false; expect(tried); return tick(); }
          api.toast(FIELDS[r && r.field] || FIELDS.save);
        } catch { api.toast('Could not save this'); }
        btn.disabled = false;
      });
      const cancel = $('.dc-cancel'), forget = $('.dc-forget');
      if (cancel) cancel.addEventListener('click', () => { editing = false; tick(); });
      if (forget) forget.addEventListener('click', async () => {
        forget.disabled = true;
        try { await call('forget'); editing = false; waiting = null; api.toast('Deco disconnected'); tick(); }
        catch { forget.disabled = false; api.toast('Could not disconnect'); }
      });
    };

    const expect = (tried) => { waiting = { tried, until: Date.now() + 180000 }; };
    const busy = () => status.running || !!waiting;

    const frame = () => {
      container.innerHTML = head(`<div style="display:flex;gap:8px;align-items:center;margin-left:auto">
          <span class="hint dc-time" role="status"></span>
          <button class="btn dc-refresh" type="button">Refresh</button>
          <button class="btn dc-edit" type="button">Connection</button></div>`) +
        `<div class="dc-note"></div><div class="dc-body"></div>`;
      $('.dc-edit').addEventListener('click', () => { editing = true; form(); });
      $('.dc-refresh').addEventListener('click', async () => {
        expect(status.tried);
        header();
        try { await call('refresh'); } catch { waiting = null; api.toast('Could not start'); }
        tick();
      });
    };

    const header = () => {
      $('.dc-refresh').disabled = busy();
      $('.dc-time').textContent = busy() ? 'Reading… this takes up to a minute' : status.time ? `Updated ${ago(status.time)}` : '';
      const p = !busy() && status.error && (PROBLEMS[status.error] || PROBLEMS.read);
      const note = p ? `<div class="caution"><div><b>${esc(p[0])}</b><br>${esc(p[1])}${status.data ? `<br>What you see below is from ${ago(status.time)}.` : ''}</div></div>` : '';
      if ($('.dc-note').innerHTML !== note) $('.dc-note').innerHTML = note;
    };

    const body = () => {
      const d = status.data;
      if (!d) {
        $('.dc-body').innerHTML = busy() ? `<div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading your Deco for the first time…</div></div>` : '';
        return;
      }
      if (only && !d.nodes.some((n) => n.mac === only)) only = '';
      const unsure = d.clients.filter((c) => !c.sure).length;
      const wifi = d.wifi.filter((w) => w.on);
      $('.dc-body').innerHTML = `
        <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr))">
          <div class="tile"><div class="k">Units online</div><div class="v">${d.nodes.filter((n) => n.online).length}<small> of ${d.nodes.length}</small></div></div>
          <div class="tile"><div class="k">Devices</div><div class="v">${d.clients.length}</div></div>
          ${wifi.map((w) => `<div class="tile"><div class="k">${esc(w.ssid)} · ${esc(w.band)}</div><div class="v">${esc(w.channel ?? '—')}<small> channel</small></div></div>`).join('')}
          <div class="tile"><div class="k">Guest network</div><div class="v">${d.wifi.some((w) => w.guest) ? 'On' : 'Off'}</div></div>
        </div>
        <div class="panel" style="margin-bottom:16px"><div class="panel-h"><h2>Units</h2><span class="sub">click one to see its devices</span></div>
          <div style="overflow-x:auto"><table class="clients pick"><thead><tr><th>Unit</th><th>Address</th><th>Connected by</th><th>Firmware</th><th>Devices</th></tr></thead>
          <tbody>${d.nodes.map((n) => {
            const mine = d.clients.filter((c) => c.node === n.mac), q = mine.filter((c) => !c.sure).length;
            return `<tr data-node="${esc(n.mac)}" tabindex="0" role="button">
              <td><div class="cname"><span class="mi"><svg><use href="#i-deco"/></svg></span><span><b>${esc(n.name)}</b>${n.main ? '<span class="statechip st-ok">Main</span>' : ''}
                <small>${esc(n.model)}</small></span></div></td>
              <td class="mono">${esc(n.ip || '—')}</td>
              <td><span class="status"><span class="dot ${n.online ? '' : 'down'}"></span>${!n.online ? 'Offline' : n.main ? 'Router' : n.uplink === 'cable' ? 'Wired' : n.uplink === 'wifi' ? `Wi-Fi${n.level ? `, signal level ${esc(n.level)}` : ''}` : 'Online'}</span></td>
              <td class="mono">${esc(n.firmware || '—')}</td>
              <td>${n.read ? `${mine.length}${q ? ` <small style="color:var(--muted)">(${q} not certain)</small>` : ''}` : '<span style="color:var(--muted)">could not be read</span>'}</td></tr>`;
          }).join('')}</tbody></table></div></div>
        <div class="panel"><div class="panel-h" style="flex-wrap:wrap"><h2>Devices</h2>
            <input class="tsearch" type="search" placeholder="Search" aria-label="Search devices" value="${esc(query)}">
            <select class="dc-only" aria-label="Unit"><option value="">All units</option>${d.nodes.map((n) => `<option value="${esc(n.mac)}">${esc(n.name)}</option>`).join('')}</select>
            <span class="sub dc-count"></span></div>
          <div style="overflow-x:auto"><table class="clients"><thead><tr>${[['name', 'Device'], ['ip', 'Address'], ['node', 'Unit'], ['link', 'Connection'], ['speed', 'Traffic']]
            .map(([k, t]) => `<th data-sort="${k}"><button type="button" style="display:inline-flex;align-items:center;gap:5px;padding:0;border:0;background:none;color:inherit;font:inherit;cursor:pointer">${t}${ARROW}</button></th>`).join('')}</tr></thead><tbody class="dc-rows"></tbody></table></div>
          ${unsure ? `<div class="panel-b hint">“Probably”: the Deco does not say on which band these ${unsure} devices are. Then the unit it names is not always right.</div>` : ''}</div>`;
      const pick = (mac) => { only = only === mac ? '' : mac; rows(); };
      container.querySelectorAll('[data-node]').forEach((tr) => {
        tr.addEventListener('click', () => pick(tr.dataset.node));
        tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(tr.dataset.node); } });
      });
      $('.tsearch').addEventListener('input', (e) => { query = e.target.value; rows(); });
      $('.dc-only').addEventListener('change', (e) => { only = e.target.value; rows(); });
      container.querySelectorAll('[data-sort] button').forEach((b) => b.addEventListener('click', () => {
        const k = b.parentElement.dataset.sort;
        up = sort === k ? !up : k !== 'speed';
        sort = k;
        rows();
      }));
      rows();
    };

    const rows = () => {
      const d = status.data, names = Object.fromEntries(d.nodes.map((n) => [n.mac, n.name]));
      const key = {
        name: (c) => (c.name || '').toLowerCase(), ip: (c) => ipKey(c.ip), node: (c) => (names[c.node] || '').toLowerCase(),
        link: linkName, speed: (c) => c.down + c.up
      }[sort];
      const q = query.trim().toLowerCase();
      const list = d.clients.filter((c) => (!only || c.node === only) && (!q || `${c.name} ${c.ip} ${c.mac} ${names[c.node]}`.toLowerCase().includes(q)))
        .sort((a, b) => {
          const x = key(a), y = key(b);
          if (x === '' || y === '') { if (x !== y) return x === '' ? 1 : -1; }   // not known: always last
          else if (x !== y) return (x < y ? -1 : 1) * (up ? 1 : -1);
          return a.mac < b.mac ? -1 : 1;
        });
      $('.dc-rows').innerHTML = list.map((c) => `<tr>
          <td><div class="cname"><span><b>${esc(c.name || 'No name')}</b>${c.network && c.network !== 'main' ? `<span class="statechip st-sched">${esc(c.network === 'iot' ? 'IoT' : c.network === 'guest' ? 'Guest' : c.network)}</span>` : ''}<small class="mono">${esc(c.mac)}</small></span></div></td>
          <td class="mono">${esc(c.ip || '—')}</td>
          <td>${c.sure ? '' : '<span style="color:var(--muted)">Probably </span>'}${esc(names[c.node] || '—')}</td>
          <td>${esc(linkName(c) || 'Unknown')}</td>
          <td class="mono" style="white-space:nowrap">${speed(c)}</td></tr>`).join('') ||
        '<tr><td colspan="5" style="color:var(--muted);padding:18px">No devices match.</td></tr>';
      $('.dc-count').textContent = list.length === d.clients.length ? `${list.length}` : `${list.length} of ${d.clients.length}`;
      $('.dc-only').value = only;
      container.querySelectorAll('[data-node]').forEach((tr) => {
        tr.classList.toggle('sel', tr.dataset.node === only);
        tr.setAttribute('aria-pressed', String(tr.dataset.node === only));
      });
      container.querySelectorAll('[data-sort]').forEach((th) => {
        const on = th.dataset.sort === sort;
        const next = on ? !up : th.dataset.sort !== 'speed';
        th.firstChild.title = `Sort ${next ? 'ascending' : 'descending'}`;
        th.firstChild.style.color = on ? 'var(--ink)' : 'inherit';
        Object.assign(th.querySelector('.dc-arrow').style, { opacity: on ? 1 : 0.35, color: on ? 'var(--accent)' : '', transform: on && !up ? 'rotate(180deg)' : '' });
        th.setAttribute('aria-sort', on ? (up ? 'ascending' : 'descending') : 'none');
      });
    };

    async function tick() {
      clearTimeout(timer);
      let s;
      try { s = await call('status'); }
      catch (e) {
        if (!alive) return;
        // Object unknown, or not granted: the package brings both.
        if (!status && [3, 4, 6, -32000, -32002].includes(e && e.code)) return missing();
        if (!status) container.innerHTML = head() + '<div class="panel"><div class="panel-b">The router does not answer. Trying again…</div></div>';
        timer = setTimeout(tick, 5000);
        return;
      }
      if (!alive || editing) return;
      status = s || {};
      if (waiting && ((status.tried !== waiting.tried && !status.running) || Date.now() > waiting.until)) waiting = null;
      if (!status.configured) return form();
      if (!$('.dc-body')) { frame(); drawn = ''; }
      header();
      // Draw again only when there is something new, so typing in Search goes on.
      const now = JSON.stringify([status.data, !status.data && busy()]);
      if (now !== drawn) {
        const el = $('.tsearch'), at = el && document.activeElement === el ? el.selectionStart : null;
        body();
        drawn = now;
        if (at != null && $('.tsearch')) { $('.tsearch').focus(); $('.tsearch').setSelectionRange(at, at); }
      }
      timer = setTimeout(tick, busy() ? 2000 : 15000);
    }

    container.innerHTML = head();
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }
};
