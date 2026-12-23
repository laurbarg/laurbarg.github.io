/* BARGO Beauty booking page (book.html).
   It talks to the Google Apps Script in website-v2/booking/ (see SETUP.md there): the script reads
   Lauren's services and Google Calendar, then books, sends the invite and the emails.
   book.html?type=house|group|studio opens with that tan chosen.
   book.html?manage=<booking ID> is the "Change or cancel" link in client emails.
   When the form's data-api is empty the page runs as a prototype: demo services, demo open times,
   and nothing is sent. ?manage=demo and ?manage=demo-late show a demo booking. */
(() => {
  const form = document.getElementById('bk');
  if (!form) return;
  const API = (form.dataset.api || '').trim();
  const LIVE = API !== '';
  const TZ = 'America/Chicago';
  const STUDIO_DAY = 4;                       // Thursday. Studio tans only on Thursdays, house calls and groups never.
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  const TYPES = { house: 'The house call', group: 'The group tan', studio: 'The studio tan' };
  const WEEKDAY = [420, 660, 720, 840, 900, 1080, 1110, 1140];   // 7am, 11am, 12pm, 2pm, 3pm, 6pm, 6:30pm, 7pm

  // Prototype data: Lauren's real rules and studio prices. House call and group prices and the house call length are placeholders.
  const DEMO = {
    services: [
      { id: 'house', type: 'house', name: 'Spray tan', minutes: 35, extra: 0, price: '$120' },
      { id: 'group', type: 'group', name: 'Group spray tan', minutes: 60, extra: 15, price: '$120' },
    ],
    groupMin: 3, groupMax: 20, groupLowFrom: 5, groupLow: '$95', bigGroup: 6, windowDays: 60, houseNotice: 48, studioNotice: 2,
    studioPlace: 'Nashville Wellness & IV', studioAddress: '67 Lindsley Ave, Nashville, TN',
    studioNote: 'Book any treatment and your signature spray tan drops to $65.',
    studioForm: 'https://docs.google.com/forms/d/e/1FAIpQLSd5yV9VKzjp9adpYLRJi_KYIwOsSCz1o0g6MFqUg49klBmi5Q/viewform',
    studioMenu: [
      { name: 'Signature studio tan', price: '$95' },
      { name: 'Tan + Mini IV (500 mL) with glutathione', price: '$130' },
      { name: 'Tan + B12 shot', price: '$80' },
      { name: 'Tan + glutathione shot', price: '$85' },
      { name: 'Tan + lip flip', price: '$140', from: '2027-01-07' },
    ],
    cancelPolicy: '', healthPolicy: '', lateHours: 24, lateFee: '$25',
  };
  // start times by day (0 Sunday ... 6 Saturday), the latest end, the gap and the studio hours, for the demo times
  const DEMO_TIMES = { 0: [540, 720, 840], 1: WEEKDAY, 2: WEEKDAY, 3: WEEKDAY, 5: [540, 720, 840], 6: [540] };
  const DEMO_END = 1200, DEMO_STUDIO = [600, 1080, 35];

  const st = { cfg: null, type: '', svc: null, people: 3, day: '', slot: null, ym: null, step: 1, reached: 1, cache: {}, move: null };
  if (LIVE) $$('.proto').forEach(p => p.remove());

  /* ---------- dates, all in Nashville time ---------- */
  const pad = n => String(n).padStart(2, '0');
  const parts = t => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(t)).filter(x => x.type !== 'literal').map(x => [x.type, +x.value]));
  const nowCT = () => { const p = parts(Date.now()); return { day: `${p.year}-${pad(p.month)}-${pad(p.day)}`, min: p.hour * 60 + p.minute, y: p.year, m: p.month }; };
  const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const dow = day => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
  const addDays = (day, n) => { const [y, m, d] = day.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); };
  const dateText = (day, o) => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', ...o }); };
  const longDay = day => dateText(day, { weekday: 'long', month: 'long', day: 'numeric' });
  const clock = hm => { const [h, m] = hm.split(':').map(Number); const ap = h < 12 ? 'am' : 'pm'; const h12 = h % 12 || 12; return m ? `${h12}:${pad(m)}${ap}` : `${h12}${ap}`; };
  const toMin = hm => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
  const toHM = n => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;
  // a Nashville wall time as a real instant (handles daylight saving)
  const instant = (day, hm) => {
    const [y, m, d] = day.split('-').map(Number), [H, M] = hm.split(':').map(Number);
    const wall = Date.UTC(y, m - 1, d, H, M);
    let t = wall;
    for (let i = 0; i < 2; i++) { const p = parts(t); t = wall - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t); }
    return new Date(t);
  };

  /* ---------- talking to the Apps Script ---------- */
  const getJSON = url => fetch(url, { redirect: 'follow' }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  // text/plain keeps this a "simple" request, so the browser sends it to Google without a preflight
  const postJSON = body => fetch(API, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) })
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const wait = (v, ms) => new Promise(res => setTimeout(() => res(v), ms));

  // demo times: Lauren's real start times and notice, with a few taken so it looks lived in
  const hash = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  function demoMonth(ym) {
    const [y, m] = ym.split('-').map(Number), now = nowCT(), last = addDays(now.day, st.cfg.windowDays), out = {};
    const n = new Date(Date.UTC(y, m, 0)).getUTCDate(), studio = st.svc.type === 'studio', len = lenOf();
    const earliest = Date.now() + (studio ? st.cfg.studioNotice : st.cfg.houseNotice) * 3600000;
    for (let d = 1; d <= n; d++) {
      const day = ymd(y, m, d), w = dow(day);
      if (day < now.day || day > last) continue;
      let starts = [], close = DEMO_END;
      if (studio && w === STUDIO_DAY) { for (let t = DEMO_STUDIO[0]; t < DEMO_STUDIO[1]; t += DEMO_STUDIO[2]) starts.push(t); close = DEMO_STUDIO[1]; }
      if (!studio && w !== STUDIO_DAY) starts = DEMO_TIMES[w] || [];
      const times = starts.filter(t => t + len <= close && instant(day, toHM(t)).getTime() >= earliest && hash(day + t) % 4 !== 0)
        .map(t => ({ t: toHM(t), e: toHM(t + len) }));
      if (times.length) out[day] = times;
    }
    return out;
  }
  function monthSlots(ym) {
    const key = `${st.svc.id}|${st.people}|${ym}`;
    if (!st.cache[key]) {
      const move = st.move ? `&move=${encodeURIComponent(st.move.id)}` : '';
      st.cache[key] = LIVE
        ? getJSON(`${API}?action=slots&service=${encodeURIComponent(st.svc.id)}&people=${st.people}&month=${ym}${move}`).then(r => { if (!r.ok) throw new Error(r.error); return r.days || {}; })
        : wait(demoMonth(ym), 250);
      st.cache[key].catch(() => { delete st.cache[key]; });
    }
    return st.cache[key];
  }

  /* ---------- the summary, on the side and in step 3 ---------- */
  // a group tan: Minutes covers up to 3 people, then the extra minutes for each person over 3
  const lenOf = () => st.svc ? st.svc.minutes + (st.svc.type === 'group' ? st.svc.extra * Math.max(0, st.people - 3) : 0) : 0;
  const studioOnForm = () => st.type === 'studio' && !!st.cfg.studioForm;
  // a group pays for everyone but the host, at the lower price from groupLowFrom people
  const money = s => { const m = String(s || '').replace(/,/g, '').match(/^\s*\$?\s*(\d+(?:\.\d{1,2})?)\s*$/); return m ? +m[1] : null; };
  const dollars = n => '$' + (Number.isInteger(n) ? n : n.toFixed(2));
  function priceOf(svc, n) {
    if (svc.type !== 'group') return svc.price;
    const c = st.cfg, each = n >= c.groupLowFrom && money(c.groupLow) !== null ? money(c.groupLow) : money(svc.price);
    return each === null ? svc.price : `${dollars(each * (n - 1))} total, ${dollars(each)} a person. The host tans free.`;
  }
  function sum() {
    const services = st.type ? st.cfg.services.filter(s => s.type === st.type) : [];
    let svc = '', when = '', where = '', price = '';
    if (st.type) {
      svc = TYPES[st.type];
      if (st.svc && services.length > 1) svc += `, ${st.svc.name}`;
      if (st.type === 'group') svc += `, ${st.people} people`;
      where = st.type === 'studio' ? st.cfg.studioPlace : 'Your place';
    }
    if (studioOnForm()) when = 'Thursdays, on the studio form';
    if (st.day) when = longDay(st.day) + (st.slot ? `, ${clock(st.slot.t)} to ${clock(st.slot.e)}` : '');
    if (st.svc) price = esc(priceOf(st.svc, st.people) || '') || (LIVE ? '' : '<span class="note">Lauren: add price</span>');
    const gp = $('#bk-gprice');
    gp.textContent = st.type === 'group' && st.svc ? priceOf(st.svc, st.people) || '' : '';
    gp.hidden = !gp.textContent;
    const vals = { svc, when, where, price };
    $$('[data-sum]').forEach(dd => {
      const v = vals[dd.dataset.sum];
      dd.classList.toggle('empty', !v);
      dd.innerHTML = v ? (dd.dataset.sum === 'price' ? v : esc(v)) : 'Not chosen yet';
      dd.parentElement.hidden = dd.dataset.sum === 'price' && ((LIVE && st.svc && !st.svc.price) || studioOnForm());
    });
  }
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ahead = h => h > 0 ? ` Book at least ${h} hours ahead.` : '';
  const rule = type => type === 'studio' ? 'Studio tans are Thursdays only, 10am to 6pm.' + ahead(st.cfg.studioNotice)
    : `${type === 'group' ? 'Group tans' : 'House calls'} are any day but Thursday.${ahead(st.cfg.houseNotice)}`;

  /* ---------- steps ---------- */
  function go(n, focus = true) {
    if (n > st.reached) return;
    st.step = n;
    $$('.bk-step').forEach((s, i) => { s.hidden = i + 1 !== n; });
    $$('.bk-steps button').forEach(b => {
      const k = +b.dataset.go;
      b.disabled = k > st.reached;
      if (k === n) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    });
    if (n === 2) openCalendar();
    if (n === 3) fieldsFor();
    if (focus) {
      const h = $(`#s${n}-h`);
      h.focus({ preventScroll: true });
      const top = $('.bk-steps').getBoundingClientRect().top;
      if (top < 0 || top > innerHeight * 0.5) $('.bk-steps').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  }
  function reach(n) {
    st.reached = n;
    $$('.bk-steps button').forEach(b => { b.disabled = +b.dataset.go > st.reached; });
  }
  function ready1() {
    const ok = !!(st.type && st.svc && (st.type !== 'group' || (st.people >= st.cfg.groupMin && st.people <= st.cfg.groupMax)));
    $('[data-next="2"]').disabled = !ok;
    if (!ok) reach(1);
    return ok;
  }
  function ready2() {
    const ok = !!(st.day && st.slot);
    $('[data-next="3"]').disabled = !ok;
    if (!ok && st.reached > 2) reach(2);
    return ok;
  }
  // anything chosen in step 1 changes the open times, so the date and time start over
  function resetWhen(keepMonth) { st.day = ''; st.slot = null; if (!keepMonth) st.ym = null; ready2(); }

  /* ---------- step 1: your tan ---------- */
  function pickType(type) {
    st.type = type;
    const onForm = studioOnForm();
    const services = onForm ? [] : st.cfg.services.filter(s => s.type === type);
    const rows = $('#bk-svc .rows');
    rows.innerHTML = services.map(s => `<label><input type="radio" name="service" value="${esc(s.id)}"><span class="nm">${esc(s.name)}</span><span class="pr">${s.price ? esc(s.price) : (LIVE ? '' : '<span class="note">Lauren: add price</span>')}</span></label>`).join('');
    $('#bk-svc').hidden = services.length < 2;
    $('#bk-people').hidden = type !== 'group';
    $('#bk-opts').hidden = services.length < 2 && type !== 'group';
    $('#bk-studio').hidden = !onForm;
    $('#bk-next1').hidden = onForm;
    st.svc = services.length === 1 ? services[0] : null;
    if (st.svc) { const r = $(`input[name=service][value="${CSS.escape(st.svc.id)}"]`, rows); if (r) r.checked = true; }
    resetWhen(); ready1(); sum();
  }
  function studioPanel() {
    const c = st.cfg, today = nowCT().day;
    $('#bk-form').href = c.studioForm;
    $('[data-studio="address"]').textContent = (c.studioAddress || '').replace(/, TN$/, '');
    $('[data-studio="note"]').textContent = c.studioNote || '';
    $('#bk-menu').innerHTML = (c.studioMenu || []).map(s => `<li><span class="nm">${esc(s.name)}${s.from && s.from > today
      ? `<span class="from">From ${esc(dateText(s.from, { month: 'long', day: 'numeric' }))}</span>` : ''}</span><span class="pr">${esc(s.price || '')}</span></li>`).join('');
  }
  form.addEventListener('change', e => {
    const t = e.target;
    if (t.name === 'type') pickType(t.value);
    if (t.name === 'service') { st.svc = st.cfg.services.find(s => s.id === t.value) || null; resetWhen(); ready1(); sum(); }
  });
  const people = $('#bk-n');
  function setPeople(n) {
    n = Math.max(st.cfg.groupMin, Math.min(st.cfg.groupMax, Math.round(n) || st.cfg.groupMin));
    people.value = n;
    if (n !== st.people) { st.people = n; resetWhen(); }
    $('#bk-big').hidden = n < st.cfg.bigGroup;
    ready1(); sum();
  }
  $$('#bk-people [data-n]').forEach(b => b.addEventListener('click', () => setPeople((+people.value || st.cfg.groupMin) + +b.dataset.n)));
  people.addEventListener('change', () => setPeople(+people.value));

  /* ---------- step 2: date and time ---------- */
  const grid = $('#cal-grid'), times = $('#bk-times'), calStatus = $('#cal-status');
  let calRun = 0;
  function bounds() {
    const now = nowCT(), last = addDays(now.day, st.cfg.windowDays).split('-').map(Number);
    return { min: now.y * 12 + now.m - 1, max: last[0] * 12 + last[1] - 1 };
  }
  function openCalendar() {
    $('#bk-rule').textContent = rule(st.type);
    if (!st.ym) { const n = nowCT(); st.ym = { y: n.y, m: n.m, auto: 2 }; }
    if (st.day) { const [y, m] = st.day.split('-').map(Number); st.ym = { y, m }; }
    drawMonth();
  }
  async function drawMonth() {
    const run = ++calRun, { y, m } = st.ym, ym = `${y}-${pad(m)}`, b = bounds(), idx = y * 12 + m - 1;
    $('#cal-m').textContent = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
    $('[data-month="-1"]').disabled = idx <= b.min;
    $('[data-month="1"]').disabled = idx >= b.max;
    calStatus.textContent = 'Finding open times';
    grid.setAttribute('aria-busy', 'true');
    paint({}, true);
    let days;
    try { days = await monthSlots(ym); }
    catch (err) { if (run === calRun) { calStatus.textContent = "Open times didn't load. Try again in a minute."; grid.removeAttribute('aria-busy'); } return; }
    if (run !== calRun) return;
    grid.removeAttribute('aria-busy');
    const open = Object.keys(days).length;
    // nothing left this month: turn the page for her, once or twice
    if (!open && st.ym.auto && idx < b.max) { st.ym = { y: m === 12 ? y + 1 : y, m: m === 12 ? 1 : m + 1, auto: st.ym.auto - 1 }; return drawMonth(); }
    st.ym.auto = 0;
    calStatus.textContent = open ? '' : 'No open times this month.';
    paint(days, false);
    if (st.day && days[st.day]) showTimes(days, st.day);
    else if (st.day && st.day.startsWith(ym)) { resetWhen(true); sum(); times.innerHTML = '<p class="bk-pick">Choose a day to see the open times.</p>'; }
  }
  function paint(days, loading) {
    const { y, m } = st.ym, first = dow(ymd(y, m, 1)), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    let h = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => `<span class="dow" aria-hidden="true">${d}</span>`).join('');
    for (let i = 0; i < first; i++) h += '<span></span>';
    for (let d = 1; d <= n; d++) {
      const day = ymd(y, m, d), on = !loading && !!days[day], sel = on && day === st.day;
      const label = `${longDay(day)}, ${on ? 'open' : 'no open times'}`;
      h += `<button type="button" class="d" data-day="${day}" aria-label="${label}" aria-pressed="${sel}"${on ? '' : ' disabled'}>${d}</button>`;
    }
    grid.innerHTML = h;
    grid.onclick = e => {
      const b = e.target.closest('.d');
      if (!b || b.disabled) return;
      st.day = b.dataset.day; st.slot = null;
      $$('.d', grid).forEach(x => x.setAttribute('aria-pressed', x === b));
      showTimes(days, st.day); ready2(); sum();
    };
  }
  function showTimes(days, day) {
    const list = days[day] || [];
    const groups = [['Morning', t => toMin(t) < 720], ['Afternoon', t => toMin(t) >= 720 && toMin(t) < 1020], ['Evening', t => toMin(t) >= 1020]];
    times.innerHTML = `<h3>${esc(longDay(day))}</h3>` + groups.map(([g, f]) => {
      const sl = list.filter(s => f(s.t));
      return sl.length ? `<div class="tg"><p class="label">${g}</p><div class="chips">${sl.map(s => `<button type="button" data-t="${s.t}" data-e="${s.e}" aria-pressed="${!!(st.slot && st.slot.t === s.t)}" aria-label="${clock(s.t)} to ${clock(s.e)}">${clock(s.t)}</button>`).join('')}</div></div>` : '';
    }).join('');
    times.onclick = e => {
      const b = e.target.closest('[data-t]');
      if (!b) return;
      st.slot = { t: b.dataset.t, e: b.dataset.e };
      $$('[data-t]', times).forEach(x => x.setAttribute('aria-pressed', x === b));
      ready2(); sum();
    };
  }
  $$('[data-month]').forEach(b => b.addEventListener('click', () => {
    let { y, m } = st.ym; m += +b.dataset.month;
    if (m < 1) { m = 12; y--; } if (m > 12) { m = 1; y++; }
    st.ym = { y, m }; drawMonth();
  }));

  /* ---------- step 3: your details ---------- */
  const mobile = () => st.type === 'house' || st.type === 'group';
  function fieldsFor() {
    const a = $('[data-fld="address"]');
    a.hidden = !mobile();
    $('input', a).required = mobile();
    $('label', a).textContent = st.type === 'group' ? 'Address for the group tan' : 'Address for your tan';
  }
  const LABELS = { first: 'first name', last: 'last name', email: 'email', phone: 'phone', address: 'address', policy: 'the cancellation policy', health: 'the health and liability terms' };
  function check() {
    const bad = [];
    $$('[data-fld]', $('#step-3')).forEach(w => {
      const k = w.dataset.fld, el = $('input, textarea', w);
      if (w.hidden) { el.removeAttribute('aria-invalid'); return; }
      let ok = el.checkValidity() && (el.type === 'checkbox' || !el.required || el.value.trim() !== '');
      if (k === 'phone') ok = ok && el.value.replace(/\D/g, '').length >= 10;
      if (ok) el.removeAttribute('aria-invalid'); else { el.setAttribute('aria-invalid', 'true'); bad.push([k, el]); }
    });
    const err = $('#bk-err');
    if (!bad.length) { err.hidden = true; return true; }
    const names = bad.map(([k]) => LABELS[k]);
    const fill = names.filter(n => !n.startsWith('the ')), agree = names.filter(n => n.startsWith('the '));
    err.textContent = [fill.length ? `Please add your ${list(fill)}.` : '', agree.length ? `Please agree to ${list(agree)}.` : ''].join(' ').trim();
    err.hidden = false;
    bad[0][1].focus();
    return false;
  }
  const list = a => a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
  $$('#step-3 input, #step-3 textarea').forEach(el => el.addEventListener('input', () => { if (el.getAttribute('aria-invalid')) el.removeAttribute('aria-invalid'); }));

  const CLOSED = "This booking can't be changed online anymore. Email hello@bargobeauty.com and I'll help.";
  let sending = false;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (sending || !check()) return;
    const f = new FormData(form);
    const data = {
      key: st.key || (st.key = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2))),
      service: st.svc.id, people: st.type === 'group' ? st.people : 1, date: st.day, time: st.slot.t,
      first: f.get('first').trim(), last: f.get('last').trim(), email: f.get('email').trim(), phone: f.get('phone').trim(),
      address: mobile() ? f.get('address').trim() : '', occasion: f.get('occasion').trim(), notes: f.get('notes').trim(),
      policy: !!f.get('policy'), health: !!f.get('health'), website: f.get('website') || '',
    };
    if (st.move) data.rescheduleOf = st.move.id;
    const btn = $('button[type=submit]', form), label = btn.textContent;
    sending = true; btn.disabled = true; btn.textContent = st.move ? 'Moving your tan' : 'Booking your tan';
    $('#bk-err').hidden = true;
    try {
      const r = LIVE ? await postJSON(data) : await wait({ ok: true, booking: { id: 'demo', late: !!(st.move && st.move.late), lateFee: st.cfg.lateFee } }, 500);
      if (r.ok) return done(data, r.booking || {});
      if (r.error === 'taken') {
        Object.keys(st.cache).forEach(k => { if (k.startsWith(`${st.svc.id}|`)) delete st.cache[k]; });
        st.key = '';
        resetWhen(); sum(); go(2);
        calStatus.textContent = 'Someone just booked that time. Choose another one.';
        return;
      }
      fail(r.error === 'invalid' ? "Something in your details didn't go through. Check them and try again." : r.error === 'closed' ? CLOSED : null);
    } catch (err) { fail(null); }
    finally { sending = false; btn.disabled = false; btn.textContent = label; }
  });
  function fail(msg) {
    const err = $('#bk-err');
    err.textContent = msg || "Your booking didn't go through. Try again, or email hello@bargobeauty.com and I'll book you in.";
    err.hidden = false;
  }

  /* ---------- booked ---------- */
  function done(d, b) {
    form.hidden = true;
    $('.bk-steps').hidden = true;
    const box = $('#bk-done');
    box.hidden = false;
    $('#done-label').textContent = st.move ? 'Rescheduled' : "You're booked";
    $('#done-h').textContent = `See you ${longDay(d.date)}.`;
    let mail = st.move
      ? `A new confirmation email and calendar invite are on their way to ${d.email}. Your old time is cancelled.`
      : `A confirmation email and a calendar invite are on their way to ${d.email}. You'll get a reminder before your tan, too.`;
    if (b.late) mail += ` The ${b.lateFee || st.cfg.lateFee} late fee goes toward this appointment. Its invoice is in your email.`;
    if (st.type === 'group' && st.people >= st.cfg.bigGroup) mail += ` For a group of ${st.people}, I'll confirm the timing with you.`;
    $('#done-mail').textContent = mail;
    const where = st.type === 'studio' ? st.cfg.studioPlace : d.address;
    const stamp = t => t.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const ics = s => String(s).replace(/([\\;,])/g, '\\$1').replace(/\n/g, '\\n');
    const cal = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BARGO Beauty//Booking//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
      `UID:${b.id && b.id !== 'demo' ? b.id : Date.now()}@bargobeauty.com`, `DTSTAMP:${stamp(new Date())}`,
      `DTSTART:${stamp(instant(d.date, d.time))}`, `DTEND:${stamp(instant(d.date, st.slot.e))}`,
      `SUMMARY:${ics(`BARGO Beauty | ${TYPES[st.type]}`)}`, `LOCATION:${ics(where)}`,
      'DESCRIPTION:Your spray tan with BARGO Beauty. Questions? Email hello@bargobeauty.com.', 'END:VEVENT', 'END:VCALENDAR'];
    $('#done-ics').href = URL.createObjectURL(new Blob([cal.join('\r\n')], { type: 'text/calendar' }));
    const h = $('#done-h');
    h.focus({ preventScroll: true });
    box.scrollIntoView({ block: 'start' });
  }

  /* ---------- change or cancel (book.html?manage=ID) ---------- */
  function demoBooking(late) {
    const now = nowCT();
    let day = addDays(now.day, late ? 1 : 4);
    while (!late && dow(day) === STUDIO_DAY) day = addDays(day, 1);
    const t = late ? '09:00' : toHM((DEMO_TIMES[dow(day)] || [540])[1] || 540), e = toHM(toMin(t) + 30);
    return {
      ok: true, status: 'Booked', open: true, late, lateFee: DEMO.lateFee, lateHours: DEMO.lateHours, type: 'house', service: 'house', people: 1,
      label: 'The house call', when: `${longDay(day)}, ${clock(t)} to ${clock(e)}`, where: '123 Sample St, Nashville, TN',
      first: 'Sample', last: 'Client', email: 'sample@example.com', phone: '', address: '123 Sample St, Nashville, TN', occasion: '',
    };
  }
  function manage(id) {
    const box = $('#bk-manage');
    form.hidden = true;
    $('.bk-steps').hidden = true;
    $('#bk-h').textContent = 'Your booking';
    $('#bk-lead').textContent = 'Reschedule or cancel your tan here.';
    $('.bk-sum').hidden = true;
    const get = LIVE ? getJSON(`${API}?action=booking&id=${encodeURIComponent(id)}`) : wait(/^demo/.test(id) ? demoBooking(id === 'demo-late') : { ok: false, error: 'notfound' }, 200);
    get.then(v => {
      if (!v.ok) throw new Error(v.error || 'notfound');
      box.hidden = false;
      const fee = v.lateFee || st.cfg.lateFee, hrs = v.lateHours || st.cfg.lateHours;
      $('#mg-recap').innerHTML = [['Your tan', v.label], ['When', v.when], ['Where', v.where]]
        .map(([k, x]) => `<div><dt>${k}</dt><dd>${esc(x || '')}</dd></div>`).join('');
      const note = $('#mg-late');
      $('#mg-label').textContent = v.open ? 'Booked' : v.status === 'Booked' ? 'Past' : v.status;
      if (!v.open) {
        $('#mg-actions').hidden = true;
        note.innerHTML = (v.status === 'Cancelled' ? 'This booking is cancelled.' : v.status === 'Rescheduled'
          ? 'This booking moved to a new time. Use the link in your newest email to change that one.'
          : 'This tan has already happened.') + ' <a class="ulink" href="book.html">Book a new time</a>';
        note.hidden = false;
        return;
      }
      if (v.late) {
        note.textContent = `Your tan is less than ${hrs} hours away, so the ${fee} late fee applies if you cancel or reschedule. If you reschedule, the fee goes toward your next appointment.`;
        note.hidden = false;
      }
      $('#mg-cancel').onclick = () => {
        $('#mg-ask').textContent = `Cancel your tan on ${v.when}?` + (v.late ? ` The ${fee} late fee applies.` : '');
        $('#mg-actions').hidden = true;
        $('#mg-confirm').hidden = false;
        $('#mg-yes').focus();
      };
      $('#mg-no').onclick = () => { $('#mg-confirm').hidden = true; $('#mg-actions').hidden = false; $('#mg-cancel').focus(); };
      let busy = false;
      $('#mg-yes').onclick = async () => {
        if (busy) return;
        busy = true;
        const yes = $('#mg-yes'), err = $('#mg-err');
        yes.disabled = true; yes.textContent = 'Cancelling'; err.hidden = true;
        try {
          const r = LIVE ? await postJSON({ action: 'cancel', id }) : await wait({ ok: true, late: v.late, lateFee: fee }, 400);
          if (!r.ok) throw new Error(r.error);
          $('#mg-view').hidden = true;
          $('#mg-done').hidden = false;
          $('#mg-done-p').textContent = r.late
            ? `The ${r.lateFee || fee} late cancellation fee applies. Its invoice is on its way to your email, with how to pay.`
            : 'There is no fee. A confirmation is on its way to your email.';
          $('#mg-done-h').focus();
        } catch (e) {
          err.textContent = e.message === 'closed' ? CLOSED : "That didn't go through. Try again, or email hello@bargobeauty.com and I'll help.";
          err.hidden = false;
          yes.disabled = false; yes.textContent = 'Yes, cancel it';
        } finally { busy = false; }
      };
      $('#mg-move').onclick = () => reschedule(id, v, fee);
      $('#mg-h').focus({ preventScroll: true });
    }).catch(err => {
      const m = $('#bk-load');
      m.textContent = err.message === 'notfound'
        ? "I couldn't find that booking. Check the link in your email, or email hello@bargobeauty.com and I'll help."
        : "Your booking isn't loading right now. Email hello@bargobeauty.com and I'll help.";
      m.hidden = false;
    });
  }
  function reschedule(id, v, fee) {
    st.move = { id, late: !!v.late };
    $('#bk-manage').hidden = true;
    form.hidden = false;
    $('.bk-steps').hidden = false;
    $('.bk-sum').hidden = false;
    $('#bk-h').textContent = 'A new time';
    $('#bk-lead').textContent = 'Choose a new time for your tan. Your details are filled in for you.';
    $('#move-from').textContent = `Your tan on ${v.when}. Your old time is let go once the new one is booked.`;
    if (v.late) { $('#move-late').textContent = `It's less than ${v.lateHours || st.cfg.lateHours} hours away, so the ${fee} late fee applies. It goes toward the cost of your new appointment.`; $('#move-late').hidden = false; }
    $('#bk-move').hidden = false;
    $('button[type=submit]', form).textContent = 'Reschedule my tan';
    // same kind of tan; a group can change its size
    $$('input[name=type]').forEach(r => { r.closest('.bk-type').hidden = r.value !== v.type; r.checked = r.value === v.type; });
    if (v.type === 'group') { st.people = Math.max(st.cfg.groupMin, Math.min(st.cfg.groupMax, v.people || st.cfg.groupMin)); people.value = st.people; $('#bk-big').hidden = st.people < st.cfg.bigGroup; }
    pickType(v.type);
    const svc = st.cfg.services.find(s => s.id === v.service && s.type === v.type);
    if (svc && !st.svc) { st.svc = svc; const r = $(`input[name=service][value="${CSS.escape(svc.id)}"]`); if (r) r.checked = true; ready1(); sum(); }
    ['first', 'last', 'email', 'phone', 'address', 'occasion'].forEach(k => { const el = $(`#bk-${k}`); if (el && v[k]) el.value = v[k]; });
    if (ready1()) { reach(2); go(2); } else go(1);
  }

  /* ---------- start ---------- */
  $$('.bk-steps button, [data-go]').forEach(b => b.addEventListener('click', () => go(+b.dataset.go)));
  $$('[data-next]').forEach(b => b.addEventListener('click', () => {
    const n = +b.dataset.next;
    if (n === 2 && !ready1()) return;
    if (n === 3 && !ready2()) return;
    reach(Math.max(st.reached, n)); go(n);
  }));
  function applyConfig(cfg) {
    st.cfg = { ...DEMO, ...cfg };
    if (cfg.cancelPolicy) $$('[data-policy="cancel"]').forEach(p => { p.textContent = cfg.cancelPolicy; });
    if (cfg.healthPolicy) $('[data-policy="health"]').textContent = cfg.healthPolicy;
    people.max = st.cfg.groupMax;
    people.min = st.cfg.groupMin;
    if (!st.move) { st.people = Math.max(st.cfg.groupMin, Math.min(st.cfg.groupMax, st.people)); people.value = st.people; }
    studioPanel();
    // hide an appointment type Lauren has no active services for (studio stays while it has its form)
    $$('input[name=type]').forEach(r => {
      r.closest('.bk-type').hidden = !(st.cfg.services.some(s => s.type === r.value) || (r.value === 'studio' && st.cfg.studioForm));
    });
    const q = new URLSearchParams(location.search);
    if (q.get('manage')) return manage(q.get('manage'));
    const want = q.get('type');
    const r = want && $(`input[name=type][value="${CSS.escape(want)}"]`);
    if (r && !r.closest('.bk-type').hidden) { r.checked = true; pickType(want); }
    sum();
  }
  (LIVE ? getJSON(`${API}?action=config`).then(c => { if (!c.ok) throw new Error(c.error); return c; }) : Promise.resolve(DEMO))
    .then(applyConfig)
    .catch(() => {
      const m = $('#bk-load');
      m.textContent = "Booking isn't loading right now. Email hello@bargobeauty.com and I'll book you in.";
      m.hidden = false;
      form.hidden = true;
    });
})();
