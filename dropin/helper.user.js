// ==UserScript==
// @name         Drop-in Helper
// @namespace    https://crispnacho.github.io/dropin/
// @version      0.1.4
// @description  Opens a drop-in's registration the moment it opens, picks your person, and holds the spot.
// @match        https://cityofmarkham.perfectmind.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_notification
// @grant        unsafeWindow
// @run-at       document-end
// @noframes
// @downloadURL  https://crispnacho.github.io/dropin/helper.user.js
// @updateURL    https://crispnacho.github.io/dropin/helper.user.js
// ==/UserScript==

/*
 * No accounts, names or passwords live in this file. Everything is read from the page you are on;
 * your chosen person and settings are saved only in Tampermonkey's storage on your own computer.
 */
(function () {
  'use strict';

  const PAGE = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const LEAD_MS = 30;          // fire this long after the official opening time
  const RETRY_GAP_MS = 150;    // pause between retries while it says "not open yet"
  const RETRY_FOR_MS = 90000;  // keep retrying this long after opening (Arm)
  const FIRE_NOW_RETRY_MS = 3000; // Fire now: only shown once open, so just ride out a hiccup
  const KEEPALIVE_MS = 180000;

  // ------------------------------------------------------------------ storage
  const tab = { // per-tab flow state (survives page loads in this tab only)
    get() { try { return JSON.parse(sessionStorage.getItem('dih-state') || 'null'); } catch (e) { return null; } },
    set(v) { try { sessionStorage.setItem('dih-state', JSON.stringify(v)); } catch (e) {} },
    clear() { try { sessionStorage.removeItem('dih-state'); } catch (e) {} },
  };
  const pref = (k, d) => { try { return GM_getValue(k, d); } catch (e) { return d; } };
  const savePref = (k, v) => { try { GM_setValue(k, v); } catch (e) {} };

  // ------------------------------------------------------------------ helpers
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const bodyText = () => (document.body ? document.body.innerText : '');
  const norm = (s) => (s || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const cleanName = (s) => (s || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  const fmtTime = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' });

  async function waitFor(fn, timeoutMs, everyMs = 20) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(everyMs);
    }
  }

  // Run fn at a local timestamp with a few-ms accuracy (tab must be visible).
  function runAt(localMs, fn) {
    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      const d = localMs - Date.now();
      if (d <= 0) return fn();
      if (d > 1500) return setTimeout(tick, Math.min(d - 1000, 30000));
      if (d > 30) return setTimeout(tick, d - 25);
      while (Date.now() < localMs) { /* spin the last few ms */ }
      fn();
    };
    tick();
    return () => { cancelled = true; };
  }

  // ------------------------------------------------------------------ page types
  const path = location.pathname.toLowerCase();
  const isLanding = path.includes('/bookme4landingpages/class');
  const isAttendees = () => path.includes('/bookme4eventparticipants') && !!$('#event-attendees input[type=checkbox]');
  const isFees = () => path.includes('/bookme4extras') || !!$('#btnNext[onclick*="AddToCart"]');
  const isCart = () => path.includes('/bookme4cart') || path.includes('checkout') || /checkout/i.test(document.title)
    || (/payment method/i.test(bodyText()) && /order summary/i.test(bodyText()));
  const isSignIn = () => path.includes('signin') || path.includes('/login');
  const isNotOpenYet = () => /booking is currently unavailable|registration may not have opened|an error has occurred/i.test(bodyText());
  const isFull = () => visible($('#popUpNoSpotsLeft')) || /this event is now full/i.test(bodyText()) && visible($('#popUpNoSpotsLeft'));

  // ------------------------------------------------------------------ UI (shadow DOM so the site's CSS can't touch it)
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .box { font: 14px/1.4 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; color: #1b1b1f; background: #fff;
             border: 1px solid #d6d6de; border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.18);
             width: 320px; max-width: calc(100vw - 32px); overflow: hidden; }
      .hd { display:flex; align-items:center; justify-content:space-between; padding:10px 14px; background:#1f3a5f; color:#fff; font-weight:600; }
      .hd button { all:unset; cursor:pointer; padding:0 4px; opacity:.8; }
      .bd { padding: 12px 14px; display: grid; gap: 10px; }
      .title { font-weight: 600; }
      .muted { color: #5d5d6b; font-size: 12.5px; }
      .count { font: 600 26px/1.1 ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: .5px; }
      label { display:grid; gap:4px; font-size: 12.5px; color:#3c3c48; }
      input[type=text], select { font: inherit; padding: 6px 8px; border: 1px solid #c9c9d3; border-radius: 8px; width: 100%; box-sizing: border-box; }
      .row { display:flex; gap:8px; flex-wrap: wrap; align-items:center; }
      button.b { font: 600 14px system-ui, sans-serif; border: 0; border-radius: 8px; padding: 8px 12px; cursor: pointer; background: #e9e9ef; color:#1b1b1f; }
      button.p { background: #1f6feb; color: #fff; }
      button.d { background: #fbe9e9; color: #9b1c1c; }
      .status { padding: 8px 10px; border-radius: 8px; background: #f3f4f7; font-size: 13px; white-space: pre-wrap; }
      .ok { background: #e3f6e8; color: #145c2c; font-weight: 600; }
      .warn { background: #fff4d6; color: #6b4b00; }
      .err { background: #fbe9e9; color: #9b1c1c; }
      .hidden { display: none !important; }
    </style>
    <div class="box">
      <div class="hd"><span>Drop-in Helper</span><button id="min" title="Minimise">–</button></div>
      <div class="bd" id="bd"></div>
    </div>`;
  const bd = root.getElementById('bd');
  root.getElementById('min').onclick = () => bd.classList.toggle('hidden');
  (document.body || document.documentElement).appendChild(host);

  function status(msg, kind = '') {
    let el = root.getElementById('status');
    if (!el) { el = document.createElement('div'); el.id = 'status'; bd.appendChild(el); }
    el.className = 'status ' + kind;
    el.textContent = msg;
  }

  function alarm(title, msg) {
    try { GM_notification({ title, text: msg, timeout: 0 }); } catch (e) {}
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.25, 0.5].forEach((t) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.25, ctx.currentTime + t);
        o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.18);
      });
    } catch (e) {}
    let on = false; const orig = document.title;
    const iv = setInterval(() => { document.title = (on = !on) ? '★ ' + title : orig; }, 800);
    window.addEventListener('focus', () => { clearInterval(iv); document.title = orig; }, { once: true });
  }

  function finish(st, kind, msg, notify) {
    st.phase = kind === 'ok' ? 'held' : 'stopped';
    st.result = msg;
    tab.set(st);
    status(msg, kind);
    if (notify) alarm(kind === 'ok' ? 'Spot held!' : 'Needs you', msg);
    addButton('Done – reset', 'b', () => { tab.clear(); location.reload(); });
  }

  function addButton(text, cls, onClick) {
    const b = document.createElement('button');
    b.className = 'b ' + cls; b.textContent = text; b.onclick = onClick;
    let row = root.getElementById('actions');
    if (!row) { row = document.createElement('div'); row.id = 'actions'; row.className = 'row'; bd.appendChild(row); }
    row.appendChild(b);
    return b;
  }

  // ------------------------------------------------------------------ program page: read info
  function scriptsText() { return $$('script').map((s) => s.textContent).join('\n'); }
  function field(src, name) {
    const m = src.match(new RegExp('"' + name + '":(null|true|false|-?\\d+(?:\\.\\d+)?|"((?:[^"\\\\]|\\\\.)*)")'));
    if (!m) return undefined;
    try { return m[2] !== undefined ? JSON.parse('"' + m[2] + '"') : JSON.parse(m[1]); } catch (e) { return m[2] || m[1]; }
  }

  function readProgram() {
    const src = scriptsText();
    const q = new URLSearchParams(location.search);
    const classId = q.get('classId'), occ = q.get('occurrenceDate'), widgetId = q.get('widgetId');
    const locationId = field(src, 'LocationId');
    if (!classId || !occ || !widgetId || !locationId) return null;
    const offStr = ((field(src, 'StartDateWithOffset') || '').match(/([+-]\d\d:\d\d)$/) || [, '-05:00'])[1];
    const when = (k) => { const v = field(src, k); return v ? Date.parse(v + offStr) : null; };
    const regLink = $('a#bookButton[href*="BookMe4EventParticipants"]');
    const partUrl = regLink ? new URL(regLink.getAttribute('href'), location.origin).href
      : location.origin + '/Clients/BookMe4EventParticipants?' + new URLSearchParams({
        eventId: classId, occurrenceDate: occ, widgetId, locationId, waitListMode: 'False' });
    return {
      title: (document.title || 'Program').trim(),
      when: [field(src, 'StartDay'), field(src, 'StartDate'), field(src, 'StartTime')].filter(Boolean).join(' '),
      spots: field(src, 'SpotsLeft'),
      closed: field(src, 'IsRegistrationClosed'),
      opens: { resident: when('ResidentsRegistrationDateValue'), member: when('MembersRegistrationDateValue'), public: when('PublicRegistrationStartDateValue') },
      partUrl,
      landingUrl: location.href,
    };
  }

  // A small, never-cached page on the site, used for clock checks and keep-alives.
  // (The site answers HEAD requests with 404, and cached files carry stale Date headers.)
  const clockUrl = () => location.origin + '/Clients/BookMe4?widgetId=' +
    encodeURIComponent(new URLSearchParams(location.search).get('widgetId') || '');

  async function ping(url) {
    const t0 = Date.now();
    const r = await fetch(url, { cache: 'no-store', credentials: 'include' });
    const t1 = Date.now(); // fetch resolves when headers arrive
    try { if (r.body) r.body.cancel(); } catch (e) {}
    return { t0, t1, serverSec: Date.parse(r.headers.get('date')) };
  }

  async function serverOffset(url) {
    // Server time minus this computer's time. Each reply says the server's clock read [S, S+1s)
    // at some moment between sending and receiving, which bounds the offset to
    // (S - t1, S + 1000 - t0). Intersecting several replies narrows it down; one slow reply can't skew it.
    let lo = -Infinity, hi = Infinity, n = 0;
    const end = Date.now() + 8000;
    while (n < 12 && Date.now() < end && hi - lo > 40) {
      const { t0, t1, serverSec } = await ping(url);
      if (!isNaN(serverSec)) { lo = Math.max(lo, serverSec - t1); hi = Math.min(hi, serverSec + 1000 - t0); n++; }
      await sleep(113 + Math.random() * 150); // land at different points within the second
    }
    if (!n) throw new Error('no clock samples');
    return (lo + hi) / 2; // (if replies disagree slightly, lo > hi, and the middle is still the best guess)
  }

  async function loginState(partUrl) {
    try {
      const r = await fetch(partUrl, { credentials: 'include', cache: 'no-store' });
      if (/signin|login/i.test(r.url)) return 'out';
      const t = await r.text();
      if (t.includes('id="event-attendees"')) return 'open';
      return 'in';
    } catch (e) { return 'unknown'; }
  }

  // ------------------------------------------------------------------ program page: panel
  function programPanel(info, st) {
    // Always the resident window (the earliest). Fall back to the earliest listed time if a program has no resident date.
    const otherTimes = Object.values(info.opens).filter(Boolean);
    const openAt = info.opens.resident || (otherTimes.length ? Math.min(...otherTimes) : null);
    bd.innerHTML = `
      <div><div class="title"></div><div class="muted" id="sub"></div></div>
      <div id="opens"></div>
      <label>Person to book <span class="muted">(blank = account holder)</span>
        <input type="text" id="person" list="fam" placeholder="Name as shown on the attendee page" autocomplete="off">
        <datalist id="fam"></datalist>
      </label>
      <div id="clock" class="muted">Checking the site's clock…</div>
      <div id="count" class="count hidden"></div>`;
    root.querySelector('.title').textContent = info.title;
    root.getElementById('sub').textContent = `${info.when}${info.spots != null ? ' · ' + info.spots + ' spots left' : ''}`;
    root.getElementById('opens').innerHTML = openAt
      ? `Resident registration opens <strong>${fmtTime(openAt)}</strong>`
      : 'No opening time listed.';
    const person = root.getElementById('person');
    person.value = pref('person', '');
    person.oninput = () => savePref('person', person.value.trim());
    const fam = root.getElementById('fam');
    pref('family', []).forEach((n) => { const o = document.createElement('option'); o.value = n; fam.appendChild(o); });

    let offset = 0, cancelTimers = [];
    const clockEl = root.getElementById('clock');
    serverOffset(clockUrl()).then((o) => { offset = o; const ms = Math.abs(Math.round(o)); clockEl.textContent = `Site clock synced (this computer is ${ms} ms ${o <= 0 ? 'ahead' : 'behind'})`; })
      .catch(() => { clockEl.textContent = 'Could not check the site clock – using this computer\'s clock.'; });

    const btnArm = addButton('Arm', 'p', () => arm(false));
    const btnNow = addButton('Fire now', 'p', () => arm(true));
    const btnCancel = addButton('Cancel', 'd', () => { cancelTimers.forEach((c) => c()); tab.clear(); location.reload(); });
    btnCancel.classList.add('hidden');

    // Only offer the button that makes sense: Arm before opening, Fire now once it's open.
    // (So nobody fires at a program that isn't open yet and hits the site for nothing.)
    const isOpen = () => (openAt ? openAt - offset <= Date.now() : info.closed === false);
    let armed = false;
    const refreshButtons = () => {
      if (armed) return;
      const open = isOpen();
      btnNow.classList.toggle('hidden', !open);
      btnArm.classList.toggle('hidden', open || !openAt);
      if (!open && !openAt) status('Registration isn\'t open and has no opening time listed.', 'warn');
    };
    refreshButtons();
    const btnTimer = setInterval(refreshButtons, 1000);
    cancelTimers.push(() => clearInterval(btnTimer));

    async function arm(now) {
      if (now && !isOpen()) { refreshButtons(); return; }
      if (!now && (!openAt || isOpen())) { refreshButtons(); return; }
      status('Checking you are logged in…');
      const ls = await loginState(info.partUrl);
      if (ls === 'out') { status('You are not logged in. Log in on this site (top right), come back to this page, then Arm again.', 'err'); return; }
      const st2 = {
        phase: 'armed', partUrl: info.partUrl, landingUrl: info.landingUrl, title: info.title, openAt, offset,
        person: person.value.trim(), armedAt: Date.now(),
      };
      tab.set(st2);
      if (now) return fire(st2, true);
      schedule(st2);
    }

    function schedule(s) {
      armed = true;
      [btnArm, btnNow].forEach((b) => b.classList.add('hidden'));
      btnCancel.classList.remove('hidden');
      person.disabled = true;
      person.value = s.person;
      const count = root.getElementById('count');
      count.classList.remove('hidden');
      const target = () => s.openAt - s.offset + LEAD_MS;

      const iv = setInterval(() => {
        const left = target() - Date.now();
        if (left <= 0) { clearInterval(iv); return; }
        const h = Math.floor(left / 3600000), m = Math.floor(left / 60000) % 60, sec = Math.floor(left / 1000) % 60;
        count.textContent = (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
      }, 200);
      cancelTimers.push(() => clearInterval(iv));

      const ka = setInterval(() => { if (target() - Date.now() > 60000) ping(clockUrl()).catch(() => {}); }, KEEPALIVE_MS);
      cancelTimers.push(() => clearInterval(ka));

      const armedMsg = () => status(`Armed for ${fmtTime(s.openAt)}.\nKeep this tab open and in front, and the computer awake.`, document.hidden ? 'warn' : '');
      armedMsg();
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) { document.title = '⚠ Keep this tab in front!'; status('This tab is hidden – the browser may slow the timer down. Switch back to it!', 'warn'); }
        else { document.title = info.title; armedMsg(); }
      });

      // re-sync the clock shortly before, warm the connection, then fire
      let fireCancel = runAt(target(), () => fire(s));
      cancelTimers.push(() => fireCancel());
      if (target() - Date.now() > 50000) {
        cancelTimers.push(runAt(target() - 40000, async () => {
          try { s.offset = await serverOffset(clockUrl()); tab.set(s); } catch (e) {}
          fireCancel(); fireCancel = runAt(target(), () => fire(s));
        }));
      }
      cancelTimers.push(runAt(target() - 8000, () => { ping(clockUrl()).catch(() => {}); })); // warm the connection
    }

    if (st && st.phase === 'armed' && st.landingUrl === info.landingUrl) schedule(st);
    else if (st && (st.phase === 'held' || st.phase === 'stopped')) { status(st.result || '', st.phase === 'held' ? 'ok' : 'warn'); }
  }

  function fire(st, now) {
    st.phase = 'firing';
    // Arm retries for 90 s (the site can open a moment late). Fire now is only offered once it's open,
    // so a couple of seconds covers a hiccup without hammering the site.
    st.deadline = Date.now() + (now ? FIRE_NOW_RETRY_MS : RETRY_FOR_MS);
    st.tries = 1;
    st.firedAt = Date.now();
    tab.set(st);
    status('GO!');
    location.assign(st.partUrl);
  }

  // ------------------------------------------------------------------ flow pages
  function retryOrGiveUp(st, why) {
    if (Date.now() < st.deadline) {
      st.tries = (st.tries || 1) + 1;
      tab.set(st);
      status(`${why} – retrying (attempt ${st.tries})…`);
      setTimeout(() => location.replace(st.partUrl), RETRY_GAP_MS);
    } else {
      finish(st, 'err', `Gave up after ${st.tries} attempts – the site still says it isn't open.`, true);
    }
  }

  function memberRows() {
    let boxes = $$('#event-attendees input[type=checkbox][id$="__IsParticipating"]');
    if (!boxes.length) boxes = $$('#event-attendees input[type=checkbox]');
    return boxes.map((box) => {
      const lbl = box.id ? $(`label[for="${CSS.escape(box.id)}"]`) : null;
      const raw = (lbl && lbl.innerText) || box.getAttribute('aria-label') || '';
      return { box, raw: raw.trim(), name: cleanName(raw), isYou: /\(you\)/i.test(raw) };
    });
  }

  function pickTarget(members, wanted) {
    if (!wanted) return members.find((m) => m.isYou) || members[0];
    const w = norm(wanted);
    return members.find((m) => norm(m.name) === w)
      || members.find((m) => norm(m.name).startsWith(w))
      || members.find((m) => norm(m.name).includes(w))
      || members.find((m) => w.split(' ').every((part) => norm(m.name).split(' ').includes(part)));
  }

  function handlersReady() {
    // the page attaches its Next handler asynchronously; wait until it is there
    try {
      const jq = PAGE.jQuery;
      const c = $('.next-btn-container');
      if (jq && jq._data && c) { const ev = jq._data(c, 'events'); return !!(ev && ev.click); }
    } catch (e) {}
    return null; // unknown
  }

  async function handleAttendees(st) {
    const ms = Date.now() - (st.firedAt || Date.now());
    status(`On the attendee page (attempt ${st.tries || 1}, ${(ms / 1000).toFixed(1)} s after firing). Selecting…`);
    const members = memberRows();
    savePref('family', Array.from(new Set([...pref('family', []), ...members.map((m) => m.name)])).slice(0, 20));

    const target = pickTarget(members, st.person);
    if (!target) {
      return finish(st, 'err', `Couldn't find “${st.person}” on this page.\nNames here: ${members.map((m) => m.name).join(', ')}\nTick the right person and press Next yourself – quickly!`, true);
    }
    if (target.box.disabled) {
      return finish(st, 'err', `${target.name} can't be booked into this one (the site has disabled them – age or other restriction).`, true);
    }
    if (!target.box.checked) target.box.click();
    for (const m of members) if (m !== target && m.box.checked && !m.box.disabled) m.box.click();

    const start = Date.now();
    const next = await waitFor(() => {
      if (visible($('#memberConfirmationPopup'))) return 'popup';
      if (isFull()) return 'full';
      const a = $('.next-btn-container a');
      if (!a || a.classList.contains('disabled') || a.hasAttribute('disabled')) return null;
      const ready = handlersReady();
      if (ready === false && Date.now() - start < 3000) return null;
      return a;
    }, 15000);
    if (next === 'popup') return finish(st, 'err', 'The site is asking a question about this person (see the pop-up). Decide and press Next yourself.', true);
    if (next === 'full') return finish(st, 'err', 'Too late – the site says this event is full.', true);
    if (!next) return finish(st, 'err', 'The Next button never became clickable. Press it yourself!', true);

    st.phase = 'flow'; st.selected = target.name; tab.set(st);
    status(`Selected ${target.name} – clicking Next…`);
    let leaving = false;
    window.addEventListener('beforeunload', () => { leaving = true; });
    next.click();
    // never click twice: a second submit would restart the request that's already on its way
    await sleep(6000);
    if (leaving) return;
    if (isFull()) return finish(st, 'err', 'Too late – the site says this event is full.', true);
    status('Still on the attendee page after Next – check for a message on the page and press Next yourself.', 'warn');
  }

  async function handleFees(st) {
    status(`Fees page – adding ${st.selected || 'your person'} to the cart…`);
    const btn = await waitFor(() => { const b = $('#btnNext'); return b && visible(b) ? b : null; }, 15000);
    if (!btn) return finish(st, 'err', 'The fees page didn\'t show its Next button. Press Next yourself!', true);
    const radios = $$('input[type=radio]').filter((r) => visible(r) && !r.disabled);
    if (radios.length && !radios.some((r) => r.checked)) radios[0].click();
    st.phase = 'carted'; tab.set(st);
    btn.click();
    await sleep(4000);
    if (isFees()) status('Still on the fees page – if there is a form or pop-up, fill it in and press Next.', 'warn');
  }

  function handleCart(st) {
    const secs = st.firedAt ? ((Date.now() - st.firedAt) / 1000).toFixed(1) : '?';
    const held = $('.holds-tracker-spots .number');
    finish(st, 'ok',
      `Spot held for ${st.selected || 'you'}! (${secs} s, ${st.tries || 1} attempt${(st.tries || 1) > 1 ? 's' : ''})` +
      `${held ? '\nSpots held: ' + held.textContent.trim() : ''}\nNow choose your card and press “Place My Order” within 30 minutes.`, true);
  }

  // ------------------------------------------------------------------ router
  async function main() {
    const st = tab.get();

    // keep the session alive if the site pops its "you'll be logged out" warning
    setInterval(() => { const b = $('button.continue-button'); if (b && visible(b)) b.click(); }, 5000);

    if (isLanding) {
      const info = readProgram();
      if (!info) { status('Could not read this program page.', 'err'); return; }
      return programPanel(info, st);
    }

    if (!st || !['firing', 'flow', 'carted'].includes(st.phase)) { host.remove(); return; }

    if (isSignIn()) return finish(st, 'err', 'The site sent you to the login page – log in, go back to the program page and Arm again.', true);
    if (isAttendees()) return handleAttendees(st);
    if (isFees()) return handleFees(st);
    if (isCart() || st.phase === 'carted') return handleCart(st);
    if (isFull()) return finish(st, 'err', 'Too late – the site says this event is full.', true);
    if (st.phase === 'firing' && (isNotOpenYet() || path.includes('/bookme4eventparticipants'))) return retryOrGiveUp(st, 'Not open yet');
    finish(st, 'warn', 'This step isn\'t one the helper knows. Carry on by hand from here – quickly!', true);
  }

  main();
})();
