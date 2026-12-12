// Dota2States — помічник гравця: таймер матчу, збірки героїв (OpenDota), предмети простими словами, статистика ігор, поради
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const API = 'https://api.opendota.com/api/', CDN = 'https://cdn.cloudflare.steamstatic.com';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = (k, v) => { if (v === undefined) { try { return JSON.parse(localStorage.getItem('d2s-' + k)); } catch (e) { return null; } } localStorage.setItem('d2s-' + k, JSON.stringify(v)); };
const S = Object.assign({ clock: { base: 0, anchor: 0, run: false }, rosh: null, roshKills: 0, torm: null, ev: {}, lead: 15, voice: true, vib: true, hero: null, rank: 5, steam: '' }, LS('state') || {});
const save = () => LS('state', S);
let M = LS('matches') || []; // { id, t, hero, win, pos, k, d, a, dur, note, src }
const saveM = () => LS('matches', M);
const mmss = s => { const neg = s < 0; s = Math.abs(Math.round(s)); return (neg ? '−' : '') + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const plural = (n, a, b, c) => { n = Math.abs(n) % 100; const d = n % 10; return n > 10 && n < 20 ? c : d === 1 ? a : d >= 2 && d <= 4 ? b : c; };
const pct = (w, n) => n ? Math.round(w / n * 100) : 0;
const toast = t => { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 3200); };

// ---------- OpenDota з кешем (працює й без інтернету, якщо вже відкривав) ----------
async function api(p, maxH = 24) {
  const url = API + p;
  let c = null, hit = null;
  try { c = await caches.open('od-v1'); hit = await c.match(url); } catch (e) { /* без Cache API — просто мережа */ }
  if (hit && Date.now() - +hit.headers.get('x-t') < maxH * 36e5) return hit.json();
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('OpenDota ' + r.status);
    const body = await r.text();
    if (c) c.put(url, new Response(body, { headers: { 'x-t': String(Date.now()), 'content-type': 'application/json' } }));
    return JSON.parse(body);
  } catch (e) { if (hit) return hit.json(); throw e; }
}
let HEROES = null, IT = null, IDS = null, USED_IN = null;
const heroes = async () => HEROES || (HEROES = (await api('heroStats')).sort((a, b) => a.localized_name.localeCompare(b.localized_name)));
const heroById = id => HEROES && HEROES.find(h => h.id === +id);
async function items() {
  if (IT) return IT;
  const [it, ids] = await Promise.all([api('constants/items', 72), api('constants/item_ids', 72)]);
  IT = it; IDS = ids; USED_IN = {};
  for (const [k, v] of Object.entries(it)) for (const c of v.components || []) (USED_IN[c] ||= []).push(k);
  return IT;
}
const isShop = (k, v) => v && v.cost > 0 && !k.startsWith('recipe') && !v.tier && !/_roshan$|^(courier|flying_courier|tango_single)$/.test(k);
const isCons = (k, v) => v.qual === 'consumable' || /^ward_|dust|tpscroll|smoke/.test(k);
const heroImg = h => CDN + h.img, heroIcon = h => CDN + h.icon, itemImg = k => IT && IT[k] ? CDN + IT[k].img : '';
const wr = (h, r = S.rank) => pct(h[r + '_win'], h[r + '_pick']);

// ---------- Збірка: популярні предмети за фазами + реальні таймінги (коли купують і з яким вінрейтом) ----------
const BUILD = {};
async function build(id) {
  if (BUILD[id]) return BUILD[id];
  const [pop] = await Promise.all([api(`heroes/${id}/itemPopularity`, 24), items()]);
  const used = new Set();
  const top = (o, n, f) => {
    const r = Object.entries(o || {}).map(([i, c]) => ({ k: IDS[i], c })).filter(x => x.k && IT[x.k] && !used.has(x.k) && f(x.k, IT[x.k])).sort((a, b) => b.c - a.c).slice(0, n);
    r.forEach(x => used.add(x.k)); return r.map(x => x.k);
  };
  const start = top(pop.start_game_items, 8, () => true);
  used.clear();
  const early = top(pop.early_game_items, 5, (k, v) => v.cost >= 300 && !isCons(k, v));
  // у середині й наприкінці — лише готові предмети, без складових (Blade of Alacrity, Ultimate Orb…)
  const mid = top(pop.mid_game_items, 6, (k, v) => v.cost >= 1000 && v.created && !isCons(k, v));
  const late = top(pop.late_game_items, 6, (k, v) => v.cost >= 1500 && v.created && !isCons(k, v));
  const coreKeys = [...early.filter(k => IT[k].created && IT[k].cost >= 1000).slice(0, 2), ...mid.slice(0, 3), ...late.slice(0, 3)];
  let failed = 0;
  const core = (await Promise.all(coreKeys.map(k => api(`scenarios/itemTimings?item=${k}&hero_id=${id}`, 72).then(r => timing(k, r)).catch(() => { failed++; return null; })))).filter(Boolean).sort((a, b) => a.med - b.med);
  const res = { start, early, mid, late, core, failed };
  if (!failed) BUILD[id] = res; // помилка (напр. ліміт OpenDota 60 запитів/хв) — не запам'ятовуємо, наступного разу спробуємо знову
  return res;
}
// OpenDota групує покупки за часом (time — «до N секунд»); рахуємо типовий час і до якого часу вінрейт ще ≥ 50%
function timing(k, rows) {
  const b = rows.map(r => ({ t: r.time / 60, n: +r.games, w: +r.wins })).filter(r => r.n >= 10).sort((x, y) => x.t - y.t);
  const all = b.reduce((s, r) => s + r.n, 0);
  if (all < 40) return null;
  let acc = 0, med = b[b.length - 1].t;
  for (const r of b) { acc += r.n; if (acc >= all / 2) { med = r.t; break; } }
  const good = b.filter(r => r.n >= 20 && r.w / r.n >= .5).pop();
  return { k, med: Math.round(med), good: good ? Math.round(good.t) : null, b: b.map(r => ({ t: Math.round(r.t), p: Math.round(r.w / r.n * 100), n: r.n })) };
}
console.assert((t => t.med === 15 && t.good === 15)(timing('x', [{ time: 600, games: '21', wins: '15' }, { time: 720, games: '102', wins: '69' }, { time: 900, games: '593', wins: '320' }, { time: 1200, games: '413', wins: '148' }])), 'timing');

// ---------- Таймер матчу ----------
const now = () => S.clock.run ? S.clock.base + (Date.now() - S.clock.anchor) / 1000 : S.clock.base;
const setClock = (sec, run = S.clock.run) => { S.clock = { base: sec, anchor: Date.now(), run }; save(); fired.clear(); keepAwake(); tick(); };
const evOn = e => S.ev[e.id] ?? e.on;
function nextAt(e, t) {
  if (e.list) return e.list(t) ?? null;
  return t <= e.at ? e.at : e.at + Math.ceil((t - e.at) / e.every) * e.every;
}
function roshInfo(t) {
  if (S.rosh == null) return null;
  const k = Math.max(1, S.roshKills), cut = ROSH.step * (k - 1);
  return { aegis: S.rosh + ROSH.aegis, min: S.rosh + Math.max(ROSH.floor, ROSH.min - cut), max: S.rosh + Math.max(ROSH.floor, ROSH.max - cut) };
}
const fired = new Set();
let wake = null;
async function keepAwake() {
  try { if (S.clock.run && !wake && document.visibilityState === 'visible') { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => wake = null); } else if (!S.clock.run && wake) { wake.release(); wake = null; } } catch (e) { /* немає Wake Lock — не страшно */ }
}
document.addEventListener('visibilitychange', keepAwake);
// Голос: заздалегідь записані фрази (чоловічий голос Остап, voice/*.mp3 — генерує gen-voice.py).
// Без запису — системний український голос; якщо його немає, лише сигнал (чужий голос читає українську як робот)
const NUM = { 5: "п'ять", 8: 'вісім', 10: 'десять', 15: "п'ятнадцять", 20: 'двадцять', 30: 'тридцять' };
const sayText = (e, n) => `${e.say || e.name} через ${NUM[n] || n} ${plural(n, 'секунду', 'секунди', 'секунд')}`;
const vo = new Audio();
function synth(text) {
  if (!window.speechSynthesis) return false;
  const vs = speechSynthesis.getVoices().filter(v => /^uk/i.test(v.lang));
  if (!vs.length) return false;
  const u = new SpeechSynthesisUtterance(text);
  u.voice = vs.find(v => /ostap|остап|male/i.test(v.name)) || vs[0]; u.lang = u.voice.lang;
  speechSynthesis.cancel(); speechSynthesis.speak(u); return true;
}
function speak(text, clip) {
  let done = false;
  const fb = () => { if (!done) { done = true; if (!synth(text)) beep(); } };
  vo.onerror = fb; vo.src = clip;
  vo.play().then(() => { done = true; }, fb);
}
let audio = null;
function beep() {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 880; g.gain.setValueAtTime(.18, audio.currentTime); g.gain.exponentialRampToValueAtTime(.001, audio.currentTime + .5);
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + .5);
  } catch (e) { /* без звуку */ }
}
function alertEv(e, n) {
  const text = sayText(e, n);
  if (S.vib && navigator.vibrate) navigator.vibrate([180, 80, 180]);
  if (S.voice) speak(text, `voice/${e.id}-${n}.mp3`); else beep();
  toast('🔔 ' + text);
}
function upcoming(t) {
  const list = EVENTS.filter(evOn).map(e => ({ e, at: nextAt(e, t) })).filter(x => x.at != null);
  const r = roshInfo(t);
  if (r) {
    if (r.aegis >= t) list.push({ e: { id: 'aegis', ico: '🛡', name: 'Аегіс зникне', why: 'Аегіс діє 5 хвилин після вбивства Рошана. Хто його несе — має бути агресивним, поки він є.' }, at: r.aegis });
    if (r.min >= t) list.push({ e: { id: 'roshmin', ico: '🐉', name: 'Рошан може відродитися', why: 'З цього моменту Рошан може з\'явитися знову. Перевір яму або постав вард.' }, at: r.min });
    if (r.max >= t) list.push({ e: { id: 'roshmax', ico: '🐉', name: 'Рошан точно живий', say: 'Рошан точно відродиться', why: 'До цього часу Рошан гарантовано відродиться.' }, at: r.max });
  }
  return list.sort((a, b) => a.at - b.at);
}
function tick() {
  const t = now(), ct = Math.floor(t), list = upcoming(ct);
  // сповіщення — на будь-якій вкладці
  if (S.clock.run) for (const { e, at } of list) {
    const lead = e.lead || S.lead, rem = at - t, key = e.id + '@' + at;
    if (rem <= lead && rem > lead - 3 && !fired.has(key)) { fired.add(key); alertEv(e, lead); }
  }
  const el = $('#clk');
  if (!el) return;
  el.textContent = mmss(t);
  $('#clkBtn').textContent = S.clock.run ? '⏸' : '▶';
  $('#clkBtn').setAttribute('aria-label', S.clock.run ? 'Пауза' : 'Старт');
  const [first, ...rest] = list;
  const big = $('#evBig');
  if (first) {
    big.dataset.id = first.e.id;
    big.innerHTML = `<span class="eb-ico">${first.e.ico}</span><div><p class="eb-name">${esc(first.e.name)}</p><p class="eb-at">о ${mmss(first.at)}</p></div><b class="eb-cd">${first.at - ct <= 0 ? 'зараз!' : mmss(first.at - ct)}</b>`;
  }
  $('#evList').innerHTML = rest.map(({ e, at }) => `<li data-id="${e.id}" class="${at - ct <= 10 ? 'soon' : ''}"><span>${e.ico}</span><p>${esc(e.name)}<small>о ${mmss(at)}</small></p><b>${mmss(at - ct)}</b></li>`).join('');
  const r = roshInfo(ct);
  $('#roshState').innerHTML = r ? `${ct < r.min ? `🐉 Респ між <b>${mmss(r.min)}</b> і <b>${mmss(r.max)}</b>` : ct < r.max ? '🐉 Рошан <b>може бути живим</b> — перевір!' : '🐉 Рошан <b>живий</b>'}${ct < r.aegis ? ` · 🛡 аегіс до <b>${mmss(r.aegis)}</b>` : ''}<small> · вбито ${S.roshKills} ${plural(S.roshKills, 'раз', 'рази', 'разів')}</small>`
    : '🐉 Рошан живий. Убили — тисни кнопку, порахую респ і аегіс.';
  $('#tormState').innerHTML = S.torm != null ? `🔷 Терментор знову о <b>${mmss(S.torm)}</b>` : `🔷 Перший Терментор о <b>15:00</b>`;
  heroNow(ct);
}
setInterval(tick, 250);
async function heroNow(ct) {
  const box = $('#heroNow');
  if (!box || !S.hero || !HEROES) return;
  const h = heroById(S.hero), part = heroNow.part && heroNow.part.id === S.hero ? heroNow.part.b : null, b = BUILD[S.hero] || part;
  if ((!b || b.failed) && !heroNow.busy && Date.now() > (heroNow.retry || 0)) { // не частіше разу на хвилину, щоб не впертися в ліміт OpenDota
    heroNow.busy = true; heroNow.retry = Date.now() + 60000; const id = S.hero;
    build(id).then(r => { heroNow.busy = false; heroNow.part = { id, b: r }; }, () => { heroNow.busy = false; });
  }
  if (!b) return;
  const min = ct / 60, nx = b.core.find(x => x.med > min) || b.core[b.core.length - 1];
  const html = `<img src="${heroImg(h)}" alt=""><div><p class="hn-k">Граєш на <b>${esc(h.localized_name)}</b></p>${nx ? `<p class="hn-next">Ціль зараз: <button class="ilink" data-item="${nx.k}"><img src="${itemImg(nx.k)}" alt="">${esc(IT[nx.k].dname)}</button></p><p class="hn-t">${nx.good ? `встигни до ${nx.good} хв — тоді частіше перемагають` : `зазвичай збирають до ${nx.med} хв`}</p>` : ''}</div><a class="hn-go" href="#hero/${h.id}" aria-label="Відкрити героя">›</a>`;
  if (box.dataset.h !== html) { box.dataset.h = html; box.innerHTML = html; }
}

function viewMatch() {
  return `<div class="match">
    <section id="heroNow" class="hero-now">${S.hero ? '<p class="muted">Завантажую збірку…</p>' : '<p class="muted">Обери героя, на якому граєш, у вкладці «Герої» — тут з\'явиться, що збирати зараз.</p>'}</section>
    <section class="clock">
      <p class="clk-k">Час гри</p>
      <p class="clk" id="clk">0:00</p>
      <div class="clk-ctl">
        <button data-adj="-10">−10</button><button data-adj="-1">−1</button>
        <button id="clkBtn" class="clk-main">▶</button>
        <button data-adj="1">+1</button><button data-adj="10">+10</button>
      </div>
      <form class="clk-sync" id="syncForm"><input id="syncIn" inputmode="numeric" placeholder="напр. 12:34" aria-label="Час з гри"><button>Синхронізувати з грою</button></form>
      <button class="clk-reset" id="clkReset">⟲ Нова гра (0:00)</button>
    </section>
    <section class="ev-big" id="evBig"></section>
    <ul class="ev-list" id="evList"></ul>
    <section class="objs">
      <p id="roshState"></p>
      <div class="obj-btns"><button class="danger" id="roshKill">🐉 Рошан убитий</button>${S.rosh != null ? '<button id="roshUndo">Скасувати</button>' : ''}</div>
      <p id="tormState"></p>
      <div class="obj-btns"><button id="tormKill">🔷 Терментор убитий</button>${S.torm != null ? '<button id="tormUndo">Скасувати</button>' : ''}</div>
    </section>
    <details class="ev-set"><summary>🔔 Які таймери показувати і як нагадувати</summary>
      <div class="set-row"><label>Нагадувати за <select id="leadSel">${[5, 10, 15, 20, 30].map(x => `<option ${x === S.lead ? 'selected' : ''}>${x}</option>`).join('')}</select> с до події</label></div>
      <div class="set-row"><label class="sw"><input type="checkbox" id="voiceOn" ${S.voice ? 'checked' : ''}> Голосом</label><button type="button" class="vtest" id="voiceTest">▶ Послухати</button><label class="sw"><input type="checkbox" id="vibOn" ${S.vib ? 'checked' : ''}> Вібрацією</label></div>
      <ul class="ev-toggles">${EVENTS.map(e => `<li><label class="sw"><input type="checkbox" data-ev="${e.id}" ${evOn(e) ? 'checked' : ''}> ${e.ico} ${esc(e.name)}</label><p>${esc(e.why)}</p></li>`).join('')}</ul>
      <p class="muted small">Таймінги для патча ${PATCH}. Екран не гасне, поки таймер іде.</p>
    </details>
  </div>`;
}
function bindMatch(v) {
  v.addEventListener('click', e => {
    const b = e.target.closest('button, li[data-id], #evBig');
    if (!b) return;
    if (b.id === 'voiceTest') return speak(sayText(EVENTS.find(x => x.id === 'tormentor'), S.lead), `voice/tormentor-${S.lead}.mp3`);
    if (b.dataset.adj) return setClock(now() + +b.dataset.adj);
    if (b.id === 'clkBtn') { if (!S.clock.run && S.voice) { speak('Таймер запущено', 'voice/start.mp3'); EVENTS.filter(evOn).forEach(x => fetch(`voice/${x.id}-${x.lead || S.lead}.mp3`).catch(() => {})); } return setClock(now(), !S.clock.run); }
    if (b.id === 'clkReset') { if (S.clock.base || S.clock.run) { if (!confirm('Почати нову гру? Таймер, Рошан і Терментор скинуться.')) return; } S.rosh = null; S.roshKills = 0; S.torm = null; setClock(0, false); return render(); }
    if (b.id === 'roshKill') { S.rosh = Math.floor(now()); S.roshKills++; save(); toast('🐉 Записав. Аегіс — 5 хв, респ — у вікні нижче.'); return render(); }
    if (b.id === 'roshUndo') { S.roshKills = Math.max(0, S.roshKills - 1); S.rosh = null; save(); return render(); }
    if (b.id === 'tormKill') { S.torm = Math.floor(now()) + ROSH.torm; save(); return render(); }
    if (b.id === 'tormUndo') { S.torm = null; save(); return render(); }
    const id = b.dataset.id || (b.id === 'evBig' && b.dataset.id);
    const ev = EVENTS.find(x => x.id === id) || { aegis: 1, roshmin: 1, roshmax: 1 }[id] && { why: 'Рошан: після вбивства відроджується через 8–11 хв (з 7.42 — щоразу на хвилину швидше, мінімум 5). Аегіс діє 5 хв.', name: 'Рошан', ico: '🐉' };
    if (ev) sheet(`<h3>${ev.ico} ${esc(ev.name)}</h3><p>${esc(ev.why)}</p>`);
  });
  $('#syncForm', v).addEventListener('submit', e => {
    e.preventDefault();
    const m = $('#syncIn').value.trim().replace(/[−–]/, '-').match(/^(-)?(\d{1,3})(?::|\.|\s)?(\d{2})$/);
    if (!m) return toast('Введи час як у грі, напр. 12:34');
    if (S.voice) speak('Таймер запущено', 'voice/start.mp3'); setClock((m[1] ? -1 : 1) * (+m[2] * 60 + +m[3]), true); $('#syncIn').value = ''; toast('⏱ Таймер іде разом з грою');
  });
  v.addEventListener('change', e => {
    const x = e.target;
    if (x.dataset.ev) { S.ev[x.dataset.ev] = x.checked; }
    if (x.id === 'leadSel') S.lead = +x.value;
    if (x.id === 'voiceOn') S.voice = x.checked;
    if (x.id === 'vibOn') S.vib = x.checked;
    save(); tick();
  });
  heroes().then(() => tick()).catch(() => {});
  tick();
}

// ---------- Герої ----------
let hq = { q: '', attr: '', role: '', sort: 'name' };
function heroGrid() {
  const q = hq.q.toLowerCase();
  let list = HEROES.filter(h => (!hq.attr || h.primary_attr === hq.attr) && (!hq.role || h.roles.includes(hq.role)) && (!q || h.localized_name.toLowerCase().includes(q) || (h.aliases || []).some(a => String(a).toLowerCase().startsWith(q))));
  if (hq.sort === 'wr') list = [...list].sort((a, b) => wr(b) - wr(a));
  if (hq.sort === 'pop') list = [...list].sort((a, b) => b[S.rank + '_pick'] - a[S.rank + '_pick']);
  return list.map(h => `<a class="h-tile${h.id === S.hero ? ' mine' : ''}" href="#hero/${h.id}"><img loading="lazy" src="${heroImg(h)}" alt=""><span>${esc(h.localized_name)}</span><em class="${wr(h) >= 52 ? 'up' : wr(h) < 48 ? 'down' : ''}">${wr(h)}%</em></a>`).join('') || '<p class="muted">Нічого не знайдено</p>';
}
async function viewHeroes(v) {
  v.innerHTML = '<p class="loading">Завантажую героїв…</p>';
  await heroes();
  v.innerHTML = `<div class="heroes">
    <div class="h-top"><h2>Герої</h2><label class="rank">Мій ранг <select id="rankSel">${RANKS.map((r, i) => `<option value="${i + 1}" ${i + 1 === S.rank ? 'selected' : ''}>${r}</option>`).join('')}</select></label></div>
    <input class="search" id="hq" type="search" placeholder="Пошук: Pudge, Invoker, am…" value="${esc(hq.q)}">
    <div class="chips" id="hAttr"><button data-a="" class="${!hq.attr ? 'on' : ''}">Усі</button>${Object.entries(ATTR).map(([k, [n, c]]) => `<button data-a="${k}" style="--c:${c}" class="${hq.attr === k ? 'on' : ''}">${n}</button>`).join('')}</div>
    <div class="h-sub"><select id="hRole"><option value="">Будь-яка роль</option>${Object.entries(ROLES).map(([k, n]) => `<option value="${k}" ${hq.role === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <select id="hSort"><option value="name">А–Я</option><option value="wr" ${hq.sort === 'wr' ? 'selected' : ''}>Вінрейт на моєму ранзі</option><option value="pop" ${hq.sort === 'pop' ? 'selected' : ''}>Популярність</option></select></div>
    <p class="muted small">% — вінрейт у публічних іграх на ранзі ${RANKS[S.rank - 1]} за останній тиждень.</p>
    <div class="h-grid" id="hGrid">${heroGrid()}</div></div>`;
  const re = () => { $('#hGrid').innerHTML = heroGrid(); };
  $('#hq').addEventListener('input', e => { hq.q = e.target.value; re(); });
  $('#hAttr').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; hq.attr = b.dataset.a; $$('#hAttr button').forEach(x => x.classList.toggle('on', x === b)); re(); });
  $('#hRole').addEventListener('change', e => { hq.role = e.target.value; re(); });
  $('#hSort').addEventListener('change', e => { hq.sort = e.target.value; re(); });
  $('#rankSel').addEventListener('change', e => { S.rank = +e.target.value; save(); re(); });
}
const itemBtn = (k, extra = '') => IT[k] ? `<button class="it" data-item="${k}"><img loading="lazy" src="${itemImg(k)}" alt=""><span>${esc(IT[k].dname)}</span>${extra}</button>` : '';
async function viewHero(v, id) {
  v.innerHTML = '<p class="loading">Завантажую героя…</p>';
  await heroes();
  const h = heroById(id);
  if (!h) { v.innerHTML = '<p class="muted">Героя не знайдено</p>'; return; }
  const [a, c] = ATTR[h.primary_attr] || ['', '#888'];
  const games = M.filter(m => m.hero === h.id), wins = games.filter(m => m.win).length;
  v.innerHTML = `<div class="hero">
    <a class="back" href="#heroes">‹ Усі герої</a>
    <header class="hp-head" style="--c:${c}"><img src="${heroImg(h)}" alt=""><div>
      <h2>${esc(h.localized_name)}</h2>
      <p class="hp-meta"><span class="attr">${a}</span><span>${h.attack_type === 'Melee' ? '🗡 Ближній бій' : '🏹 Дальній бій'}</span><span>${wr(h)}% перемог на ${RANKS[S.rank - 1]}</span></p>
      <p class="hp-roles">${h.roles.map(r => `<span title="${esc(ROLE_WHY[r] || '')}">${ROLES[r] || r}</span>`).join('')}</p>
    </div></header>
    <div class="hp-act"><button class="btn ${S.hero === h.id ? 'on' : ''}" id="pickHero">${S.hero === h.id ? '✓ Граю на ньому' : '🎮 Граю на ньому зараз'}</button><button class="btn ghost" id="addHeroMatch">+ Записати гру</button></div>
    ${games.length ? `<p class="hp-mine">Твої ігри на ньому: <b>${games.length}</b>, перемог <b>${pct(wins, games.length)}%</b></p>` : ''}
    <section class="bld" id="bld"><p class="loading">Рахую збірку…</p></section>
    ${COMBOS.some(c => [c.a, c.b].includes(heroKey(h))) ? `<section class="dr-cb"><h3>🤝 Зв'язки на лінії</h3>${COMBOS.filter(c => [c.a, c.b].includes(heroKey(h))).map(c => comboCard(c)).join('')}</section>` : ''}
    <section class="mu" id="mu"></section>
  </div>`;
  $('#pickHero').onclick = () => { S.hero = S.hero === h.id ? null : h.id; save(); render(); if (S.hero) toast('Готово! На вкладці «Матч» буде підказка, що збирати.'); };
  $('#addHeroMatch').onclick = () => addMatch(h.id);
  try {
    const b = await build(h.id);
    const tl = b.core.map(x => `<li><b>${x.good || x.med}<small>хв</small></b><div class="tl-m">${itemBtn(x.k)}
        <p class="tl-n">${x.good ? `Зібрав до <b>${x.good} хв</b> — гра частіше виграна. Пізніше — вінрейт падає.` : `Зазвичай збирають до ${x.med} хв, але навіть вчасно виграють рідше половини ігор.`}</p>
        <div class="tl-b">${x.b.map(r => `<span class="${r.p >= 50 ? 'up' : 'down'}" title="${r.n} ігор"><i style="--p:${r.p}%"></i>до ${r.t}′ · ${r.p}%</span>`).join('')}</div></div></li>`).join('');
    $('#bld').innerHTML = `<h3>Збірка</h3><p class="muted small">Те, що найчастіше купують на цьому герої в останніх публічних іграх (OpenDota). Натисни на предмет — поясню простими словами.</p>
      <div class="ph"><p class="ph-k">🧺 Старт</p><div class="its">${b.start.map(k => itemBtn(k)).join('')}</div></div>
      <div class="ph"><p class="ph-k">🌅 Рання гра</p><div class="its">${b.early.map(k => itemBtn(k)).join('')}</div></div>
      <div class="ph"><p class="ph-k">⚔️ Середина</p><div class="its">${b.mid.map(k => itemBtn(k)).join('')}</div></div>
      <div class="ph"><p class="ph-k">👑 Пізня гра</p><div class="its">${b.late.map(k => itemBtn(k)).join('')}</div></div>
      ${tl ? `<h3 class="tl-h">⏱ Ідеальні таймінги</h3>
      <p class="muted small">З реальних ігор: до якої хвилини треба зібрати предмет, щоб перемагати частіше. Смужки — відсоток перемог залежно від того, коли предмет зібрали.</p>
      <ol class="tl">${tl}</ol>` : b.failed ? '<p class="muted small">⏱ Таймінги зараз не завантажились (OpenDota тимчасово обмежує запити). Спробуй за хвилину.</p>' : ''}`;
  } catch (e) { $('#bld').innerHTML = `<p class="muted">Не вдалося завантажити збірку (${esc(e.message)}). Перевір інтернет.</p>`; }
  try {
    const mu = (await api(`heroes/${h.id}/matchups`, 72)).filter(x => x.games_played >= 15).map(x => ({ h: heroById(x.hero_id), w: x.wins / x.games_played })).filter(x => x.h);
    if (mu.length >= 10) {
      mu.sort((x, y) => x.w - y.w);
      const row = (l, cls) => l.map(x => `<a href="#hero/${x.h.id}" class="mu-h ${cls}"><img loading="lazy" src="${heroIcon(x.h)}" alt=""><span>${esc(x.h.localized_name)}</span><b>${Math.round(x.w * 100)}%</b></a>`).join('');
      $('#mu').innerHTML = `<h3>Проти кого</h3><p class="muted small">Вінрейт ${esc(h.localized_name)} проти цих героїв (у професійних і рейтингових іграх).</p>
        <p class="mu-k bad">😰 Складно проти</p><div class="mu-row">${row(mu.slice(0, 6), 'bad')}</div>
        <p class="mu-k good">😎 Легко проти</p><div class="mu-row">${row(mu.slice(-6).reverse(), 'good')}</div>`;
    }
  } catch (e) { /* матчапи — не обов'язково */ }
}

// ---------- Предмети ----------
let iq = { q: '', cat: 'all' };
const ICATS = { all: 'Усі', cheap: 'До 1000', mid: '1000–3000', big: '3000+', cons: 'Витратні' };
function itemGrid() {
  const q = iq.q.toLowerCase();
  const list = Object.entries(IT).filter(([k, v]) => isShop(k, v) && (!q || v.dname.toLowerCase().includes(q)) && ({ all: 1, cheap: v.cost < 1000 && !isCons(k, v), mid: v.cost >= 1000 && v.cost < 3000, big: v.cost >= 3000, cons: isCons(k, v) })[iq.cat])
    .sort((a, b) => a[1].cost - b[1].cost);
  return list.map(([k, v]) => `<button class="i-tile${ITEM_TIPS[k] ? ' tip' : ''}" data-item="${k}"><img loading="lazy" src="${CDN + v.img}" alt=""><span>${esc(v.dname)}</span><em>${v.cost}</em></button>`).join('') || '<p class="muted">Нічого не знайдено</p>';
}
async function viewItems(v) {
  v.innerHTML = '<p class="loading">Завантажую предмети…</p>';
  await items();
  v.innerHTML = `<div class="items"><h2>Предмети</h2>
    <input class="search" id="iq" type="search" placeholder="Пошук: BKB, Blink, Manta…" value="${esc(iq.q)}">
    <div class="chips" id="iCat">${Object.entries(ICATS).map(([k, n]) => `<button data-c="${k}" class="${iq.cat === k ? 'on' : ''}">${n}</button>`).join('')}</div>
    <p class="muted small">⭐ — є пояснення простими словами. Ціна — у золоті.</p>
    <div class="i-grid" id="iGrid">${itemGrid()}</div></div>`;
  $('#iq').addEventListener('input', e => { iq.q = e.target.value; $('#iGrid').innerHTML = itemGrid(); });
  $('#iCat').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; iq.cat = b.dataset.c; $$('#iCat button').forEach(x => x.classList.toggle('on', x === b)); $('#iGrid').innerHTML = itemGrid(); });
}
const ukStat = s => STAT_WORDS.reduce((a, [en, uk]) => a.split(en).join(uk), s); // довші фрази в STAT_WORDS стоять першими
async function itemSheet(k) {
  await items();
  const v = IT[k];
  if (!v) return;
  const tip = ITEM_TIPS[k];
  const stats = (v.attrib || []).filter(a => a.display).map(a => ukStat(a.display.replace('{value}', a.value)));
  const comps = (v.components || []).filter(c => IT[c]), into = (USED_IN[k] || []).filter(c => isShop(c, IT[c]));
  sheet(`<div class="is-head"><img src="${CDN + v.img}" alt=""><div><h3>${esc(v.dname)}</h3><p class="is-cost">🪙 ${v.cost || '—'}${v.cd ? ` · ⏳ перезарядка ${v.cd} с` : ''}${v.mc ? ` · 💧 ${v.mc} мани` : ''}</p></div></div>
    ${tip ? `<div class="is-tip"><p><b>Простими словами:</b> ${esc(tip.s)}</p><p><b>Коли брати:</b> ${esc(tip.w)}</p></div>` : '<p class="muted small">Простого пояснення для цього предмета ще немає — нижче, що він дає, і офіційний опис.</p>'}
    ${stats.length ? `<p class="is-k">Що дає</p><ul class="is-stats">${stats.map(s => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
    ${comps.length ? `<p class="is-k">З чого збирається</p><div class="its">${comps.map(c => itemBtn(c)).join('')}</div>` : ''}
    ${into.length ? `<p class="is-k">Входить у</p><div class="its">${into.map(c => itemBtn(c)).join('')}</div>` : ''}
    ${(v.abilities || []).length ? `<details class="is-off"><summary>Офіційний опис (англ.)</summary>${v.abilities.map(a => `<p><b>${esc(a.title)}</b> <small>${esc(a.type)}</small><br>${esc(a.description).replace(/\n/g, '<br>')}</p>`).join('')}</details>` : ''}`);
}

// ---------- Статистика ----------
function streaks() {
  let cur = 0, best = 0, run = 0;
  const s = [...M].sort((a, b) => a.t - b.t);
  for (const m of s) { run = m.win ? run + 1 : 0; best = Math.max(best, run); }
  for (let i = s.length - 1; i >= 0; i--) { if (i === s.length - 1) cur = s[i].win ? 1 : -1; else if (s[i].win === s[s.length - 1].win) cur += cur > 0 ? 1 : -1; else break; }
  return { cur, best };
}
function group(key, label, min = 1) {
  const g = {};
  for (const m of M) { const k = key(m); if (k == null) continue; (g[k] ||= { n: 0, w: 0 }).n++; if (m.win) g[k].w++; }
  return Object.entries(g).filter(([, x]) => x.n >= min).map(([k, x]) => ({ k, label: label(k), n: x.n, w: x.w, p: pct(x.w, x.n) }));
}
const bars = l => l.map(x => `<li><span>${x.label}</span><i style="--p:${x.p}%" class="${x.p >= 55 ? 'up' : x.p < 45 ? 'down' : ''}"></i><b>${x.p}%</b><small>${x.n}</small></li>`).join('');
async function viewStats(v) {
  await heroes().catch(() => {});
  const n = M.length, w = M.filter(m => m.win).length, st = streaks();
  const recent = [...M].sort((a, b) => b.t - a.t);
  const byHero = group(m => m.hero, k => { const h = heroById(k); return h ? `<img src="${heroIcon(h)}" alt="">${esc(h.localized_name)}` : '?'; }).sort((a, b) => b.n - a.n);
  const good = byHero.filter(x => x.n >= 3).sort((a, b) => b.p - a.p || b.n - a.n);
  const kda = M.filter(m => m.k != null && m.d != null);
  const avg = f => kda.length ? (kda.reduce((s, m) => s + f(m), 0) / kda.length).toFixed(1) : 0;
  const tod = group(m => Math.floor(new Date(m.t).getHours() / 6), k => ['🌙 Ніч (0–6)', '🌅 Ранок (6–12)', '☀️ День (12–18)', '🌆 Вечір (18–24)'][k]).sort((a, b) => a.k - b.k);
  const last2 = recent.slice(0, 2);
  const tilt = last2.length === 2 && last2.every(m => !m.win) && Date.now() - last2[0].t < 3 * 36e5;
  const today = M.filter(m => new Date(m.t).toDateString() === new Date().toDateString());
  v.innerHTML = `<div class="stats">
    <div class="st-head"><h2>Моя статистика</h2><button class="btn" id="addM">+ Записати гру</button></div>
    ${!n ? `<section class="st-empty"><p class="st-e-big">📊</p><p>Записуй кожну гру — перемога чи поразка, на кому, яка позиція. Я порахую вінрейт, найкращих героїв і час, коли ти граєш найкраще.</p><p class="muted small">Або підтягни ігри автоматично з OpenDota нижче.</p></section>` : `
    <section class="st-hero">
      <div class="st-wr ${pct(w, n) >= 50 ? 'up' : 'down'}"><b>${pct(w, n)}%</b><span>перемог</span></div>
      <div class="st-wl"><p><b class="w">${w}</b> перемог · <b class="l">${n - w}</b> поразок</p>
        <p>${st.cur > 0 ? `🔥 Серія перемог: <b>${st.cur}</b>` : `🧊 Поразок поспіль: <b>${-st.cur}</b>`} · рекорд <b>${st.best}</b></p>
        ${today.length ? `<p>Сьогодні: <b>${today.filter(m => m.win).length}–${today.filter(m => !m.win).length}</b></p>` : ''}
        ${kda.length ? `<p>Середнє K/D/A: <b>${avg(m => m.k)} / ${avg(m => m.d)} / ${avg(m => m.a)}</b></p>` : ''}</div>
      <div class="st-strip" title="Останні 20 ігор: зліва — найновіша">${recent.slice(0, 20).map(m => `<i class="${m.win ? 'w' : 'l'}"></i>`).join('')}</div>
    </section>
    ${tilt ? '<p class="st-tilt">🧘 Дві поразки поспіль за останні години. Зроби перерву хвилин на 15 — після паузи вінрейт зазвичай вищий, ніж при грі «щоб відігратися».</p>' : ''}
    <div class="st-cols">
      <section><h3>Герої</h3><ul class="bars heroes-b">${bars(byHero.slice(0, 8))}</ul>
        ${good.length ? `<p class="small">💪 Найкраще виходить на <b>${heroById(good[0].k)?.localized_name || '?'}</b> (${good[0].p}% з ${good[0].n} ігор)</p>` : '<p class="muted small">Зіграй 3+ гри на героєві — скажу, на кому виходить найкраще.</p>'}</section>
      <section><h3>Позиції</h3><ul class="bars">${bars(group(m => m.pos || null, k => POS[k]).sort((a, b) => a.k - b.k))}</ul>
        <h3>Час доби</h3><ul class="bars">${bars(tod)}</ul></section>
    </div>
    <section><h3>Історія</h3><ul class="hist">${recent.slice(0, 60).map(m => { const h = heroById(m.hero); return `<li class="${m.win ? 'w' : 'l'}">${h ? `<img src="${heroIcon(h)}" alt="">` : ''}<p><b>${h ? esc(h.localized_name) : '?'}</b><small>${new Date(m.t).toLocaleDateString('uk', { day: 'numeric', month: 'short' })}${m.pos ? ' · ' + POS[m.pos] : ''}${m.dur ? ' · ' + Math.round(m.dur / 60) + ' хв' : ''}${m.note ? ' · ' + esc(m.note) : ''}</small></p>${m.k != null ? `<span class="kda">${m.k}/${m.d}/${m.a}</span>` : ''}<em>${m.win ? 'Перемога' : 'Поразка'}</em><button class="x" data-del="${esc(m.id)}" aria-label="Видалити">✕</button></li>`; }).join('')}</ul></section>`}
    <section class="st-import"><h3>🔗 Підтягнути ігри з Dota 2</h3>
      <p class="small">Встав свій Friend ID (у грі: Друзі → «Додати друга», або з посилання OpenDota/Dotabuff). У налаштуваннях Dota 2 має бути увімкнено «Відкрити загальнодоступні дані матчів».</p>
      <form id="impForm"><input id="steamIn" inputmode="numeric" placeholder="Friend ID, напр. 123456789" value="${esc(S.steam)}"><button class="btn">Підтягнути</button></form>
      <p class="muted small" id="impMsg"></p>
      <div class="st-io"><button class="btn ghost" id="expBtn">⬇ Зберегти копію</button><label class="btn ghost">⬆ Відновити з копії<input type="file" id="impFile" accept=".json,application/json" hidden></label></div>
    </section>
  </div>`;
  $('#addM').onclick = () => addMatch(S.hero);
  v.onclick = e => { const d = e.target.closest('[data-del]'); if (d && confirm('Видалити цю гру зі статистики?')) { M = M.filter(m => m.id !== d.dataset.del); saveM(); render(); } };
  $('#impForm').onsubmit = async e => {
    e.preventDefault();
    let id = $('#steamIn').value.trim().replace(/\D/g, '');
    if (!id) return toast('Встав Friend ID');
    if (id.length > 12) id = String(BigInt(id) - 76561197960265728n); // Steam64 → Friend ID
    S.steam = id; save();
    $('#impMsg').textContent = 'Завантажую…';
    try {
      const [p, ms] = await Promise.all([api(`players/${id}`, 0), api(`players/${id}/matches?limit=200`, 0)]);
      if (!ms.length) { $('#impMsg').textContent = 'Ігор не знайдено. Перевір ID і чи відкриті дані матчів у налаштуваннях Dota 2.'; return; }
      const have = new Set(M.map(m => m.id));
      let add = 0;
      for (const x of ms) {
        const id2 = 'od' + x.match_id;
        if (have.has(id2)) continue;
        M.push({ id: id2, t: x.start_time * 1000, hero: x.hero_id, win: (x.player_slot < 128) === x.radiant_win, pos: null, k: x.kills, d: x.deaths, a: x.assists, dur: x.duration, src: 'od' });
        add++;
      }
      saveM();
      if (p.rank_tier) { S.rank = Math.min(8, Math.max(1, Math.floor(p.rank_tier / 10))); save(); }
      toast(`✅ ${p.profile ? esc(p.profile.personaname) + ': ' : ''}додано ${add} ${plural(add, 'гру', 'гри', 'ігор')}`);
      render();
    } catch (err) { $('#impMsg').textContent = 'Не вдалося: ' + err.message; }
  };
  $('#expBtn').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ v: 1, matches: M, state: S }, null, 1)], { type: 'application/json' }));
    a.download = `dota-stats-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  };
  $('#impFile').onchange = async e => {
    try {
      const d = JSON.parse(await e.target.files[0].text());
      if (!Array.isArray(d.matches)) throw new Error('не той файл');
      const have = new Set(M.map(m => m.id));
      const add = d.matches.filter(m => m && m.id && !have.has(m.id) && typeof m.win === 'boolean');
      M.push(...add); saveM(); toast(`Відновлено ${add.length} ігор`); render();
    } catch (err) { toast('Не вдалося прочитати файл: ' + err.message); }
  };
}
async function addMatch(heroId) {
  await heroes().catch(() => {});
  const h0 = heroId && heroById(heroId);
  sheet(`<h3>Записати гру</h3><form id="mForm" class="mform">
    <label>Герой<input list="heroDL" id="mHero" placeholder="Почни писати ім'я" value="${h0 ? esc(h0.localized_name) : ''}" required></label>
    <datalist id="heroDL">${(HEROES || []).map(h => `<option value="${esc(h.localized_name)}">`).join('')}</datalist>
    <div class="wl"><label><input type="radio" name="res" value="1" required><span>🏆 Перемога</span></label><label><input type="radio" name="res" value="0"><span>💀 Поразка</span></label></div>
    <p class="mf-k">Позиція</p><div class="posr">${[1, 2, 3, 4, 5].map(i => `<label><input type="radio" name="pos" value="${i}"><span>${i}</span></label>`).join('')}</div>
    <p class="mf-k">K / D / A <small class="muted">(не обов'язково)</small></p><div class="kda-in"><input id="mK" inputmode="numeric" placeholder="K"><input id="mD" inputmode="numeric" placeholder="D"><input id="mA" inputmode="numeric" placeholder="A"></div>
    <label>Нотатка<input id="mNote" maxlength="80" placeholder="Що вдалося / що ні"></label>
    <button class="btn big">Зберегти</button></form>`);
  $('#mForm').onsubmit = e => {
    e.preventDefault();
    const name = $('#mHero').value.trim().toLowerCase(), h = HEROES.find(x => x.localized_name.toLowerCase() === name);
    if (!h) return toast('Обери героя зі списку');
    const f = new FormData(e.target), num = id => { const x = $(id).value.trim(); return x === '' ? null : Math.max(0, parseInt(x, 10) || 0); };
    M.push({ id: 'm' + Date.now(), t: Date.now(), hero: h.id, win: f.get('res') === '1', pos: +f.get('pos') || null, k: num('#mK'), d: num('#mD'), a: num('#mA'), note: $('#mNote').value.trim() });
    saveM(); $('#sheet').close(); toast(f.get('res') === '1' ? '🏆 Записав перемогу!' : '💀 Записав. Наступна буде нашою!');
    if (location.hash === '#stats') render();
  };
}

// ---------- 🎯 Драфт: команди, кого брати, лінії, що збирати ----------
const D = S.draft = Object.assign({ ally: [null, null, null, null, null], enemy: [null, null, null, null, null], pos: {} }, S.draft || {}); // ally[0] — це я
const heroKey = h => h.name.replace('npc_dota_hero_', '');
const POS_SET = Object.fromEntries(Object.entries(POS_LIST).map(([p, l]) => [p, new Set(l.split(' '))]));
function fit(h) { // наскільки герой підходить на позиції 1–5 (ролі OpenDota + типові позиції)
  const r = new Set(h.roles), k = heroKey(h), on = p => POS_SET[p].has(k) ? 3 : 0;
  return [-9,
    (r.has('Carry') ? 3 : -2) + (r.has('Escape') ? .5 : 0) - (r.has('Support') ? 2 : 0) - (on(3) || on(4) || on(5) ? 2 : 0) - (on(2) ? .5 : 0),
    on(2) + (r.has('Nuker') ? .5 : 0) + (r.has('Carry') ? .5 : 0) - (r.has('Support') ? 1.5 : 0),
    on(3) + (r.has('Durable') ? 1 : 0) + (r.has('Initiator') ? 1 : 0) - (r.has('Support') ? 1 : 0),
    on(4) + (r.has('Support') ? 1 : 0) + (r.has('Disabler') ? .5 : 0) + (r.has('Initiator') ? .5 : 0) - (r.has('Carry') ? 1 : 0),
    on(5) + (r.has('Support') ? 2 : 0) + (r.has('Disabler') ? .5 : 0) - (r.has('Carry') ? 2 : 0)];
}
function assign(ids, fixed = {}) { // найкращий розподіл героїв по позиціях: перебір усіх варіантів (≤ 120)
  const F = Object.fromEntries(ids.map(id => [id, fit(heroById(id))]));
  let best = null, bs = -1e9;
  const rec = (i, used, cur, sc) => {
    if (i === ids.length) { if (sc > bs) { bs = sc; best = { ...cur }; } return; }
    for (let p = 1; p <= 5; p++) if (!(used & 1 << p) && (!fixed[ids[i]] || fixed[ids[i]] === p)) { cur[ids[i]] = p; rec(i + 1, used | 1 << p, cur, sc + F[ids[i]][p]); }
  };
  rec(0, 0, {}, 0);
  return best || (Object.keys(fixed).length ? assign(ids) : {});
}
const EMU = {}; // матчапи ворогів: EMU[ворог][герой] = { w, n } — перемоги ворога проти героя
async function loadMU(ids) { await Promise.all(ids.filter(id => !EMU[id]).map(async id => { EMU[id] = Object.fromEntries((await api(`heroes/${id}/matchups`, 72)).map(x => [x.hero_id, { w: x.wins, n: x.games_played }])); })); }
// + : герой h сильніший за e. Мало ігор — підтягуємо до 50% (ніби ще 30 ігор 50/50), щоб випадкові +28% не заважали
const advOf = (h, e) => { const m = EMU[e] && EMU[e][h]; return m && m.n >= 5 ? (.5 - (m.w + 15) / (m.n + 30)) * 100 : null; };
const sgn = x => (x > 0 ? '+' : '') + x.toFixed(1) + '%';
let dq = { pos: 0 };
function recommend() {
  const taken = new Set([...D.ally, ...D.enemy].filter(Boolean)), allies = D.ally.slice(1).filter(Boolean), enemies = D.enemy.filter(Boolean);
  const busy = Object.values(assign(allies, D.pos)), free = [1, 2, 3, 4, 5].filter(p => !busy.includes(p)), ak = new Set(allies.map(id => heroKey(heroById(id))));
  const all = HEROES.filter(h => !taken.has(h.id)).map(h => {
    const f = fit(h), p = dq.pos || free.reduce((a, b) => f[b] > f[a] ? b : a, free[0] || 1);
    const edges = enemies.map(e => ({ e, a: advOf(h.id, e) })).filter(x => x.a != null);
    const adv = edges.length ? edges.reduce((s, x) => s + x.a, 0) / edges.length : 0, meta = Math.max(-6, Math.min(6, wr(h) - 50));
    const cb = comboWith(heroKey(h), ak);
    return { h, p, f: f[p], adv, edges, cb, score: adv * 1.2 + meta * .5 + Math.min(f[p], 3) + (cb ? 3 : 0) }; // придатність лише «пропускає», ранжують вінрейт і контрпіки
  }).filter(x => x.f >= 2).sort((a, b) => b.score - a.score);
  if (dq.pos) return all.slice(0, 10);
  const out = []; // вільна позиція: по черзі найкращий для кожної вільної позиції, щоб не було самих саппортів
  for (let r = 0; out.length < 10 && r < 10; r++) for (const p of free) { const x = all.filter(y => y.p === p)[r]; if (x && out.length < 10) out.push(x); }
  return out.sort((a, b) => b.score - a.score);
}
function vsItems(enemies, support) {
  const ok = w => w === 'a' || (support ? w === 's' : w === 'c'), out = [];
  for (const t of TRAITS) { const hs = enemies.filter(e => t.heroes.split(' ').includes(heroKey(heroById(e)))); if (hs.length) out.push({ t, hs }); }
  for (const t of TRAIT_COUNT) { const hs = enemies.filter(e => heroById(e).roles.includes(t.role)); if (hs.length >= Math.max(2, Math.round(t.min * enemies.length / 5))) out.push({ t, hs }); }
  return out.map(({ t, hs }) => ({ t, hs, items: t.items.filter(([k, w]) => ok(w) && IT[k]).map(x => x[0]) })).filter(x => x.items.length);
}
const slot = (side, i) => { const h = D[side][i] && heroById(D[side][i]); return `<button class="slot${h ? ' on' : ''}${side === 'ally' && !i ? ' me' : ''}" data-slot="${side}:${i}">${h ? `<img src="${heroImg(h)}" alt=""><span>${esc(h.localized_name)}</span>` : `<i>+</i><span>${side === 'ally' && !i ? 'Я' : side === 'ally' ? 'Союзник' : 'Ворог'}</span>`}</button>`; };
const icon = id => { const h = heroById(id); return h ? `<img class="ic" src="${heroIcon(h)}" alt="${esc(h.localized_name)}" title="${esc(h.localized_name)}">` : ''; };
const heroByKey = k => HEROES.find(h => heroKey(h) === k);
const comboWith = (k, keys) => COMBOS.find(c => (c.a === k && keys.has(c.b)) || (c.b === k && keys.has(c.a)));
function comboCard(c, note = '', cls = '') {
  const A = heroByKey(c.a), B = heroByKey(c.b);
  if (!A || !B) return '';
  return `<article class="cb ${cls}"><div class="cb-duo"><a href="#hero/${A.id}"><img src="${heroImg(A)}" alt=""></a><b>+</b><a href="#hero/${B.id}"><img src="${heroImg(B)}" alt=""></a></div>
    <div class="cb-body"><p class="cb-lane">${LANE_NAME[c.lane]}${note ? ` · ${note}` : ''}</p><h4>${esc(c.title)} <small>${esc(A.localized_name)} + ${esc(B.localized_name)}</small></h4>
    <p>${esc(c.why)}</p><ol>${c.how.map(x => `<li>${esc(x)}</li>`).join('')}</ol><p class="cb-ab">${c.abil.map(x => `<span>${esc(x)}</span>`).join('')}</p></div></article>`;
}
function combosHtml(meId, allies, enemies) {
  const ak = new Set(allies.map(id => heroKey(heroById(id)))), ek = new Set(enemies.map(id => heroKey(heroById(id))));
  const out = [];
  if (meId) { // зв'язки з моїм героєм: хто з союзників уже є, кого ще можна взяти
    const mk = heroKey(heroById(meId));
    for (const c of COMBOS.filter(c => c.a === mk || c.b === mk)) {
      const pk = c.a === mk ? c.b : c.a;
      out.push(ak.has(pk) ? comboCard(c, '✅ партнер уже в команді', 'have') : ek.has(pk) ? '' : comboCard(c, '💡 попроси союзника взяти', 'idea'));
    }
  }
  if (!meId) for (const c of COMBOS) { // мене ще нема: підказати партнера для союзника
    const have = ak.has(c.a) ? c.a : ak.has(c.b) ? c.b : null, pk = have === c.a ? c.b : c.a;
    if (have && !ak.has(pk) && !ek.has(pk)) out.push(comboCard(c, `💡 візьми ${esc(heroByKey(pk)?.localized_name || '')} — зв'язка з ${esc(heroByKey(have)?.localized_name || '')}`, 'idea'));
  }
  for (const c of COMBOS) if (ak.has(c.a) && ak.has(c.b) && !(meId && [c.a, c.b].includes(heroKey(heroById(meId))))) out.push(comboCard(c, '✅ у вашій команді', 'have'));
  for (const c of COMBOS) if (ek.has(c.a) && ek.has(c.b)) out.push(comboCard(c, '⚠️ у ворогів — не стійте купою, тримай BKB/Force', 'enemy'));
  const all = Object.keys(LANE_NAME).map(l => `<p class="dm-k">${LANE_NAME[l]}</p>${COMBOS.filter(c => c.lane === l).map(c => comboCard(c)).join('')}`).join('');
  return `<section class="dr-cb"><h3>🤝 Зв'язки на лінії</h3>${out.filter(Boolean).join('') || '<p class="muted small">Поки в драфті немає відомих зв\'язок. Нижче — усі, які я знаю.</p>'}
    <details class="cb-all"><summary>Усі зв'язки (${COMBOS.length})</summary>${all}</details></section>`;
}
async function viewDraft(v) {
  v.innerHTML = '<p class="loading">Завантажую…</p>';
  await Promise.all([heroes(), items()]);
  const enemies = D.enemy.filter(Boolean), allies = D.ally.filter(Boolean), me = D.ally[0] && heroById(D.ally[0]);
  await loadMU(enemies).catch(() => {});
  const ours = assign(allies, D.pos), theirs = assign(enemies);
  const rec = me ? [] : recommend();
  let meHtml = '';
  if (me) {
    const f = fit(me), order = [1, 2, 3, 4, 5].sort((a, b) => f[b] - f[a]), myPos = ours[me.id], support = myPos >= 4;
    const edges = enemies.map(e => ({ e, a: advOf(me.id, e) })).filter(x => x.a != null).sort((a, b) => a.a - b.a);
    const vs = vsItems(enemies, support), lane = LANES.find(l => l.ours.includes(myPos));
    meHtml = `<section class="dr-me">
      <div class="dm-head"><img src="${heroImg(me)}" alt=""><div><p class="muted small">Ти граєш на</p><h3>${esc(me.localized_name)}</h3>
        <p class="dm-pos">Найкраще: <b>${POS[order[0]]}</b>${f[order[1]] >= 2 ? `, також ${POS[order[1]]}` : ''}</p>
        <p class="muted small">У цьому драфті ти — <b>${POS[myPos] || '?'}</b>${lane ? `, ${lane.name.toLowerCase()} (${lane.hint})` : ''}</p></div></div>
      ${edges.length ? `<p class="dm-k">Ти проти їхніх героїв</p><div class="dm-edges">${edges.map(x => `<span class="${x.a >= 2 ? 'up' : x.a <= -2 ? 'down' : ''}">${icon(x.e)}${sgn(x.a)}</span>`).join('')}</div>
        <p class="muted small">${edges[0].a <= -3 ? `⚠️ Найнебезпечніший для тебе — <b>${esc(heroById(edges[0].e).localized_name)}</b>. Не бийся з ним сам на сам.` : '👍 Явно поганих матчапів немає.'}</p>` : ''}
    </section>
    <section class="dr-build" id="drBuild"><p class="loading">Рахую збірку…</p></section>
    ${vs.length ? `<section class="dr-vs"><h3>🛡 Проти цієї команди</h3>${vs.map(x => `<div class="vs-row"><p><b>${x.t.ico} ${esc(x.t.name)}</b> ${x.hs.map(icon).join('')}</p><p class="muted small">${esc(x.t.why)}</p><div class="its">${x.items.map(k => itemBtn(k)).join('')}</div></div>`).join('')}</section>` : enemies.length ? '' : '<p class="muted small dr-tip">Додай ворогів — підкажу, що збирати саме проти них.</p>'}`;
  }
  const laneRow = l => {
    const o = allies.filter(id => l.ours.includes(ours[id])), t = enemies.filter(id => l.theirs.includes(theirs[id]));
    const pairs = o.flatMap(a => t.map(b => advOf(a, b))).filter(x => x != null), adv = pairs.length ? pairs.reduce((s, x) => s + x, 0) / pairs.length : null;
    return `<li><div class="ln-n"><b>${l.name}</b><small>${l.hint}</small></div><div class="ln-t">${o.map(icon).join('') || '<em>—</em>'}</div>
      <span class="ln-vs ${adv == null ? '' : adv >= 1.5 ? 'up' : adv <= -1.5 ? 'down' : ''}">${adv == null ? 'vs' : sgn(adv)}</span><div class="ln-t">${t.map(icon).join('') || '<em>?</em>'}</div></li>`;
  };
  v.innerHTML = `<div class="draft">
    <div class="st-head"><h2>Драфт</h2><button class="btn ghost" id="drReset">Очистити</button></div>
    <p class="dr-k">💚 Моя команда</p><div class="slots">${[0, 1, 2, 3, 4].map(i => slot('ally', i)).join('')}</div>
    <p class="dr-k red">❤️ Вороги</p><div class="slots">${[0, 1, 2, 3, 4].map(i => slot('enemy', i)).join('')}</div>
    ${me ? meHtml : `<section class="dr-rec"><h3>Кого взяти</h3>
      <p class="muted small">${enemies.length ? `Враховую, проти кого з ${enemies.length} ${plural(enemies.length, 'ворога', 'ворогів', 'ворогів')} герой сильний, вінрейт на ${RANKS[S.rank - 1]} і вільну позицію в команді.` : 'Ворогів ще не видно (ти береш першим) — показую сильних на твоєму ранзі героїв, які підходять на вільну позицію. Додаси ворогів — порахую контрпіки.'}</p>
      <div class="chips" id="drPos">${[0, 1, 2, 3, 4, 5].map(p => `<button data-dpos="${p}" class="${dq.pos === p ? 'on' : ''}">${p ? POS[p] : 'Вільна позиція'}</button>`).join('')}</div>
      <ol class="rec">${rec.map(x => `<li><img src="${heroImg(x.h)}" alt=""><div><p><b>${esc(x.h.localized_name)}</b> <small>${POS[x.p]}</small></p>
        <p class="rec-why">${x.cb ? `<span class="cbt">🤝 зв'язка з ${esc(heroByKey(x.cb.a === heroKey(x.h) ? x.cb.b : x.cb.a).localized_name)}</span>` : ''}${x.edges.filter(e => e.a >= 3).sort((a, b) => b.a - a.a).slice(0, 2).map(e => `<span class="up">контрить ${esc(heroById(e.e).localized_name)} ${sgn(e.a)}</span>`).join('')}${x.edges.filter(e => e.a <= -4).slice(0, 1).map(e => `<span class="down">слабкий проти ${esc(heroById(e.e).localized_name)}</span>`).join('')}<span>${wr(x.h)}% перемог</span></p></div>
        <button class="btn" data-take="${x.h.id}">Беру</button></li>`).join('') || '<p class="muted">Нікого не знайшов — зніми фільтр позиції.</p>'}</ol></section>`}
    ${combosHtml(me && me.id, allies, enemies)}
    ${allies.length + enemies.length ? `<section class="dr-lanes"><h3>🛣 Лінії</h3><p class="muted small">Як, найімовірніше, стануть обидві команди (за ролями героїв). % — наскільки наша лінія сильніша чи слабша за ворожу.</p>
      <ul class="lanes">${LANES.map(laneRow).join('')}</ul>
      ${allies.length ? `<p class="dm-k">Позиції нашої команди <small class="muted">(тисни, щоб змінити)</small></p><ul class="setpos">${allies.map(id => `<li>${icon(id)}<span>${esc(heroById(id).localized_name)}</span><div>${[1, 2, 3, 4, 5].map(p => `<button data-setpos="${id}:${p}" class="${ours[id] === p ? 'on' : ''}">${p}</button>`).join('')}</div></li>`).join('')}</ul>` : ''}</section>` : ''}
  </div>`;
  v.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.slot) { const [side, i] = b.dataset.slot.split(':'); return heroPicker(side, +i); }
    if (b.dataset.take) { D.ally[0] = +b.dataset.take; S.hero = D.ally[0]; save(); toast('🎮 Готово! Нижче — лінія і що збирати.'); return render(); }
    if (b.dataset.dpos != null) { dq.pos = +b.dataset.dpos; return render(); }
    if (b.dataset.setpos) { const [id, p] = b.dataset.setpos.split(':').map(Number); for (const k in D.pos) if (D.pos[k] === p) delete D.pos[k]; D.pos[id] = p; save(); return render(); }
    if (b.id === 'drReset' && confirm('Очистити обидві команди?')) { D.ally = [null, null, null, null, null]; D.enemy = [null, null, null, null, null]; D.pos = {}; save(); render(); }
  };
  if (me) build(me.id).then(bd => {
    const el = $('#drBuild'); if (!el) return;
    el.innerHTML = `<h3>🧺 Що збирати</h3>
    <div class="ph"><p class="ph-k">Старт</p><div class="its">${bd.start.map(k => itemBtn(k)).join('')}</div></div>
    <div class="ph"><p class="ph-k">Рання гра</p><div class="its">${bd.early.map(k => itemBtn(k)).join('')}</div></div>
    ${bd.core.length ? `<div class="ph"><p class="ph-k">Основні предмети по черзі</p><ol class="core">${bd.core.map(x => `<li>${itemBtn(x.k)}<small>${x.good ? `до ${x.good} хв` : `~${x.med} хв`}</small></li>`).join('')}</ol></div>` : ''}
    <div class="ph"><p class="ph-k">Пізня гра</p><div class="its">${bd.late.map(k => itemBtn(k)).join('')}</div></div>
    <a class="more" href="#hero/${me.id}">Детальніше про таймінги й контрпіки ›</a>`;
  }).catch(() => { const el = $('#drBuild'); if (el) el.innerHTML = '<p class="muted">Не вдалося завантажити збірку — перевір інтернет.</p>'; });
}
function heroPicker(side, i) {
  const cur = D[side][i], taken = new Set([...D.ally, ...D.enemy].filter(Boolean));
  const grid = q => HEROES.filter(h => !q || h.localized_name.toLowerCase().includes(q) || (h.aliases || []).some(a => String(a).toLowerCase().startsWith(q)))
    .map(h => `<button class="pk" data-pk="${h.id}" ${taken.has(h.id) && h.id !== cur ? 'disabled' : ''}><img loading="lazy" src="${heroIcon(h)}" alt=""><span>${esc(h.localized_name)}</span></button>`).join('');
  sheet(`<h3>${side === 'ally' ? (i ? 'Союзник' : 'Мій герой') : 'Ворог'}</h3><input class="search" id="pq" type="search" placeholder="Пошук героя"><div class="pk-grid" id="pkg">${grid('')}</div>
    ${cur ? '<button class="btn ghost big" id="pkDel">Прибрати з драфту</button>' : ''}`);
  $('#pq').oninput = e => { $('#pkg').innerHTML = grid(e.target.value.trim().toLowerCase()); };
  const set = id => { delete D.pos[cur]; D[side][i] = id; if (side === 'ally' && !i) S.hero = id; save(); $('#sheet').close(); render(); };
  $('#sheetBody').onclick = e => { const b = e.target.closest('[data-pk]'); if (b && !b.disabled) set(+b.dataset.pk); if (e.target.id === 'pkDel') set(null); };
}
console.assert((() => { const keep = HEROES; HEROES = [{ id: 1, name: 'npc_dota_hero_antimage', roles: ['Carry', 'Escape'] }, { id: 2, name: 'npc_dota_hero_crystal_maiden', roles: ['Support', 'Disabler'] }, { id: 3, name: 'npc_dota_hero_axe', roles: ['Initiator', 'Durable', 'Carry'] }];
  const a = assign([1, 2, 3]); HEROES = keep; return a[1] === 1 && a[2] === 5 && a[3] === 3; })(), 'assign');

// ---------- Поради ----------
function viewGuide() {
  const when = e => e.list ? { siege: '5:00, 10:00… кожні 5 хв; після 30:00 — кожні 2,5 хв', water: '2:00 і 4:00', neutral: '15:00, 30:00, 50:00, 65:00', tormentor: '15:00, потім через 10 хв після вбивства' }[e.id] : `${mmss(e.at)}, далі кожні ${e.every % 60 ? mmss(e.every) : e.every / 60 + ' хв'}`;
  return `<div class="guide"><h2>Поради</h2>
    <section class="cheat"><h3>⏱ Шпаргалка таймінгів <small>патч ${PATCH}</small></h3>
      <ul>${EVENTS.map(e => `<li><span>${e.ico}</span><b>${esc(e.name)}</b><em>${when(e)}</em></li>`).join('')}
      <li><span>🐉</span><b>Рошан</b><em>респ 8–11 хв після вбивства, щоразу на 1 хв швидше (мін. 5); аегіс — 5 хв</em></li></ul></section>
    ${GUIDE.map(([t, l]) => `<section class="g-sec"><h3>${t}</h3>${l.map(([a, b]) => `<details><summary>${esc(a)}</summary><p>${esc(b)}</p></details>`).join('')}</section>`).join('')}
    <section class="gloss"><h3>📖 Словник гравця</h3><input class="search" id="gq" type="search" placeholder="Що означає…"><dl id="gl">${glossHtml('')}</dl></section>
    <p class="muted small foot">Дані про героїв і предмети — <a href="https://www.opendota.com" target="_blank" rel="noopener">OpenDota</a>. Dota 2 — торгова марка Valve; це неофіційний фанатський помічник.</p>
  </div>`;
}
const glossHtml = q => GLOSSARY.filter(([a, b]) => !q || (a + b).toLowerCase().includes(q)).map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join('');

// ---------- Каркас ----------
function sheet(html) {
  const d = $('#sheet');
  $('#sheetBody').innerHTML = html;
  if (!d.open) d.showModal();
  $('#sheetBody').scrollTop = 0;
}
document.addEventListener('click', e => {
  const it = e.target.closest('[data-item]');
  if (it) { e.preventDefault(); itemSheet(it.dataset.item); }
  if (e.target.id === 'sheet' || e.target.closest('#sheetX')) $('#sheet').close();
});
async function render() {
  const [r, arg] = (location.hash.slice(1) || 'match').split('/');
  const v = $('#view'), tab = r === 'hero' ? 'heroes' : r;
  $$('.nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + tab));
  const nv = v.cloneNode(false); v.replaceWith(nv); // знімає старі обробники
  try {
    if (r === 'heroes') await viewHeroes(nv);
    else if (r === 'hero') await viewHero(nv, arg);
    else if (r === 'items') await viewItems(nv);
    else if (r === 'stats') await viewStats(nv);
    else if (r === 'draft') await viewDraft(nv);
    else if (r === 'guide') { nv.innerHTML = viewGuide(); $('#gq', nv).addEventListener('input', e => { $('#gl').innerHTML = glossHtml(e.target.value.toLowerCase()); }); }
    else { nv.innerHTML = viewMatch(); bindMatch(nv); }
  } catch (e) { nv.innerHTML = `<p class="muted">Не вдалося завантажити дані: ${esc(e.message)}. Перевір інтернет і спробуй ще раз.</p>`; }
}
let lastRoute = '';
window.addEventListener('hashchange', () => { const r = location.hash; render(); if (r.split('/')[0] !== lastRoute.split('/')[0] || r.startsWith('#hero/')) scrollTo(0, 0); lastRoute = r; });
render();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
let installEv = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEv = e; $('#install').hidden = false; });
$('#install').onclick = async () => { if (!installEv) return; installEv.prompt(); await installEv.userChoice; installEv = null; $('#install').hidden = true; };
