/*
 * Drop-in Helper – BOOKMARK version.
 * Loaded by a bookmarklet while you are on a program page. No extension needed.
 *
 * How it stays alive: the program page never reloads. At opening time the attendee page is loaded
 * inside a full-screen frame on top of it, and only that frame is retried, so this code keeps running.
 * Ticking a person on the attendee page is what holds the spot – that's where it stops.
 *
 * No accounts, names or passwords live in this file. The person you type is saved in this browser only.
 */
(function () {
  'use strict';

  const VERSION = '1.0.3';
  const LEAD_MS = 30, RETRY_GAP_MS = 150, RETRY_FOR_MS = 90000, FIRE_NOW_RETRY_MS = 3000, KEEPALIVE_MS = 180000;
  const PERSON_KEY = 'dih-bm-person';

  // ---------------------------------------------------------------- where are we?
  if (!/\.perfectmind\.com$/.test(location.hostname) || !/\/bookme4landingpages\/class/i.test(location.pathname)) {
    alert('Drop-in Helper: open the program page first (the page with the Register button and the Fees table), then tap the bookmark again.');
    return;
  }
  if (window.__dihBookmark) { window.__dihBookmark.show(); return; }

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const cleanName = (s) => (s || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  const fmtTime = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  };
  async function waitFor(fn, timeoutMs, everyMs = 20) {
    const end = Date.now() + timeoutMs;
    for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(everyMs); }
  }
  function runAt(localMs, fn) {
    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      const d = localMs - Date.now();
      if (d <= 0) return fn();
      if (d > 1500) return setTimeout(tick, Math.min(d - 1000, 30000));
      if (d > 30) return setTimeout(tick, d - 25);
      while (Date.now() < localMs) { /* last few ms */ }
      fn();
    };
    tick();
    return () => { cancelled = true; };
  }

  // ---------------------------------------------------------------- read the program page
  const src = Array.from(document.scripts).map((s) => s.textContent).join('\n');
  function field(name) {
    const m = src.match(new RegExp('"' + name + '":(null|true|false|-?\\d+(?:\\.\\d+)?|"((?:[^"\\\\]|\\\\.)*)")'));
    if (!m) return undefined;
    try { return m[2] !== undefined ? JSON.parse('"' + m[2] + '"') : JSON.parse(m[1]); } catch (e) { return m[2] || m[1]; }
  }
  const q = new URLSearchParams(location.search);
  const classId = q.get('classId'), occ = q.get('occurrenceDate'), widgetId = q.get('widgetId');
  const locationId = field('LocationId');
  if (!classId || !occ || !widgetId || !locationId) { alert('Drop-in Helper: could not read this program page.'); return; }
  const off = ((field('StartDateWithOffset') || '').match(/([+-]\d\d:\d\d)$/) || [, '-05:00'])[1];
  const when = (k) => { const v = field(k); return v ? Date.parse(v + off) : null; };
  const times = [when('PublicRegistrationStartDateValue'), when('MembersRegistrationDateValue')].filter(Boolean);
  const openAt = when('ResidentsRegistrationDateValue') || (times.length ? Math.min(...times) : null);
  const partUrl = location.origin + '/Clients/BookMe4EventParticipants?' + new URLSearchParams({
    eventId: classId, occurrenceDate: occ, widgetId, locationId, waitListMode: 'False' });
  const clockUrl = location.origin + '/Clients/BookMe4?widgetId=' + encodeURIComponent(widgetId);
  const title = (document.title || 'Program').trim();
  const sub = [field('StartDay'), field('StartDate'), field('StartTime')].filter(Boolean).join(' ');

  // ---------------------------------------------------------------- clock
  async function ping(url) {
    const t0 = Date.now();
    const r = await fetch(url, { cache: 'no-store', credentials: 'include' });
    const t1 = Date.now();
    try { if (r.body) r.body.cancel(); } catch (e) {}
    return { t0, t1, serverSec: Date.parse(r.headers.get('date')), url: r.url };
  }
  async function serverOffset() {
    // Each reply bounds (server - local) to (S - t1, S + 1000 - t0); intersect several replies.
    let lo = -Infinity, hi = Infinity, n = 0;
    const end = Date.now() + 8000;
    while (n < 12 && Date.now() < end && hi - lo > 40) {
      const { t0, t1, serverSec } = await ping(clockUrl);
      if (!isNaN(serverSec)) { lo = Math.max(lo, serverSec - t1); hi = Math.min(hi, serverSec + 1000 - t0); n++; }
      await sleep(113 + Math.random() * 150);
    }
    if (!n) throw new Error('no samples');
    return (lo + hi) / 2;
  }

  // ---------------------------------------------------------------- UI
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      .box { font: 15px/1.4 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; color:#14211d; background:#fff;
             border:1px solid #cfe0da; border-radius:14px; box-shadow:0 8px 28px rgba(0,0,0,.2);
             width:330px; max-width:calc(100vw - 24px); overflow:hidden; }
      .hd { display:flex; justify-content:space-between; align-items:center; padding:10px 14px; background:#0f766e; color:#fff; font-weight:700; }
      .hd small { font-weight:500; opacity:.8; }
      .hd button { all:unset; cursor:pointer; padding:0 6px; font-size:18px; }
      .bd { padding:12px 14px; display:grid; gap:10px; }
      .t { font-weight:700; } .m { color:#56645f; font-size:13px; }
      .count { font:700 28px/1.1 ui-monospace, SFMono-Regular, Consolas, monospace; }
      label { display:grid; gap:4px; font-size:13px; color:#33413c; }
      input { font:inherit; font-size:16px; padding:8px 10px; border:1px solid #c3d3cd; border-radius:9px; width:100%; box-sizing:border-box; }
      .row { display:flex; gap:8px; flex-wrap:wrap; }
      button.b { font:700 15px system-ui, sans-serif; border:0; border-radius:9px; padding:10px 14px; cursor:pointer; background:#e6efec; color:#14211d; }
      button.p { background:#0f766e; color:#fff; } button.d { background:#fde8e8; color:#9b1c1c; }
      .st { padding:9px 10px; border-radius:9px; background:#f1f5f4; font-size:14px; white-space:pre-wrap; }
      .ok { background:#dcf5e6; color:#11592c; font-weight:700; } .warn { background:#fff3d4; color:#6b4b00; } .err { background:#fde8e8; color:#9b1c1c; }
      .hide { display:none !important; }
    </style>
    <div class="box">
      <div class="hd"><span>Drop-in Helper <small>· bookmark v${VERSION}</small></span><button id="min" aria-label="Minimise">–</button></div>
      <div class="bd" id="bd">
        <div><div class="t" id="title"></div><div class="m" id="sub"></div></div>
        <div id="opens"></div>
        <label>Person to book <span class="m">(blank = account holder)</span>
          <input id="person" placeholder="Name as shown on the attendee page" autocomplete="off"></label>
        <div class="m" id="clock">Checking the site's clock…</div>
        <div class="count hide" id="count"></div>
        <div class="row" id="actions">
          <button class="b p" id="arm">Arm</button>
          <button class="b" id="now">Fire now</button>
          <button class="b d hide" id="cancel">Cancel</button>
        </div>
        <div class="st hide" id="st"></div>
      </div>
    </div>`;
  document.body.appendChild(host);
  const $r = (id) => root.getElementById(id);
  $r('min').onclick = () => $r('bd').classList.toggle('hide');
  $r('title').textContent = title;
  $r('sub').textContent = sub;
  $r('opens').innerHTML = openAt ? `Resident registration opens <strong>${fmtTime(openAt)}</strong>` : 'No opening time listed.';
  const person = $r('person');
  person.value = store.get(PERSON_KEY, '');
  person.oninput = () => store.set(PERSON_KEY, person.value.trim());
  function status(msg, kind = '') { const el = $r('st'); el.className = 'st ' + kind; el.textContent = msg; }

  let offset = 0;
  serverOffset().then((o) => { offset = o; $r('clock').textContent = `Site clock synced (this device is ${Math.abs(Math.round(o))} ms ${o <= 0 ? 'ahead' : 'behind'})`; })
    .catch(() => { $r('clock').textContent = "Couldn't check the site clock – using this device's clock."; });

  // ---------------------------------------------------------------- frame overlay
  let overlay, frame, bar, barText;
  function makeOverlay() {
    overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:#fff;display:flex;flex-direction:column;';
    bar = document.createElement('div');
    bar.style.cssText = 'flex:none;padding:10px 14px;font:600 15px system-ui,sans-serif;background:#0f766e;color:#fff;display:flex;gap:10px;align-items:center;justify-content:space-between;';
    barText = document.createElement('span');
    barText.textContent = 'Drop-in Helper: loading…';
    // Close: leave the frame and reload the program page (shows the real current state).
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.style.cssText = 'flex:none;font:700 14px system-ui,sans-serif;border:0;border-radius:8px;padding:6px 12px;background:#fff;color:#14211d;cursor:pointer;';
    close.onclick = () => {
      if (!confirm("Close the helper?\n\nMake sure you've paid for your spot as well – a held spot is only kept for 30 minutes.")) return;
      timers.forEach((c) => c());
      overlay.remove();
      location.reload();
    };
    bar.append(barText, close);
    frame = document.createElement('iframe');
    frame.style.cssText = 'flex:1;width:100%;border:0;';
    // The attendee page tries to take over the whole tab when framed (`top.location = ...`), which would
    // end this script. A sandbox without "allow-top-navigation" stops just that; the site wraps the
    // attempt in try/catch, so it fails silently. Everything else (login, scripts, forms) works as normal.
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads');
    overlay.append(bar, frame);
    document.body.appendChild(overlay);
  }
  function barMsg(text, color) {
    bar.style.background = color || '#0f766e';
    barText.textContent = text;
  }

  // ---------------------------------------------------------------- arm / fire
  const timers = [];
  let fired = false;

  async function loggedIn() {
    try { const r = await ping(partUrl); return !/signin|login/i.test(r.url); } catch (e) { return true; }
  }

  // Only offer the button that makes sense: Arm before opening, Fire now once it's open.
  // (So nobody fires at a program that isn't open yet and hits the site for nothing.)
  const closedFlag = field('IsRegistrationClosed');
  const isOpen = () => (openAt ? openAt - offset <= Date.now() : closedFlag === false);
  let armed = false;
  function refreshButtons() {
    if (armed) return;
    const open = isOpen();
    $r('now').classList.toggle('hide', !open);
    $r('arm').classList.toggle('hide', open || !openAt);
    if (!open && !openAt) status("Registration isn't open and has no opening time listed.", 'warn');
  }
  refreshButtons();
  const btnTimer = setInterval(refreshButtons, 1000);

  async function arm(now) {
    if (now ? !isOpen() : (!openAt || isOpen())) return refreshButtons();
    armed = true; clearInterval(btnTimer);
    status('Checking you are logged in…');
    if (!(await loggedIn())) {
      armed = false; refreshButtons();
      return status("You're not logged in. Log in (top right of the site), come back to this page and tap the bookmark again.", 'err');
    }
    person.disabled = true;
    ['arm', 'now'].forEach((id) => $r(id).classList.add('hide'));
    $r('cancel').classList.remove('hide');
    if (now) return fire(true);

    const target = () => openAt - offset + LEAD_MS;
    const count = $r('count'); count.classList.remove('hide');
    const iv = setInterval(() => {
      const left = target() - Date.now(); if (left <= 0) return clearInterval(iv);
      const h = Math.floor(left / 3600000), m = Math.floor(left / 60000) % 60, s = Math.floor(left / 1000) % 60;
      count.textContent = (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    }, 200);
    const ka = setInterval(() => { if (target() - Date.now() > 60000) ping(clockUrl).catch(() => {}); }, KEEPALIVE_MS);
    timers.push(() => clearInterval(iv), () => clearInterval(ka));

    const armedMsg = () => status(`Armed for ${fmtTime(openAt)}.\nKeep this page open, in front, with the screen on. Don't reload it.`);
    armedMsg();
    document.addEventListener('visibilitychange', () => {
      if (fired) return;
      if (document.hidden) { document.title = '⚠ Keep this tab in front!'; status('This tab is hidden – it may fire late. Switch back!', 'warn'); }
      else { document.title = title; armedMsg(); }
    });
    let cancelFire = runAt(target(), fire);
    timers.push(() => cancelFire());
    if (target() - Date.now() > 50000) {
      timers.push(runAt(target() - 40000, async () => {
        try { offset = await serverOffset(); } catch (e) {}
        cancelFire(); cancelFire = runAt(target(), fire);
      }));
    }
    timers.push(runAt(target() - 8000, () => ping(clockUrl).catch(() => {})));
  }

  $r('arm').onclick = () => arm(false);
  $r('now').onclick = () => arm(true);
  $r('cancel').onclick = () => { timers.forEach((c) => c()); if (overlay) overlay.remove(); location.reload(); };

  // ---------------------------------------------------------------- the race (inside the frame)
  let tries = 0, firedAt = 0, deadline = 0, handling = false;

  function fire(now) {
    if (fired) return;
    // Arm retries for 90 s (the site can open a moment late); Fire now is only offered once open, so ~3 s.
    fired = true; firedAt = Date.now(); deadline = firedAt + (now === true ? FIRE_NOW_RETRY_MS : RETRY_FOR_MS);
    status('GO!');
    makeOverlay();
    host.style.display = 'none'; // the bar at the top of the frame takes over from here
    frame.addEventListener('load', onFrameLoad);
    tries = 1;
    frame.src = partUrl;
  }

  function retry(why) {
    if (Date.now() > deadline) {
      barMsg(`Gave up after ${tries} tries – the site still says it isn't open.`, '#9b1c1c');
      return status(`Gave up after ${tries} tries.`, 'err');
    }
    tries++;
    barMsg(`${why} – retrying (try ${tries})…`);
    setTimeout(() => { try { frame.contentWindow.location.replace(partUrl); } catch (e) { frame.src = partUrl; } }, RETRY_GAP_MS);
  }

  async function onFrameLoad() {
    let doc, url;
    try { doc = frame.contentDocument; url = frame.contentWindow.location.href; } catch (e) { return; }
    if (!doc || !doc.body) return;
    const text = doc.body.innerText || '';
    if (/signin|login/i.test(url)) { barMsg('The site wants you to log in – log in here, then go back and Arm again.', '#9b1c1c'); return; }
    if (handling) {
      // Already ticked and the person pressed Next. Stay in this frame: the fees/payment pages are answers to
      // a form submission, so reopening their address outside the frame just bounces back to the start.
      barMsg('Spot held ✓ – finish checking out right here.', '#11592c');
      return;
    }
    if (doc.querySelector('#event-attendees input[type=checkbox]')) return handleAttendees(doc, frame.contentWindow);
    if (/booking is currently unavailable|registration may not have opened|an error has occurred/i.test(text)
        || /bookme4eventparticipants/i.test(url)) return retry('Not open yet');
    barMsg("This isn't the attendee page – carry on by hand.", '#6b4b00');
  }

  async function handleAttendees(doc, win) {
    handling = true;
    const secs = ((Date.now() - firedAt) / 1000).toFixed(1);
    barMsg(`Attendee page open (${secs} s, try ${tries}) – selecting…`);
    const $ = (s) => doc.querySelector(s);
    let boxes = Array.from(doc.querySelectorAll('#event-attendees input[type=checkbox][id$="__IsParticipating"]'));
    if (!boxes.length) boxes = Array.from(doc.querySelectorAll('#event-attendees input[type=checkbox]'));
    const members = boxes.map((box) => {
      const lbl = box.id ? doc.querySelector(`label[for="${CSS.escape(box.id)}"]`) : null;
      const raw = ((lbl && lbl.innerText) || box.getAttribute('aria-label') || '').trim();
      return { box, name: cleanName(raw), isYou: /\(you\)/i.test(raw) };
    });
    const wanted = person.value.trim();
    const w = norm(wanted);
    const target = !wanted ? (members.find((m) => m.isYou) || members[0])
      : members.find((m) => norm(m.name) === w) || members.find((m) => norm(m.name).startsWith(w))
        || members.find((m) => norm(m.name).includes(w))
        || members.find((m) => w.split(' ').every((p) => norm(m.name).split(' ').includes(p)));
    const done = (msg, kind, color) => { barMsg(msg, color); status(msg, kind); document.title = '★ ' + title; };

    if (!target) return done(`Couldn't find “${wanted}”. Names here: ${members.map((m) => m.name).join(', ')}. Tick the right person below – quick!`, 'err', '#9b1c1c');
    if (target.box.disabled) return done(`${target.name} can't be booked into this one (the site has them greyed out).`, 'err', '#9b1c1c');

    // wait until the page has finished setting itself up, so the tick actually reaches the server
    await waitFor(() => {
      const a = $('.next-btn-container a');
      const ready = a && !a.classList.contains('disabled');
      let bound = null;
      try { const jq = win.jQuery; if (jq && jq._data) { const ev = jq._data(target.box, 'events'); bound = !!(ev && (ev.change || ev.click)); } } catch (e) {}
      return ready && bound !== false;
    }, 3000);

    // tick the person FIRST (that holds their spot), then untick anyone else (that releases theirs)
    if (!target.box.checked) target.box.click();
    await sleep(150);
    for (const m of members) if (m !== target && m.box.checked && !m.box.disabled) m.box.click();

    const held = await waitFor(() => { const n = $('.holds-tracker-spots .number'); return n && +n.textContent > 0 ? n.textContent.trim() : null; }, 6000, 100);
    const total = ((Date.now() - firedAt) / 1000).toFixed(1);
    if (held) done(`Spot held for ${target.name} ✓ (${total} s). Press Next below and pay within 30 min.`, 'ok', '#11592c');
    else done(`${target.name} is ticked (${total} s). Look for the yellow “spot held” box, then press Next below.`, 'warn', '#0f766e');
    try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) {}
  }

  window.__dihBookmark = { show() { host.style.display = ''; $r('bd').classList.remove('hide'); } };
})();
