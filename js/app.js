import { createStore } from './store.js?v=dev';
import { leagueId } from '../firebase-config.js?v=dev';
import { DSJ_HILLS, readResult, readHillK, startDsj, autoHill } from './dsj.js?v=dev';
import {
  FIS_POINTS, DEFAULT_BONUS, DEFAULT_CHAMP, DEFAULT_PENALTY, TRIPLE, TEAM, TEAM_SIZE, buildWeekends, isLocked,
  snakeOrder, teams, canPick, lineupFor, validLineup, computeAll, racePoints, longestJump, wcStandings,
  countsForLeague, isMain, recordIds, scoringSettings,
  raceStart, lockTime, lockRace, firstRace, canTriple, genderLockTime, isGenderLocked, SPLIT_LOCK_FROM,
} from './scoring.js?v=dev';
import {
  esc, icon, flag, countryName, fold, avatar, toast, modal, confirmModal, choose, hash, randomId, COLORS, LOGO, LOGO_DARK, MOUNTAINS,
} from './ui.js?v=dev';

// ================================================================ stan

const DATA = 'data';
const root = document.getElementById('root');

let state = null;        // wspólny stan ligi (Firebase / localStorage)
let store = null;
let athletes = [];       // data/athletes.json
let athSeason = 0;       // sezon, dla którego zbudowano listę (ranking = sezon wcześniejszy)
let byId = {};
let calendar = null;
let standings = null;    // data/standings.json (końcowa klasyfikacja zeszłego sezonu)
let hills = {};         // data/hills.json – zdjęcia skoczni z Wikimedia Commons
let histComps = [];   // data/history.json – 150 znanych konkursów z historii (gra „Konkurs dnia”)
let hilldata = {};      // data/hilldata.json – HS, punkt K i rekordy PŚ skoczni (z PDF FIS)
let weekends = [];
let results = {};        // raceId -> wyniki
let calc = null;
let lastPicks = null;
let presence = {};       // { pid: { t, view } } – kto ma otwartą aplikację i na której zakładce
const ONLINE_MS = 45 * 1000;   // bez sygnału dłużej niż 45 s = gracz nieobecny
let localPick = null;   // wybór zrobiony na tym urządzeniu – bez podwójnego powiadomienia

const ui = {
  authMode: null, gender: 'ALL', q: '', hideTaken: true, weekend: null, editRecord: false, limit: 150,
  wcGender: 'M', wcSeason: 'current', menu: false,
};

const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* tryb prywatny */ } },
};
const SESSION_KEY = `skoki-session-${leagueId || 'main'}`;
let session = LS.get(SESSION_KEY, {});   // { role: 'admin' | 'player', id, h }

// ================================================================ pomocnicze

const fmtDay = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' });
const fmtDow = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtLong = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
const range = (a, b) => {
  if (a === b) return fmtDay(a);
  const da = new Date(a + 'T12:00:00'); const db = new Date(b + 'T12:00:00');
  return da.getMonth() === db.getMonth() ? `${da.getDate()}–${fmtDay(b)}` : `${fmtDay(a)} – ${fmtDay(b)}`;
};
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const daysTo = (iso) => Math.round((new Date(iso + 'T00:00:00') - new Date(today() + 'T00:00:00')) / 864e5);
const inDays = (n) => (n === 0 ? 'dziś' : n === 1 ? 'jutro' : `za ${n} dni`);
const pl = (n, one, few, many) => {
  const m10 = n % 10; const m100 = n % 100;
  if (n === 1) return one;
  return m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many;
};
const seasonLabel = (s) => `${s - 1}/${String(s).slice(2)}`;

const P = (pid) => state.participants.find((p) => p.id === pid);
// Nazwa drużyny (osobna od loginu); dla starszych kont – login.
const tname = (p) => (p ? p.team || p.name : '?');
const pname = (pid) => tname(P(pid));
// gracz i administrator to osobne konta; sesja pamięta skrót hasła, więc zmiana hasła wylogowuje
const me = () => (session.role === 'player' && P(session.id)?.passHash === session.h ? P(session.id) : null);
const isAdmin = () => session.role === 'admin' && !!state.setup?.adminHash && session.h === state.setup.adminHash;
const leagueReady = () => !!state.setup?.adminUser;
const USER_RE = /^[\p{L}\d_.-]{3,20}$/u;
const userHash = (username, password) => hash(state.setup.salt, `u:${username.toLowerCase()}:${password}`);
const adminHashOf = (salt, username, password) => hash(salt, `a:${username.toLowerCase()}:${password}`);
const phase = () => (!state.draftStarted ? 'signup' : state.picks.length < state.draftOrder.length * TEAM_SIZE ? 'draft' : 'season');

const prettyName = (full) => {
  const parts = String(full || '').split(' ');
  const last = parts.filter((x) => x === x.toUpperCase() && /[A-ZÀ-Ž]/.test(x));
  const first = parts.filter((x) => !last.includes(x));
  return { first: first.join(' '), last: last.map((x) => x.charAt(0) + x.slice(1).toLowerCase()).join(' ') || full };
};
const athInfo = (id, fallback) => byId[id] || fallback || { id, name: id, nation: '' };
function ath(id, { fallback, short = false, gender = true, photo = false } = {}) {
  const a = athInfo(id, fallback);
  const n = prettyName(a.name);
  const g = gender && a.gender ? `<span class="g ${a.gender === 'W' ? 'w' : ''}">${a.gender === 'W' ? 'K' : 'M'}</span>` : '';
  return `<span class="ath${hasProfile(a.id) ? ' athlink' : ''}" ${hasProfile(a.id) ? `data-ath="${a.id}" title="Profil zawodnika"` : ''}>${photo ? portrait(a) : g}${flag(a.nation)}<span class="nm">${short ? '' : esc(n.first) + ' '}<b>${esc(n.last)}</b></span></span>`;
}
// Portret z FIS albo inicjały, gdy FIS nie ma zdjęcia.
function portrait(a, cls = '') {
  const n = prettyName(a.name);
  const ini = `${n.first.charAt(0)}${n.last.charAt(0)}`;
  const w = a.gender === 'W' ? 'w' : '';
  return a.photo
    ? `<img class="ph ${cls} ${w}" src="${DATA}/${esc(a.photo)}" alt="" loading="lazy">`
    : `<span class="ph ini ${cls} ${w}">${esc(ini)}</span>`;
}
const ownerOf = (aid) => Object.entries(calc.teams).find(([, ids]) => ids.includes(aid))?.[0];
function owner(pid, extra = '') {
  const p = P(pid);
  if (!p) return '<span class="muted xs">wolny</span>';
  return `<span class="owner"><span class="sw" style="background:${p.color}"></span>${esc(tname(p))}${extra}</span>`;
}
const raceLabel = (r) => `${r.category === 'QUA' ? 'Kwalifikacje' : 'Konkurs'} ${r.gender === 'W' ? 'kobiet' : 'mężczyzn'}`;
const CHAMP = 'Mistrzostwa Świata';
const champTag = (cls = '') => `<span class="tag champ ${cls}">${icon('star')}${CHAMP}</span>`;
const hillShort = (d) => (/Flying/.test(d) ? 'mamucia' : /Normal/.test(d) ? 'normalna' : 'duża');
// dane skoczni konkursu: { hs, k, records: { M, W } }
const hillOf = (r) => hilldata[`${r.place}|${/Flying/.test(r.discipline) ? 'F' : /Normal/.test(r.discipline) ? 'N' : 'L'}`];
// „PREVC D.” -> „Prevc D.”
const recName = (rec) => rec.name.replace(/^([A-Z'\- ]+?) ([A-Z][a-z]?\.)$/, (_, last, ini) => `${last.charAt(0)}${last.slice(1).toLowerCase()} ${ini}`);

const raceStarted = (r) => new Date() >= raceStart(r);
// godzina startu w czasie przeglądarki (FIS podaje czas lokalny skoczni)
const localTime = (r) => raceStart(r).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });

function weekendStatus(w) {
  const t = today();
  if (t > w.end) return 'past';
  if (t >= w.start) return 'live';
  return 'next';
}
const currentWeekend = () => weekends.find((w) => weekendStatus(w) !== 'past') || weekends[weekends.length - 1];
const fmtLock = (d) => d.toLocaleString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// Od SPLIT_LOCK_FROM kobiety i mężczyźni blokują się osobno – pokazujemy obie godziny (już minione pomijamy)
// „Zmiany do X” albo przy osobnej blokadzie „Zmiany: kobiety do X · mężczyźni do Y”
const changesLabel = (w, bold = false) => {
  const t = lockLabel(w);
  const b = (x) => (bold ? `<b>${x}</b>` : x);
  return /kobiety do|mężczyźni do/.test(t) ? `Zmiany: ${b(t)}` : `Zmiany do ${b(t)}`;
};
const lockLabel = (w) => {
  const tbd = lockRace(w)?.time ? '' : ' (FIS nie podał jeszcze godziny startu)';
  if (w.start >= SPLIT_LOCK_FROM) {
    const parts = [['W', 'kobiety'], ['M', 'mężczyźni']].map(([g, l]) => [l, genderLockTime(w, g)]).filter(([, t]) => t && t > new Date());
    if (parts.length > 1 && parts[0][1].getTime() !== parts[1][1].getTime()) return parts.map(([l, t]) => `${l} do ${fmtLock(t)}`).join(' · ') + tbd;
    if (parts.length === 1) return `${parts[0][0]} do ${fmtLock(parts[0][1])}` + tbd;
  }
  return fmtLock(lockTime(w)) + tbd;
};

async function save(fn, okMsg) {
  try {
    await store.update(fn);
    if (okMsg) toast(okMsg, 'ok');
    return true;
  } catch (e) {
    toast(e.message || String(e), 'err');
    return false;
  }
}
const fail = (msg) => { throw new Error(msg); };

// ================================================================ start

async function loadData() {
  const get = async (p) => {
    const r = await fetch(`${DATA}/${p}?v=${Date.now()}`);
    if (!r.ok) throw new Error(`${p}: ${r.status}`);
    return r.json();
  };
  const [a, c, s, h, hd, hc] = await Promise.all([get('athletes.json'), get('calendar.json'), get('standings.json').catch(() => null),
    get('hills.json').catch(() => ({})), get('hilldata.json').catch(() => ({})), get('history.json').catch(() => null)]);
  profIndex = new Set(await get('profiles/index.json').catch(() => []));
  profSummary = await get('profiles/summary.json').catch(() => ({}));
  const legends = await get('legends.json').catch(() => ({}));
  hills = h || {};
  histComps = hc?.competitions || [];
  hilldata = hd || {};
  athletes = a.athletes;
  athSeason = a.season;
  byId = Object.fromEntries(athletes.map((x, i) => [x.id, { ...x, idx: i + 1 }]));
  calendar = c;
  standings = s;
  // emeryci z punktami zeszłego sezonu – nie do draftu, tylko do Skokdle i wyświetlania
  for (const r of s?.previous?.retired || []) byId[r.id] = byId[r.id] || { ...r, idx: 9999 };
  // legendy i emeryci (wszyscy punktujący w PŚ od 1979/80) – do gier; aktywni są już w byId z athletes.json
  for (const [id, L] of Object.entries(legends)) {
    if (!byId[id]) byId[id] = { id, name: L.n, nation: L.c, gender: L.g, born: L.y, wc: 0, idx: 99999, retired: true, legend: true };
    if (!profSummary[id]) profSummary[id] = L;
  }
  weekends = buildWeekends(c.events.filter((e) => !e.cancelled));
  const races = weekends.flatMap((w) => w.races).filter((r) => r.hasResults);
  const bundle = await get('results.json').catch(() => ({}));
  const missing = races.filter((r) => !bundle[r.id]);
  const loaded = await Promise.all(missing.map((r) => get(`results/${r.id}.json`).catch(() => null)));
  missing.forEach((r, i) => { if (loaded[i]) bundle[r.id] = loaded[i]; });
  for (const r of races) if (bundle[r.id]) results[r.id] = bundle[r.id];
}

// Ostatnie sprawdzenie wyników przez bota (GitHub Actions) – bot publikuje stronę tylko przy zmianach,
// więc czas sprawdzenia bierzemy z publicznego API GitHuba (limit 60 zapytań/h – pytamy co 3 min).
let lastCheck = null;
async function fetchLastCheck() {
  try {
    const r = await fetch('https://api.github.com/repos/hipisttv/skoki-draft/actions/workflows/fis.yml/runs?per_page=5&status=success');
    if (!r.ok) return;
    const run = (await r.json()).workflow_runs?.find((x) => x.event !== 'push');
    if (run) lastCheck = new Date(run.updated_at);
  } catch { /* bez sieci / limit – zostaje poprzednia wartość */ }
  updateSyncBar();
}
const agoLabel = (d) => {
  const min = Math.round((Date.now() - d) / 60000);
  if (min < 1) return 'przed chwilą';
  if (min < 60) return `${min} min temu`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} godz. temu`;
  return d.toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const clock = (d) => d.toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function syncBar() {
  if (!calendar) return '';
  const changed = new Date(calendar.updated);
  const stale = lastCheck && Date.now() - lastCheck > 90 * 60000;
  return `<div class="syncbar ${stale ? 'stale' : ''}" id="syncbar" title="Bot sprawdza wyniki co ok. 15 minut. Strona sama dociąga nowe dane co 3 minuty.">
    <span class="sync-dot"></span>
    <span>Wyniki z <b>Berkutschi</b> sprawdzone: <b>${lastCheck ? agoLabel(lastCheck) : '…'}</b>${lastCheck ? ` <span class="muted">(${clock(lastCheck)})</span>` : ''}</span>
    <span class="sync-sep">·</span><span>ostatnia zmiana danych: <b>${clock(changed)}</b></span></div>`;
}
// aktualizacja samego paska (bez przerysowania całej strony)
function updateSyncBar() {
  const el = document.getElementById('syncbar');
  if (el) el.outerHTML = syncBar();
}

// Bot publikuje calendar.json tylko przy nowych danych – zmiana „updated” = trzeba dociągnąć resztę.
// Wersja kodu (skrót commita z adresu skryptu, wstawiany przy wdrożeniu). Gdy na serwerze jest nowsza,
// otwarta karta przeładowuje się sama – inaczej działałaby na starym kodzie aż do ręcznego odświeżenia.
const APP_VER = new URL(import.meta.url).searchParams.get('v') || 'dev';
async function checkAppVersion() {
  if (APP_VER === 'dev') return false;
  try {
    const html = await (await fetch(`index.html?x=${Date.now()}`, { cache: 'no-store' })).text();
    const ver = html.match(/app\.js\?v=([a-z0-9]+)/)?.[1];
    const typing = document.activeElement?.matches?.('input, textarea') && document.activeElement.value;
    if (ver && ver !== 'dev' && ver !== APP_VER && !typing) { location.reload(); return true; }
  } catch { /* bez sieci */ }
  return false;
}

let refreshing = false;
async function refreshData() {
  if (document.hidden || refreshing || !calendar) return;
  refreshing = true;
  if (await checkAppVersion()) return;
  try {
    const r = await fetch(`${DATA}/calendar.json?v=${Date.now()}`);
    if (r.ok && (await r.json()).updated !== calendar.updated) {
      await loadData();
      render();
      toast('Nowe dane z FIS', 'ok');
    }
  } catch { /* brak sieci – spróbujemy przy następnym razie */ }
  refreshing = false;
}

async function init() {
  try {
    await loadData();
  } catch (e) {
    root.innerHTML = `<div class="wrap"><div class="card empty">${icon('info')}<b>Nie udało się wczytać danych FIS</b>${esc(e.message)}</div></div>`;
    return;
  }
  try {
    store = await createStore(onState);
  } catch (e) {
    root.innerHTML = `<div class="wrap"><div class="card empty">${icon('info')}<b>Nie udało się połączyć z bazą ligi</b>
      Sprawdź połączenie z internetem i odśwież stronę. (${esc(e.message)})
      <div style="margin-top:1rem"><button class="primary" onclick="location.reload()">Odśwież</button></div></div></div>`;
    return;
  }
  function onState(s) {
    if (lastPicks !== null && s.picks.length > lastPicks && s.picks.length) {
      const i = s.picks.length - 1;
      const pid = snakeOrder(s.draftOrder)[i]?.pid;
      const p = s.participants.find((x) => x.id === pid);
      const n = prettyName(athInfo(s.picks[i]).name);
      if (pid !== session.id && s.picks[i] !== localPick) toast(`${p ? `${tname(p)} (${p.name})` : '?'} wybiera: ${n.first} ${n.last}`);
    }
    lastPicks = s.picks.length;
    const first = !state;
    state = s;
    if (first) beat(); // pierwszy sygnał obecności od razu po wczytaniu danych
    render();
  }
  window.addEventListener('hashchange', () => { ui.menu = false; ui.navMore = false; ui.editRecord = false; beat(); render(true); });
  // nowe dane z FIS (wyniki, listy startowe, godziny) – sprawdzamy co 3 min i po powrocie do karty
  setInterval(() => { refreshData(); fetchLastCheck(); }, 3 * 60 * 1000);
  setInterval(updateSyncBar, 60 * 1000);
  fetchLastCheck();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshData(); fetchLastCheck(); } });
  // sygnał obecności co 15 s; poczekalnię i draft odświeżamy, gdy ktoś wejdzie lub wyjdzie
  store.onPresence((p) => {
    const before = lobbyKey();
    presence = p;
    if (lobbyKey() !== before && ['draft', 'admin', 'ranking', ''].includes(currentView())) render();
  });
  beat();
  setInterval(beat, 10000);
  // zamknięcie karty / wyjście z aplikacji – od razu sygnał „wyszedł”, żeby draft nie czekał 45 s
  window.addEventListener('pagehide', () => { const m = state && me(); if (m && phase() !== 'season') store.heartbeat(m.id, 'left', 0); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) beat(); });
  // w trakcie zapisów i draftu co 5 s sprawdzamy, czy ktoś nie zniknął (pauza / wznowienie)
  setInterval(() => {
    if (!state || phase() === 'season') return;
    const before = ui.pauseKey;
    ui.pauseKey = lobbyKey();
    if (before !== ui.pauseKey || ['draft', 'admin'].includes(currentView())) render();
  }, 5000);
}

const currentView = () => (location.hash.slice(1) || 'ranking').split('/')[0];
// Sygnał obecności tylko w czasie zapisów i draftu – w sezonie nie jest potrzebny (oszczędza limit Firebase).
function beat() {
  const m = state && me();
  if (m && phase() !== 'season') store.heartbeat(m.id, currentView());
}
const online = (pid) => !!presence[pid] && presence[pid].view !== 'left' && Date.now() - presence[pid].t < ONLINE_MS;
// W trakcie draftu: gracze bez połączenia – draft czeka na ich powrót
const absentPlayers = () => (phase() === 'draft' ? state.participants.filter((p) => !online(p.id)) : []);
const draftPaused = () => absentPlayers().length > 0;
const awayFor = (pid) => {
  const t = presence[pid]?.t;
  if (!t) return '';
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  return sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min ${sec % 60} s`;
};
const inLobby = (pid) => online(pid) && presence[pid].view === 'draft';
const lobbyKey = () => (state ? state.participants.map((p) => `${p.id}:${inLobby(p.id) ? 1 : online(p.id) ? 2 : 0}`).join(',') : '');
const maxPlayers = () => state.setup?.maxPlayers || state.participants.length;
// Draft może ruszyć, gdy liga jest pełna i wszyscy gracze są w poczekalni (zakładka Draft otwarta)
function draftBlocker() {
  const ps = state.participants;
  if (ps.length < 2) return 'Potrzeba co najmniej 2 graczy.';
  if (ps.length < maxPlayers()) return `Brakuje graczy: ${ps.length} z ${maxPlayers()} ma konto.`;
  const away = ps.filter((p) => !inLobby(p.id));
  if (away.length) return `W poczekalni brakuje: ${away.map((p) => tname(p)).join(', ')}.`;
  return '';
}

// ================================================================ render

const NAV = [
  ['ranking', 'Ranking', 'trophy'],
  ['druzyny', 'Drużyny', 'team'],
  ['kalendarz', 'Kalendarz', 'calendar'],
  ['puchar', 'Puchar Świata', 'globe'],
  ['gry', 'Kącik gier', 'game'],
  ['analityka', 'Analityka', 'chart'],
  ['draft', 'Draft', 'draft'],
  ['zawodnicy', 'Zawodnicy', 'list'],
  ['zasady', 'Zasady', 'info'],
  ['nagrody', 'Nagrody', 'trophy'],
  ['admin', 'Admin', 'settings'],
];

function render(scrollTop = false) {
  if (!state) return;
  calc = computeAll(state, weekends, results, byId);
  addSeasonStats(calc);
  const kept = keepInputs();
  if (!leagueReady()) { root.innerHTML = screenCreate(); restoreInputs(kept); return; }
  if (!me() && !isAdmin()) {
    if (location.hash === '#zasady') { root.innerHTML = `<main class="wrap"><a class="back" href="#">${icon('back')}Logowanie</a>${zasady()}</main>`; return; }
    root.innerHTML = screenAuth(); restoreInputs(kept); return;
  }

  const [view, arg] = (location.hash.slice(1) || 'ranking').split('/');
  const views = { ranking, druzyny, kalendarz, race: raceView, puchar, analityka, draft, zawodnicy, zasady, nagrody, admin: adminView, wiecej, zawodnik: profileView, gry, gra: graView, skok: skokView };
  const fn = views[view] && (view !== 'admin' || isAdmin()) ? views[view] : ranking;
  const active = view === 'race' ? 'kalendarz' : view === 'zawodnik' ? 'zawodnicy' : views[view] ? view : 'ranking';
  const y = window.scrollY;
  const focusId = document.activeElement?.id;
  const sel = focusId && document.activeElement.selectionStart;

  const weeksScroll = document.getElementById('weeks')?.scrollLeft;
  const skY = document.querySelector('.skwin > .skok')?.scrollTop;
  root.innerHTML = shell(active, fn(arg));
  restoreInputs(kept);
  skPaint();
  document.body.classList.toggle('sk-lock', !!document.querySelector('.skpanel'));
  const skp = document.querySelector('.skwin > .skok');
  if (skp && skY) skp.scrollTop = skY;
  const weeks = document.getElementById('weeks');
  if (weeks) {
    const on = weeks.querySelector('.on');
    weeks.scrollLeft = weeksScroll ?? (on ? on.offsetLeft - weeks.clientWidth / 2 + on.clientWidth / 2 : 0);
  }
  if (!scrollTop) window.scrollTo(0, y); else window.scrollTo(0, 0);
  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) { el.focus(); try { el.setSelectionRange(sel, sel); } catch { /* nie input tekstowy */ } }
  }
}

// Wartości wpisane przez użytkownika (a jeszcze nie zapisane) przeżywają odświeżenie widoku,
// np. gdy w tym czasie ktoś inny dołączy do ligi.
function keepInputs() {
  const out = [];
  for (const el of root.querySelectorAll('input:not([type=checkbox]):not([type=file]), textarea, form select')) {
    const key = el.id || el.name;
    const dirty = el.tagName === 'SELECT' ? el.closest('form[data-form]') : el.value !== el.defaultValue;
    if (key && dirty && !el.dataset.action) out.push([key, el.value, el === document.activeElement]);
  }
  return out;
}
function restoreInputs(kept) {
  for (const [key, value, focused] of kept) {
    const el = document.getElementById(key) || root.querySelector(`[name="${key}"]`);
    if (!el) continue;
    el.value = value;
    if (focused) el.focus();
  }
}

function shell(active, content) {
  const m = me();
  const ph = phase();
  const myTurn = ph === 'draft' && m && snakeOrder(state.draftOrder)[state.picks.length]?.pid === m.id;
  // w górnym pasku najważniejsze zakładki + Zasady; reszta pod „Więcej”
  // w sezonie Draft chowa się pod „Więcej”, przed sezonem – Analityka
  const MORE = ['zawodnicy', 'nagrody', 'admin', ph === 'season' ? 'draft' : 'analityka'];
  const nav = NAV.filter(([k]) => !MORE.includes(k));
  const more = NAV.filter(([k]) => MORE.includes(k) && (k !== 'admin' || isAdmin()));
  const moreActive = MORE.includes(active);
  const gameTurns = myGameTurns();
  const dot = (k) => ((k === 'draft' && (myTurn || (ph === 'draft' && !m))) || (k === 'gry' && gameTurns) ? '<span class="dot"></span>' : '');
  const fifth = ph === 'draft' ? ['draft', 'Draft', 'draft'] : ['wiecej', 'Więcej', 'menu'];
  const tabs = [NAV[0], NAV[1], NAV[2], ['puchar', 'PŚ', 'globe'], fifth];
  const who = m || { name: state.setup.adminUser, color: '#64748b' };

  return `
  <header class="top"><div class="top__inner">
    <a class="brand" href="#ranking">${LOGO}<span>Draft Skoków<small>${esc(state.setup.leagueName)} · sezon ${seasonLabel(calendar.season)}</small></span></a>
    <nav class="nav">${nav.map(([k, l, i]) => `<a href="#${k}" class="${active === k ? 'active' : ''}">${icon(i)}${l}${dot(k)}</a>`).join('')}
      <span class="navmore"><button type="button" class="navbtn ${moreActive ? 'active' : ''}" data-action="navMore" aria-expanded="${ui.navMore ? 'true' : 'false'}">${icon('menu')}Więcej ▾</button>
        ${ui.navMore ? `<div class="menu navmenu">${more.map(([k, l, i]) => `<a href="#${k}">${icon(i)}${l}</a>`).join('')}</div>` : ''}</span></nav>
    <span class="spacer-top"></span>
    <button class="userchip" data-action="menu">${avatar(who, 'sm')}<span>${esc(who.name)}</span>${isAdmin() ? '<span class="badge-admin">ADMIN</span>' : ''}</button>
  </div>
  ${ui.menu ? userMenu() : ''}
  </header>
  ${syncBar()}
  ${store?.mode === 'local' ? '<div class="banner">Tryb testowy — dane ligi zapisują się tylko w tej przeglądarce. Podłącz Firebase, żeby grać razem (README).</div>' : ''}
  <main class="wrap">${content}</main>
  <footer class="foot"><span>Wyniki: Berkutschi · kalendarz: FIS</span><span>Aktualizacja: ${new Date(calendar.updated).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></footer>
  ${skBubble()}
  <nav class="tabbar">${tabs.map(([k, l, i]) => `<a href="#${k}" class="${active === k || (k === 'wiecej' && ['zawodnicy', 'admin', 'draft', 'zasady', 'nagrody', 'analityka', 'wiecej', 'gry', 'gra', 'skok'].includes(active)) ? 'active' : ''}">${icon(i)}${l}${(k === 'draft' && myTurn) || (k === 'wiecej' && gameTurns) ? '<span class="dot"></span>' : ''}</a>`).join('')}</nav>`;
}

function userMenu() {
  const m = me();
  return `<div class="menu">
    <div class="who"><b>${esc(m?.name || state.setup.adminUser)}</b><div class="muted xs">${m ? 'konto gracza' : 'konto administratora'}</div></div>
    <hr>
    ${isAdmin() ? `<a href="#admin">${icon('settings')}Panel admina</a>` : ''}
    ${m ? `<button data-action="profile">${icon('user')}Moja drużyna i zdjęcie</button>` : ''}
    <button data-action="changePass">${icon('key')}Zmień hasło</button>
    <hr>
    <button data-action="logout">${icon('logout')}Wyloguj</button>
  </div>`;
}

// ================================================================ ekrany startowe

function authFrame(inner) {
  return `<div class="auth">${MOUNTAINS}<div class="auth-card">
    <div class="auth-logo">${LOGO_DARK}<div><div class="t">Draft Skoków</div><div class="s">${state.setup ? esc(state.setup.leagueName) + ' · ' : ''}sezon ${seasonLabel(calendar.season)}</div></div></div>
    ${inner}
  </div></div>`;
}

function screenCreate() {
  return authFrame(`
    <h2>Załóż ligę</h2>
    <p class="lead">Najpierw konto administratora — służy tylko do zarządzania ligą. Swoje konto gracza założysz potem osobno, jak wszyscy.</p>
    <form data-form="create" autocomplete="off">
      <label class="field"><span>Nazwa ligi</span><input name="league" maxlength="40" placeholder="np. Liga u Krystiana" required></label>
      <label class="field"><span>Login administratora</span><input name="user" maxlength="20" value="admin" required autocomplete="username"></label>
      <div class="grid-2" style="gap:.75rem">
        <label class="field"><span>Hasło</span><input name="pass" type="password" minlength="6" required autocomplete="new-password"></label>
        <label class="field"><span>Powtórz hasło</span><input name="pass2" type="password" minlength="6" required autocomplete="new-password"></label>
      </div>
      <label class="field"><span>Liczba graczy w lidze</span><input name="players" type="number" min="2" max="12" value="3" required>
        <small class="muted">Gdy tylu graczy założy konta, zapisy same się zamkną. Można to zmienić w Panelu admina przed draftem.</small></label>
      <label class="field"><span>Kod zaproszenia dla znajomych</span><input name="invite" maxlength="20" value="${randomId(6).toUpperCase()}" required>
        <small class="muted">Bez tego kodu nikt nie założy konta. Wyślij go znajomym razem z linkiem.</small></label>
      <div class="formerr"></div>
      <button class="primary block" type="submit">${icon('unlock')}Załóż ligę</button>
    </form>`);
}

function screenAuth() {
  const open = phase() === 'signup';
  const mode = open && ui.authMode === 'register' ? 'register' : 'login';
  const tabs = open ? `<div class="seg tabs">
    <button type="button" data-action="authMode" data-v="login" class="${mode === 'login' ? 'on' : ''}">Zaloguj się</button>
    <button type="button" data-action="authMode" data-v="register" class="${mode === 'register' ? 'on' : ''}">Załóż konto</button>
  </div>` : '';
  const body = mode === 'register'
    ? `${tabs}<p class="lead">Wymyśl login i hasło. Kod zaproszenia dostaniesz od administratora ligi.</p>
      <form data-form="register" autocomplete="off">
        <div class="grid-2" style="gap:.75rem">
          <label class="field"><span>Login</span><input name="user" maxlength="20" required autocomplete="username" placeholder="np. krystian"></label>
          <label class="field"><span>Nazwa drużyny</span><input name="team" maxlength="30" required placeholder="np. Orły z Wisły"></label>
        </div>
        <div class="grid-2" style="gap:.75rem">
          <label class="field"><span>Hasło</span><input name="pass" type="password" minlength="6" required autocomplete="new-password"></label>
          <label class="field"><span>Powtórz hasło</span><input name="pass2" type="password" minlength="6" required autocomplete="new-password"></label>
        </div>
        <label class="field"><span>Kod zaproszenia</span><input name="invite" maxlength="20" required autocomplete="off"></label>
        <div class="formerr"></div>
        <button class="primary block" type="submit">${icon('plus')}Załóż konto i dołącz</button>
      </form>`
    : `${tabs}${!open ? '<p class="lead">Draft już wystartował — nowe konta zakłada tylko administrator.</p>' : ''}
      <form data-form="login">
        <label class="field"><span>Login</span><input name="user" maxlength="20" required autocomplete="username"></label>
        <label class="field"><span>Hasło</span><input name="pass" type="password" required autocomplete="current-password"></label>
        <div class="formerr"></div>
        <button class="primary block" type="submit">Zaloguj się</button>
      </form>`;
  return authFrame(`${body}
    <div class="af"><a href="#zasady">Zasady gry</a></div>`);
}

// ================================================================ ranking// ================================================================ ranking

function nextWeekendHero() {
  const w = currentWeekend();
  if (!w) return '';
  const st = weekendStatus(w);
  const m = me();
  const ph = phase();
  let cta = '';
  if (ph === 'signup') {
    return `<div class="hero">${MOUNTAINS}<div class="eyebrow">Zapisy trwają</div><div class="big">Czekamy na graczy</div>
      <p>W lidze: ${state.participants.map((p) => esc(tname(p))).join(', ') || 'nikt jeszcze'}. ${isAdmin() ? 'Gdy wszyscy dołączą, rozpocznij draft w panelu admina.' : 'Administrator rozpocznie draft, gdy wszyscy dołączą.'}</p>
      <div class="row" style="margin-top:1rem;position:relative;z-index:1"><a class="btn" href="#draft">${icon('team')}Wejdź do poczekalni draftu</a>
        ${isAdmin() ? '<a class="btn" href="#admin">Panel admina</a>' : ''}</div></div>`;
  }
  if (ph === 'draft') {
    const cur = snakeOrder(state.draftOrder)[state.picks.length];
    return `<div class="hero">${MOUNTAINS}<div class="eyebrow">Draft na żywo</div><div class="big">${cur.pid === m?.id ? 'Twoja kolej!' : `Wybiera ${esc(pname(cur.pid))} (${esc(P(cur.pid)?.name || '')})`}</div>
      <p>Wybór ${state.picks.length + 1} z ${state.draftOrder.length * TEAM_SIZE}.</p>
      <div class="row" style="margin-top:1rem;position:relative;z-index:1"><a class="btn" href="#draft">Przejdź do draftu</a></div></div>`;
  }
  if (m) {
    const l = lineupFor(state, weekends, w.id, m.id, calc.teams[m.id] || [], byId);
    const capName = l.captain ? prettyName(athInfo(l.captain).name) : null;
    const used = state.triples?.[m.id];
    const ur = used && weekends.flatMap((x) => x.races).find((r) => r.id === used);
    const outs = l.starters.filter((id) => notStarting(w, id));
    const todo = [
      ...outs.map((id) => `<span class="todo warn">${icon('info')}${esc(prettyName(athInfo(id).name).last)} nie startuje — wstaw rezerwowego${l.captain === id ? ' i zmień kapitana' : ''}</span>`),
      capName ? `<span class="todo ok">${icon('check')}Kapitan: ${esc(capName.last)}${l.inherited ? ' (z poprzedniego weekendu)' : ''}</span>` : `<span class="todo warn">${icon('info')}Wybierz kapitana</span>`,
      ur ? `<span class="todo ok">${icon('star')}×${TRIPLE}: ${raceLabel(ur)}, ${esc(ur.place)}</span>` : `<span class="todo">${icon('star')}Mnożnik ×${TRIPLE} dostępny</span>`,
    ].join('');
    // otwarte aż do blokady (minuta przed kwalifikacjami mężczyzn) – także gdy weekend już trwa (np. kwalifikacje kobiet)
    cta = !isLocked(w)
      ? `<div class="todos">${todo}</div><p class="small" style="margin-top:.6rem">${changesLabel(w, true)}</p>
         <div class="row" style="margin-top:1rem;position:relative;z-index:1"><a class="btn" href="#druzyny" data-week="${w.id}">${icon('team')}${capName ? 'Zmień skład' : 'Ustaw kapitana'}</a></div>`
      : `<div class="todos">${todo}</div><p class="small" style="margin-top:.6rem">${icon('lock')} Składy zablokowane do końca weekendu.</p>`;
  }
  const d = daysTo(w.start);
  if (st === 'past') {
    const champ = [...state.participants].sort((a, b) => calc.totals[b.id] - calc.totals[a.id])[0];
    return `<div class="hero">${MOUNTAINS}<div class="eyebrow">Sezon ${seasonLabel(calendar.season)} zakończony</div>
      <div class="big">🏆 Mistrz ligi: ${esc(champ ? tname(champ) : '—')}</div><p>${champ ? `${calc.totals[champ.id]} pkt po ${weekends.length} weekendach.` : ''}</p></div>`;
  }
  return `<div class="hero ${w.champ ? 'champ' : ''}">${MOUNTAINS}
    <div class="eyebrow">${w.champ ? `${CHAMP} · ` : ''}${st === 'live' ? 'Trwa weekend' : `Następny weekend · ${inDays(d)}`}</div>
    <div class="big">${esc(w.name)}</div>
    <p style="margin-bottom:.4rem">${range(w.start, w.end)} · ${w.races.filter((r) => r.category === 'WC').length} ${pl(w.races.filter((r) => r.category === 'WC').length, 'konkurs', 'konkursy', 'konkursów')}</p>
    ${st !== 'past' ? cta : ''}</div>`;
}

function ranking() {
  const ps = [...state.participants].sort((a, b) => calc.totals[b.id] - calc.totals[a.id]);
  const played = weekends.filter((w) => w.races.some((r) => results[r.id]));
  const top = ps.length ? calc.totals[ps[0].id] : 0;
  const best = Object.entries(calc.athleteTotals).sort((a, b) => b[1] - a[1]).slice(0, 10);

  let html = `<div class="page-head"><div><h1>Ranking ligi</h1><div class="sub">${played.length} z ${weekends.length} weekendów rozegranych</div></div></div>
    ${nextWeekendHero()}`;

  if (!ps.length) return html;
  if (!played.length) {
    return html + `<div class="section"><div class="row"><h2>Gracze</h2></div><div class="podium">${ps.map((p) => `<div class="pcard ${p.id === me()?.id ? 'mine' : ''}">${avatar(p, 'lg')}
      <div class="who"><div class="nm">${esc(tname(p))}${p.id === me()?.id ? ' <span class="tag acc">Ty</span>' : ''}</div><div class="login">${esc(p.name)}</div>
      <div class="gap">${(calc.teams[p.id] || []).length}/${TEAM_SIZE} zawodników${(calc.teams[p.id] || []).length ? ` · śr. wiek ${fmt1(avgAge(calc.teams[p.id]))}` : ''}</div></div>
      <div class="bar" style="background:${p.color};width:100%"></div></div>`).join('')}</div></div>
      ${strengthCard()}
      <div class="section card empty">${icon('snow')}<b>Sezon jeszcze nie wystartował</b>
      Punkty pojawią się po pierwszym konkursie${weekends[0] ? ` — ${esc(weekends[0].name)}, ${fmtLong(weekends[0].races[0]?.date || weekends[0].start)}` : ''}.</div>`;
  }
  html += `<div class="section"><div class="podium">${ps.map((p, i) => {
    const pos = i > 0 && calc.totals[ps[i - 1].id] === calc.totals[p.id] ? '=' : i + 1;
    return `<div class="pcard p${i + 1} ${p.id === me()?.id ? 'mine' : ''}">
      <div class="pos">${pos}</div>${avatar(p, 'lg')}
      <div class="who"><div class="nm">${esc(tname(p))}${p.id === me()?.id ? ' <span class="tag acc">Ty</span>' : ''}</div><div class="login">${esc(p.name)}</div>
        <div class="pts">${calc.totals[p.id]}<small>pkt</small></div>
        <div class="gap">${i === 0 ? (top ? 'lider' : '&nbsp;') : `−${top - calc.totals[p.id]} do lidera`}</div>
        <div class="avgline">śr. <b>${fmt1(calc.playedW.all ? calc.totals[p.id] / calc.playedW.all : null)}</b> pkt/weekend · śr. wiek <b>${fmt1(avgAge(calc.teams[p.id] || []))}</b></div>
        <button class="sm ghost squadbtn ${ui.rankOpen === p.id ? 'on' : ''}" data-action="toggleRankSquad" data-p="${p.id}"><span class="chev">${icon('chevron')}</span>${ui.rankOpen === p.id ? 'Zwiń skład' : 'Pokaż skład'}</button></div>
      <div class="bar" style="background:${p.color};width:${top ? (calc.totals[p.id] / top) * 100 : 0}%"></div>
    </div>`;
  }).join('')}</div>
  ${ui.rankOpen && P(ui.rankOpen) ? rankSquad(ui.rankOpen) : ''}</div>`;


  // wykres narastająco
  html += strengthCard();
  html += `<div class="section card"><div class="row" style="margin-bottom:.6rem"><h2>Przebieg sezonu</h2><span class="spacer"></span>
    <div class="legend">${ps.map((p) => `<span><i style="background:${p.color}"></i>${esc(tname(p))}</span>`).join('')}</div></div>
    ${chart(ps, played)}</div>`;

  // tabela weekendów
  html += `<div class="section"><div class="row"><h2>Punkty w weekendach</h2></div>
    <div class="card pad0"><div class="tablewrap"><table>
    <thead><tr><th>Weekend</th>${ps.map((p) => `<th class="num">${avatar(p, 'sm')}</th>`).join('')}</tr></thead>
    <tbody>${played.slice().reverse().map((w) => {
      const vals = ps.map((p) => calc.byWeekend[w.id][p.id]);
      const max = Math.max(...vals);
      return `<tr><td><a href="#kalendarz" data-week="${w.id}"><b>${w.no}.</b> ${esc(w.name)}</a>${w.champ ? ' <span class="tag champ sm">MŚ</span>' : ''} <span class="muted xs">${range(w.start, w.end)}</span></td>
        ${vals.map((v) => `<td class="num ${v === max && v > 0 ? 'best' : ''}">${v}</td>`).join('')}</tr>`;
    }).join('')}
    <tr><td><b>Razem</b></td>${ps.map((p) => `<td class="pts">${calc.totals[p.id]}</td>`).join('')}</tr>
    </tbody></table></div></div></div>`;

  // statystyki
  const capPts = {}; const bonusCnt = {};
  for (const p of ps) { capPts[p.id] = 0; bonusCnt[p.id] = 0; }
  for (const byP of Object.values(calc.byRace)) {
    for (const [pid, e] of Object.entries(byP)) {
      for (const a of e.athletes) {
        if (a.captain) capPts[pid] += a.pts / 2;
        bonusCnt[pid] += (a.base.quali ? 1 : 0) + (a.base.longest ? 1 : 0) + (a.base.record ? 1 : 0);
      }
    }
  }
  const wins = {}; for (const p of ps) wins[p.id] = 0;
  for (const w of played) {
    const max = Math.max(...ps.map((p) => calc.byWeekend[w.id][p.id]));
    if (max > 0) ps.filter((p) => calc.byWeekend[w.id][p.id] === max).forEach((p) => { wins[p.id]++; });
  }
  html += `<div class="section grid-2">
    <div class="card pad0"><div class="card-head"><h3>Najlepsi zawodnicy w lidze</h3></div><div class="tablewrap"><table><tbody>
      ${best.map(([id, v], i) => `<tr><td class="rank muted">${i + 1}</td><td>${ath(id, { photo: true, gender: false })}</td><td>${owner(ownerOf(id))}</td><td class="pts">${v}</td></tr>`).join('') || '<tr><td class="muted">—</td></tr>'}
    </tbody></table></div></div>
    <div class="card pad0"><div class="card-head"><h3>Statystyki</h3></div><div class="tablewrap"><table>
      <thead><tr><th></th><th class="num">Wygrane weekendy</th><th class="num">Pkt od kapitanów</th><th class="num">Kary</th><th class="num">Bonusy</th><th class="num">×${TRIPLE}</th></tr></thead><tbody>
      ${ps.map((p) => {
        const t = state.triples?.[p.id];
        const tv = t && calc.byRace[t]?.[p.id];
        return `<tr><td>${owner(p.id)}</td><td class="num">${wins[p.id]}</td><td class="num">+${capPts[p.id]}</td>
          <td class="num" style="color:${calc.penalties[p.id] ? 'var(--bad)' : 'inherit'}">${calc.penalties[p.id]}</td><td class="num">${bonusCnt[p.id]}</td>
          <td class="num">${tv ? `${tv.total > 0 ? '+' : ''}${tv.total}` : '<span class="muted">dostępny</span>'}</td></tr>`;
      }).join('')}
    </tbody></table></div></div>
  </div>`;
  return html;
}

// ---------------------------------------------------------------- średnie
const fmt1 = (n) => (n == null || Number.isNaN(n) ? '–' : n.toLocaleString('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
// wiek w roku startu sezonu (rocznik z FIS)
const ageOf = (id) => (byId[id]?.born ? calendar.season - 1 - byId[id].born : null);
function avgAge(ids) {
  const a = ids.map(ageOf).filter((x) => x != null);
  return a.length ? a.reduce((t, x) => t + x, 0) / a.length : null;
}
// zeszły sezon: punkty PŚ zawodnika podzielone przez liczbę weekendów PŚ jego płci
const prevWeekends = (g) => standings?.previous?.weekends?.[g] || null;
const avgPrev = (id) => { const w = prevWeekends(byId[id]?.gender); return w ? (byId[id]?.wc || 0) / w : null; };
// bieżący sezon: punkty ligi (bez kapitana) na rozegrany weekend jego płci
const avgNow = (id) => { const w = calc.playedW[byId[id]?.gender]; return w ? (calc.raw[id] || 0) / w : null; };

function addSeasonStats(c) {
  const raw = {};
  const played = { M: 0, W: 0, all: 0 };
  for (const w of weekends) {
    const had = { M: false, W: false };
    for (const r of w.races) {
      if (!results[r.id] || !countsForLeague(r, state.settings)) continue;
      had[r.gender] = true;
      for (const [id, pt] of racePoints(r, results[r.id], state.settings, recordIds(state, r.id, results[r.id]))) raw[id] = (raw[id] || 0) + pt.total;
    }
    if (had.M) played.M++;
    if (had.W) played.W++;
    if (had.M || had.W) played.all++;
  }
  c.raw = raw;
  c.playedW = played;
}

// „Siła na papierze”: ile punktów PŚ 2025/26 zdobyli zawodnicy wybrani do każdej drużyny.
function strengthCard() {
  if (!state.picks.length) return '';
  const label = seasonLabel(athSeason - 1);
  const w = currentWeekend();
  const rows = state.participants.map((p) => {
    const ids = calc.teams[p.id] || [];
    const pts = (id) => byId[id]?.wc || 0;
    const starters = w ? lineupFor(state, weekends, w.id, p.id, ids, byId).starters : ids;
    const best = [...ids].sort((a, b) => pts(b) - pts(a))[0];
    const perW = ids.reduce((t, id) => t + (avgPrev(id) || 0), 0);
    return { p, all: ids.reduce((t, id) => t + pts(id), 0), start: starters.reduce((t, id) => t + pts(id), 0), best, n: ids.length, age: avgAge(ids), perW };
  }).sort((a, b) => b.all - a.all);
  const max = Math.max(1, ...rows.map((r) => r.all));
  const shown = strengthShown();
  return `<div class="section card pad0 strength ${shown ? 'open' : ''}">
    <button class="card-head strength-head" data-action="strengthCard" aria-expanded="${shown}"><span class="chev">${icon('chevron')}</span><h3>Siła drużyn wg sezonu ${label}</h3><span class="spacer"></span>
      <span class="muted xs">${shown ? `punkty PŚ ${label} wybranych zawodników — „na papierze”${prevWeekends('M') ? ` · ${prevWeekends('M')} weekendów PŚ` : ''}` : 'pokaż'}</span></button>
    ${shown ? `<div class="tablewrap"><table>
      <thead><tr><th class="num">#</th><th>Drużyna</th><th class="strength-col">Cały skład</th><th class="num" title="Suma średnich zawodników: punkty PŚ ${label} na weekend PŚ">Śr. pkt/weekend</th><th class="num hide-md">Podstawowa 7</th><th class="num hide-md">Śr. wiek</th><th class="hide-sm">Najmocniejszy</th></tr></thead>
      <tbody>${rows.map((r, i) => {
        const open = ui.strengthOpen?.has(r.p.id);
        return `<tr class="srow ${r.p.id === me()?.id ? 'mine' : ''} ${open ? 'open' : ''}" data-action="toggleStrength" data-p="${r.p.id}" title="${open ? 'Zwiń skład' : 'Pokaż cały skład'}">
        <td class="rank">${i < 3 ? `<span class="medal m${i + 1}">${i + 1}</span>` : i + 1}</td>
        <td><div class="row nowrap" style="gap:.5rem"><span class="chev">${icon('chevron')}</span><div>${owner(r.p.id)}<div class="muted xs">${esc(r.p.name)}${r.n < TEAM_SIZE ? ` · ${r.n}/${TEAM_SIZE} zawodników` : ''}</div></div></div></td>
        <td class="strength-col"><div class="sbar"><i style="width:${(r.all / max) * 100}%;background:${r.p.color}"></i><b>${r.all}</b></div></td>
        <td class="num"><b>${fmt1(prevWeekends('M') ? r.perW : null)}</b></td>
        <td class="num hide-md">${r.start}</td>
        <td class="num hide-md">${fmt1(r.age)}</td>
        <td class="hide-sm">${r.best ? `<div class="bestath">${ath(r.best, { photo: true, gender: false })}<span class="ptspill">${byId[r.best]?.wc || 0} pkt</span></div>` : ''}</td>
      </tr>${open ? `<tr class="sdetail"><td colspan="7">${squadList(r.p.id, w)}</td></tr>` : ''}`;
      }).join('')}</tbody></table></div>` : ''}</div>`;
}
// zwinięta domyślnie; rozwinięcie zapamiętane na tym urządzeniu
const strengthShown = () => ui.strengthShown ?? LS.get('skoki-strength-open', false);

// Rozwinięty skład pod kartami rankingu: ile każdy zawodnik dał drużynie w tym sezonie.
function rankSquad(pid) {
  const p = P(pid);
  const ids = calc.teams[pid] || [];
  const w = currentWeekend();
  const l = w ? lineupFor(state, weekends, w.id, pid, ids, byId) : { starters: ids, captain: null };
  const forTeam = {}; const asCap = {};
  for (const byP of Object.values(calc.byRace)) {
    for (const a of byP[pid]?.athletes || []) {
      forTeam[a.id] = (forTeam[a.id] || 0) + a.pts;
      if (a.captain) asCap[a.id] = (asCap[a.id] || 0) + a.pts / 2;
    }
  }
  const sorted = [...ids].sort((a, b) => (forTeam[b] || 0) - (forTeam[a] || 0) || (calc.raw[b] || 0) - (calc.raw[a] || 0));
  const pen = calc.penalties[pid] || 0;
  return `<div class="card ranksquad" style="border-top:3px solid ${p.color}">
    <div class="row"><div>${owner(pid)}<div class="muted xs">Skład w sezonie ${seasonLabel(calendar.season)} · punkty, które zawodnik dał drużynie (z kapitanem i ×${TRIPLE})${pen ? ` · kary za kapitana: <b style="color:var(--bad)">${pen}</b>` : ''}</div></div>
      <span class="spacer"></span><button class="icon ghost" data-action="toggleRankSquad" data-p="${pid}" title="Zwiń skład" aria-label="Zwiń skład">✕</button></div>
    <div class="squad">${sorted.map((id) => {
      const a = byId[id] || {};
      const starter = l.starters.includes(id);
      const raw = calc.raw[id] || 0;
      const bench = Math.max(0, raw - ((forTeam[id] || 0) - (asCap[id] || 0)));
      return `<div class="sq ${starter ? '' : 'res'}">${ath(id, { photo: true, gender: true })}
        <span class="sq-tags">${l.captain === id ? '<span class="cap" title="Kapitan w tym weekendzie">C</span>' : ''}${starter ? '' : '<span class="tag">rezerwa</span>'}</span>
        <span class="ptspill">${forTeam[id] || 0} pkt</span><span class="muted xs sq-rank">${asCap[id] ? `w tym +${asCap[id]} jako kapitan` : 'dla drużyny'}</span>
        <span class="sq-avg">${ageOf(id) != null ? `${ageOf(id)} lat · ` : ''}śr. <b>${fmt1(avgNow(id))}</b> pkt/weekend${bench ? ` · ${bench} pkt na ławce` : ''} · ${seasonLabel(athSeason - 1)}: ${a.wc || 0} pkt</span></div>`;
    }).join('') || '<div class="muted small">Brak zawodników</div>'}</div></div>`;
}

// Rozwinięty skład w tabeli siły: wszyscy zawodnicy z punktami PŚ zeszłego sezonu.
function squadList(pid, w) {
  const ids = calc.teams[pid] || [];
  const l = w ? lineupFor(state, weekends, w.id, pid, ids, byId) : { starters: ids, captain: null };
  const label = seasonLabel(athSeason - 1);
  const sorted = [...ids].sort((a, b) => (byId[b]?.wc || 0) - (byId[a]?.wc || 0));
  return `<div class="squad">${sorted.map((id) => {
    const a = byId[id] || {};
    const starter = l.starters.includes(id);
    return `<div class="sq ${starter ? '' : 'res'}">${ath(id, { photo: true, gender: true })}
      <span class="sq-tags">${l.captain === id ? '<span class="cap" title="Kapitan">C</span>' : ''}${starter ? '' : '<span class="tag">rezerwa</span>'}</span>
      <span class="ptspill">${a.wc || 0} pkt</span>${a.wcRank ? `<span class="muted xs sq-rank">${a.wcRank}. w PŚ ${label}</span>` : '<span class="muted xs sq-rank">bez pkt w PŚ</span>'}
      <span class="sq-avg">${ageOf(id) != null ? `${ageOf(id)} lat · ` : ''}śr. ${label}: <b>${fmt1(avgPrev(id))}</b>/weekend${calc.playedW[a.gender] ? ` · ${seasonLabel(calendar.season)}: <b>${fmt1(avgNow(id))}</b>/weekend` : ''}</span></div>`;
  }).join('') || '<div class="muted small">Brak zawodników</div>'}</div>`;
}

function chart(ps, played, val = (w, p) => calc.byWeekend[w.id][p.id]) {
  const W = 800; const H = 260; const L = 44; const R = 70; const T = 14; const B = 30;
  const series = ps.map((p) => {
    let s = 0;
    return [0, ...played.map((w) => (s += val(w, p)))];
  });
  const ymin = Math.min(0, ...series.flat());
  const max = Math.max(10, ...series.flat()) - ymin;
  const nice = Math.pow(10, Math.floor(Math.log10(max)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * nice).find((s) => max / s <= 5) || nice * 10;
  const lo = Math.floor(ymin / step) * step;
  const ymax = Math.ceil((max + ymin) / step) * step;
  const n = played.length;
  const x = (i) => L + (n ? (i / n) * (W - L - R) : 0);
  const y = (v) => T + (1 - (v - lo) / (ymax - lo || 1)) * (H - T - B);
  const ticks = []; for (let v = lo; v <= ymax; v += step) ticks.push(v);
  const labels = played.map((w, i) => ({ i: i + 1, w })).filter((_, i) => n <= 12 || i % Math.ceil(n / 12) === 0 || i === n - 1);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Punkty narastająco">
    <g class="grid">${ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')}</g>
    ${labels.map(({ i, w }) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle"><title>${esc(w.name)}</title>${w.no}</text>`).join('')}
    <text x="${L}" y="${H - 8}" text-anchor="start" style="font-size:10px">weekend →</text>
    ${series.map((s, k) => `<polyline fill="none" stroke="${ps[k].color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="${s.map((v, i) => `${x(i)},${y(v)}`).join(' ')}"/>
      <circle cx="${x(n)}" cy="${y(s[n])}" r="4.5" fill="${ps[k].color}"/>
      <text x="${x(n) + 9}" y="${y(s[n]) + 4}" style="fill:${ps[k].color};font-weight:800">${s[n]}</text>`).join('')}
  </svg>`;
}

// ================================================================ draft

function draft() {
  const ph = phase();
  const m = me();
  const paused = draftPaused();
  if (ph === 'draft' && ui.wasPaused !== undefined && ui.wasPaused !== paused) {
    toast(paused ? `Draft wstrzymany — czekamy na: ${absentPlayers().map((x) => tname(x)).join(', ')}` : 'Wszyscy wrócili — draft wznowiony', paused ? 'warn' : 'ok');
  }
  ui.wasPaused = paused;
  if (ph === 'signup') {
    return `<div class="page-head"><div><h1>Poczekalnia draftu</h1><div class="sub">Snake draft · ${TEAM_SIZE} zawodników na gracza (${TEAM.men} M + ${TEAM.women} K + ${TEAM.reserves} rezerwowych)</div></div></div>
      ${lobbyCard(isAdmin())}
      ${athleteTable(false)}`;
  }
  const seq = snakeOrder(state.draftOrder);
  const n = state.picks.length;
  const cur = seq[n];
  const done = ph === 'season';
  const Pn = state.draftOrder.length;

  let hero = '';
  if (done) {
    hero = `<div class="hero">${MOUNTAINS}<div class="eyebrow">Draft zakończony</div><div class="big">Drużyny gotowe!</div>
      <p>Teraz przed każdym weekendem wybierajcie kapitana.</p><div class="row" style="margin-top:1rem;position:relative;z-index:1"><a class="btn" href="#druzyny">Zobacz drużyny</a></div></div>`;
  } else {
    const p = P(cur.pid);
    const t = calc.teams[cur.pid] || [];
    const men = t.filter((id) => byId[id]?.gender === 'M').length;
    const wom = t.filter((id) => byId[id]?.gender === 'W').length;
    const mine = cur.pid === m?.id;
    // gdy zostały już tylko miejsca dla jednej płci – ostrzeżenie i automatyczny filtr
    const must = !canPick(t, 'M', byId) ? 'W' : !canPick(t, 'W', byId) ? 'M' : null;
    const left = TEAM_SIZE - t.length;
    const mustTxt = must === 'W' ? 'kobietę' : 'mężczyznę';
    if (must && (mine || isAdmin()) && ui.autoGender !== n) {
      ui.autoGender = n;
      ui.gender = must;
      ui.limit = 150;
      toast(mine ? `Teraz musisz wybrać ${mustTxt} — pokazuję tylko ${must === 'W' ? 'kobiety' : 'mężczyzn'}` : `${tname(p)} musi teraz wybrać ${mustTxt}`, 'warn');
    }
    const alert = must
      ? `<div class="mustline">${icon('info')}<span>${mine ? `<b>Teraz musisz wybrać ${mustTxt}</b> — inaczej nie skompletujesz składu (${TEAM.men} M + ${TEAM.women} K).` : `<b>${esc(tname(p))} musi teraz wybrać ${mustTxt}.</b>`}</span></div>`
      : wom < TEAM.women && left <= 3
        ? `<div class="mustline soft">${icon('info')}<span>${mine ? 'Pamiętaj' : esc(tname(p))}: w drużynie nie ma jeszcze kobiety — zostały ${left} ${pl(left, 'wybór', 'wybory', 'wyborów')}.</span></div>`
        : '';
    hero = `<div class="hero"><div class="clock">${avatar(p, 'xl')}
      <div class="who"><div class="eyebrow">Wybór ${n + 1} z ${seq.length} · runda ${cur.round}</div>
        <div class="big">${paused ? 'Draft wstrzymany' : mine ? 'Twoja kolej!' : `Wybiera ${esc(tname(p))}`}</div>
        <div class="picker">${paused ? `Teraz kolej: <b>${mine ? 'Twoja' : esc(tname(p))}</b> · ` : mine ? `${esc(tname(p))} · ` : ''}gracz: <b>${esc(p.name)}</b>${online(p.id) ? ' <span class="st on">online</span>' : ' <span class="st off">offline</span>'}</div>
        ${!mine && m ? nextPickInfo(seq, n, m.id) : ''}
        <div class="needs"><span class="need ${men >= TEAM.men ? 'done' : ''}">Mężczyźni ${Math.min(men, TEAM.men)}/${TEAM.men}</span>
          <span class="need ${wom >= TEAM.women ? 'done' : ''}">Kobieta ${Math.min(wom, TEAM.women)}/${TEAM.women}</span>
          <span class="need">Rezerwa ${Math.max(0, t.length - Math.min(men, TEAM.men) - Math.min(wom, TEAM.women))}/${TEAM.reserves}</span></div></div>
      ${n > 0 && (isAdmin() || seq[n - 1].pid === m?.id) ? `<button class="btn sm" data-action="undo" style="position:relative;z-index:1">${icon('undo')}Cofnij ostatni</button>` : ''}
    </div>${paused ? pauseBox() : alert}</div>`;
  }

  const cells = [];
  for (let r = 0; r < TEAM_SIZE; r++) {
    for (let c = 0; c < Pn; c++) {
      const i = r * Pn + c;
      const s = seq[i];
      const col = state.draftOrder.indexOf(s.pid);
      const aid = state.picks[i];
      const cls = [i === n ? 'now' : '', !aid && i !== n ? 'empty-c' : '', s.pid === m?.id ? 'mine' : '', aid && i === n - 1 ? 'last' : ''].join(' ');
      cells.push(`<div class="cell ${cls}" style="grid-column:${col + 1};grid-row:${r + 2}">
        <span class="r">Runda ${r + 1} · wybór ${i + 1}${aid && i === n - 1 ? ' · <b>ostatni</b>' : ''}</span>
        ${aid ? ath(aid, { photo: true, gender: false }) : i === n ? '<span class="picking">wybiera teraz…</span>' : ''}</div>`);
    }
  }
  // zakładka: gdy przychodzi moja kolej – lista zawodników, inaczej to, co wybrał gracz
  const myTurn = !done && cur && (cur.pid === m?.id || isAdmin());
  // po każdym wyborze: moja kolej → lista zawodników, inaczej tablica (ręczny wybór zakładki trwa do następnego ruchu)
  if (ui.draftTurn !== n) { ui.draftTurn = n; ui.draftTab = myTurn ? 'list' : 'board'; }
  const tab = done && ui.draftTab === 'list' ? 'board' : ui.draftTab || (myTurn ? 'list' : 'board');
  const tabs = [!done && ['list', 'Zawodnicy'], ['board', 'Tablica draftu'], ['draw', 'Losowanie']].filter(Boolean);
  const board = `<div class="boardwrap"><div class="board" style="grid-template-columns:repeat(${Pn}, minmax(160px, 1fr))">
      ${state.draftOrder.map((pid, c) => `<div class="head ${pid === m?.id ? 'mine' : ''}" style="grid-column:${c + 1};grid-row:1">${avatar(P(pid), 'sm')}
        <span><b>${esc(pname(pid))}</b><small>${online(pid) ? '<i class="dot-on"></i>' : '<i class="dot-off"></i>'}${esc(P(pid)?.name || '')}${pid === m?.id ? ' · Ty' : ''}</small></span></div>`).join('')}
      ${cells.join('')}
    </div></div>`;
  return `<div class="page-head"><div><h1>Draft</h1><div class="sub">Kolejność: ${state.draftOrder.map((pid) => esc(pname(pid))).join(' → ')} → i z powrotem</div></div></div>
    ${hero}
    ${recentPicks(seq, n)}
    <div class="seg draft-tabs">${tabs.map(([k, l]) => `<button data-action="draftTab" data-v="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${tab === 'list' ? athleteTable(true) : tab === 'draw' ? drawCard() : `<div class="section">${board}</div>`}`;
}

// „N. Prevc” – krótko, ale bez pomyłek przy zawodnikach o tym samym nazwisku
function shortAth(id) {
  const a = athInfo(id);
  const n = prettyName(a.name);
  return `<span class="ath">${flag(a.nation)}<span class="nm">${esc(n.first.charAt(0))}. <b>${esc(n.last)}</b></span></span>`;
}

function nextPickInfo(seq, n, pid) {
  const next = seq.findIndex((x, i) => i > n && x.pid === pid);
  if (next < 0) return '';
  const k = next - n;
  return `<div class="nextpick">Twój następny wybór: <b>nr ${next + 1}</b> — ${k === 1 ? 'zaraz po tym' : `za ${k} ${pl(k, 'ruch', 'ruchy', 'ruchów')}`}</div>`;
}

// Ostatnie wybory – szybki podgląd, co się dzieje, bez przewijania tablicy.
function recentPicks(seq, n) {
  if (!n) return '';
  const last = state.picks.slice(-6).map((aid, k) => ({ aid, i: n - Math.min(6, n) + k })).reverse();
  return `<div class="recent"><span class="muted xs" style="font-weight:800;text-transform:uppercase;letter-spacing:.06em">Ostatnie wybory</span>
    ${last.map(({ aid, i }) => `<span class="rp ${i === n - 1 ? 'new' : ''}">${avatar(P(seq[i].pid), 'sm')}${shortAth(aid)}<small>#${i + 1}</small></span>`).join('')}</div>`;
}

// Pauza draftu – kogo brakuje i od kiedy. Wznawia się sama, gdy wszyscy wrócą.
function pauseBox() {
  const away = absentPlayers();
  return `<div class="pausebox">
    <div class="row nowrap">${icon('clock')}<b>Draft wstrzymany — czekamy na powrót ${away.length > 1 ? 'graczy' : 'gracza'}</b></div>
    <div class="pause-list">${away.map((x) => `<span class="pp-away">${avatar(x, 'sm')}<span><b>${esc(tname(x))}</b> (${esc(x.name)})${presence[x.id]?.t ? ` · offline od ${awayFor(x.id)}` : ' · jeszcze nie był w aplikacji'}</span></span>`).join('')}</div>
    <div class="xs" style="opacity:.85">Wybory są zablokowane. Draft ruszy sam, gdy ${away.length > 1 ? 'wszyscy wrócą' : 'ten gracz wróci'} — wystarczy, że otworzy stronę.${isAdmin() ? ' Admin może w razie potrzeby wybrać za nieobecnego.' : ''}</div>
  </div>`;
}

// Poczekalnia: kto ma konto, kto ma otwartą zakładkę Draft. Start dopiero, gdy są wszyscy.
function lobbyCard(withStart) {
  const ps = state.participants;
  const max = maxPlayers();
  const block = draftBlocker();
  const here = ps.filter((p) => inLobby(p.id)).length;
  const empty = Math.max(0, max - ps.length);
  const status = (p) => (inLobby(p.id) ? '<span class="st on">w poczekalni</span>'
    : online(p.id) ? '<span class="st mid">w aplikacji – nie w poczekalni</span>' : '<span class="st off">nie ma</span>');
  return `<div class="card lobby">
    <div class="row"><h3>${here} z ${max} ${pl(max, 'gracza', 'graczy', 'graczy')} w poczekalni</h3><span class="spacer"></span>
      ${block ? '<span class="tag warn live">czekamy</span>' : '<span class="tag good">wszyscy są</span>'}</div>
    <div class="lobby-list">
      ${ps.map((p) => `<div class="lp ${inLobby(p.id) ? 'in' : ''}">${avatar(p)}<div><b>${esc(tname(p))}</b><small>${esc(p.name)}${p.id === me()?.id ? ' · Ty' : ''}</small>${status(p)}</div></div>`).join('')}
      ${Array.from({ length: empty }, () => '<div class="lp ghost"><span class="av">?</span><div><b>Wolne miejsce</b><small>czeka na założenie konta</small></div></div>').join('')}
    </div>
    <p class="muted small" style="margin-top:.8rem">${block
      ? `${esc(block)} Draft ruszy, gdy wszyscy gracze będą mieli otwartą tę zakładkę — każdy wybiera na żywo.`
      : withStart ? 'Wszyscy są w poczekalni. Po kliknięciu aplikacja wylosuje kolejność i draft wystartuje.' : 'Wszyscy są! Czekamy, aż administrator wystartuje draft.'}</p>
    ${withStart ? `<button class="primary" data-action="startDraft" ${block ? 'disabled' : ''}>${icon('play')}Losuj kolejność i zacznij draft</button>
      ${!isAdmin() ? '' : '<p class="muted xs" style="margin-top:.5rem">Konto admina nie musi być w poczekalni — liczą się tylko gracze.</p>'}` : ''}
  </div>`;
}

// Wynik losowania kolejności – widoczny dla wszystkich, razem z historią ewentualnych ponownych losowań.
function drawCard() {
  const draws = state.draws || [];
  const last = draws[draws.length - 1];
  if (!last) return '';
  const when = (d) => new Date(d.at).toLocaleString('pl-PL', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `<div class="section card draw">
    <div class="row"><span class="dice">${icon('shuffle')}</span><div><h3>Kolejność wylosowana przez aplikację</h3>
      <div class="muted small">${when(last)}${draws.length > 1 ? ` · losowanie nr ${draws.length}` : ''}</div></div></div>
    <ol class="draworder">${last.order.map((pid) => `<li>${avatar(P(pid), 'sm')}<span>${esc(pname(pid))}</span></li>`).join('')}</ol>
    ${draws.length > 1 ? `<details class="small"><summary>Wcześniejsze losowania (${draws.length - 1}) — draft był resetowany</summary>
      <ul class="drawhist">${draws.slice(0, -1).map((d, i) => `<li><b>nr ${i + 1}</b> · ${when(d)} · ${d.order.map((pid) => esc(pname(pid))).join(' → ')}</li>`).join('')}</ul></details>` : ''}
  </div>`;
}

function athleteTable(picking) {
  const seq = snakeOrder(state.draftOrder);
  const cur = seq[state.picks.length];
  const taken = new Map(state.picks.map((aid, i) => [aid, seq[i]?.pid]));
  const paused = picking && draftPaused();
  const myTurn = picking && cur && ((cur.pid === me()?.id && !paused) || isAdmin());
  const team = cur ? calc.teams[cur.pid] || [] : [];
  const q = fold(ui.q.trim());
  const all = athletes.filter((a) => (ui.gender === 'ALL' || a.gender === ui.gender) &&
    (!ui.hideTaken || !taken.has(a.id)) && athMatch(a, q));
  const list = all.slice(0, ui.limit);
  return `<div class="section"><div class="row"><h2>Zawodnicy</h2><span class="muted small">${all.length} ${pl(all.length, 'aktywny', 'aktywnych', 'aktywnych')} w FIS</span><span class="spacer"></span>
      ${paused ? `<span class="tag warn">${icon('clock')}draft wstrzymany — czekamy na ${absentPlayers().map((x) => esc(tname(x))).join(', ')}</span>` : ''}
      ${picking && cur && !myTurn && !paused ? `<span class="tag">przeglądasz — „Wybierz” pojawi się, gdy przyjdzie Twoja kolej</span>` : ''}
      ${picking && myTurn && cur.pid === me()?.id ? '<span class="tag good">Twoja kolej — wybierz zawodnika</span>' : ''}
      ${picking && myTurn && cur.pid !== me()?.id ? `<span class="tag warn">admin: wybierasz za ${esc(pname(cur.pid))} (${esc(P(cur.pid)?.name || '')})</span>` : ''}</div>
    <div class="row" style="margin-bottom:.8rem">
      ${genderSeg()}
      <label class="search">${icon('search')}<input id="q" placeholder="Szukaj zawodnika lub kraju (np. Polska)" value="${esc(ui.q)}"></label>
      ${picking ? `<label class="check small"><input type="checkbox" data-action="hideTaken" ${ui.hideTaken ? 'checked' : ''}>ukryj wybranych</label>` : ''}
    </div>
    <div class="card pad0"><div class="tablewrap"><table>
      <thead><tr><th class="num">#</th><th>Zawodnik</th><th class="num hide-sm">Rocznik</th><th class="num hide-sm" title="Punkty Pucharu Świata w sezonie ${seasonLabel(athSeason - 1)}">Pkt PŚ ${seasonLabel(athSeason - 1)}</th><th class="num hide-sm" title="Miejsce w klasyfikacji PŚ (osobno mężczyźni i kobiety)">Miejsce w PŚ</th><th class="num hide-sm" title="Puchar Kontynentalny">Pkt PK</th><th class="num hide-sm" title="Letnie Grand Prix">Pkt LGP ${athSeason - 1}</th><th></th></tr></thead>
      <tbody>${list.map((a, i) => {
        const t = taken.get(a.id);
        const ok = !t && myTurn && canPick(team, a.gender, byId);
        return `<tr class="${t ? 'dim' : ''}">
          <td class="num muted">${i + 1}</td>
          <td>${ath(a.id, { photo: true })}${athSub(a)}</td>
          <td class="num hide-sm muted">${a.born || ''}</td>
          <td class="pts hide-sm">${a.wc || '<span class="muted">–</span>'}</td>
          <td class="num hide-sm">${a.wcRank ? `${a.wcRank}.${ui.gender === 'ALL' ? ` <span class="muted xs">${a.gender === 'W' ? 'K' : 'M'}</span>` : ''}` : '<span class="muted">–</span>'}</td>
          <td class="num hide-sm">${a.coc || '<span class="muted">–</span>'}</td>
          <td class="num hide-sm">${a.gp || '<span class="muted">–</span>'}</td>
          <td class="num">${t ? owner(t) : picking && myTurn ? `<button class="sm ${ok ? 'primary' : ''}" data-action="pick" data-id="${a.id}" ${ok ? '' : 'disabled title="Ta płeć nie zmieści się już w składzie"'}>Wybierz</button>` : ''}</td>
        </tr>`;
      }).join('') || '<tr><td colspan="8" class="empty">Brak zawodników dla tego filtra</td></tr>'}</tbody></table></div></div>
    ${all.length > list.length ? `<div class="row" style="justify-content:center;margin-top:.8rem"><button data-action="more">Pokaż kolejnych ${Math.min(150, all.length - list.length)} (zostało ${all.length - list.length})</button></div>` : ''}</div>`;
}

// Na telefonie kolumny z punktami się nie mieszczą – pokazujemy je pod nazwiskiem.
function athSub(a) {
  const s = seasonLabel(athSeason - 1);
  const wc = a.wc ? `PŚ ${s}: <b>${a.wc} pkt</b>${a.wcRank ? ` · ${a.wcRank}. ${a.gender === 'W' ? 'wśród kobiet' : 'wśród mężczyzn'}` : ''}${prevWeekends(a.gender) ? ` · śr. ${fmt1(avgPrev(a.id))}/weekend` : ''}`
    : `bez punktów w PŚ ${s}`;
  const extra = [a.coc ? `PK ${a.coc}` : '', a.gp ? `LGP ${a.gp}` : '', a.born ? `ur. ${a.born}` : ''].filter(Boolean).join(' · ');
  return `<div class="athsub show-sm">${wc}${extra ? `<br><span>${extra}</span>` : ''}</div>`;
}

const genderSeg = () => `<div class="seg">${[['ALL', 'Wszyscy'], ['M', 'Mężczyźni'], ['W', 'Kobiety']].map(([k, l]) =>
  `<button data-action="gender" data-v="${k}" class="${ui.gender === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;

// ================================================================ drużyny

function druzyny() {
  const ph = phase();
  const head = `<div class="page-head"><div><h1>Drużyny</h1><div class="sub">Składy, kapitanowie i punkty w każdym weekendzie</div></div></div>`;
  if (ph !== 'season') {
    return head + `<div class="card empty">${icon('team')}<b>${ph === 'signup' ? 'Drużyny powstaną w drafcie' : 'Draft w toku'}</b>
      ${ph === 'draft' ? `Wybrano ${state.picks.length} z ${state.draftOrder.length * TEAM_SIZE} zawodników. <div style="margin-top:1rem"><a class="btn primary" href="#draft">Przejdź do draftu</a></div>` : 'Gdy wszyscy dołączą, administrator rozpocznie draft.'}</div>
      ${ph === 'draft' ? `<div class="grid section">${state.draftOrder.map((pid) => teamCard(P(pid), currentWeekend(), true)).join('')}</div>` : ''}`;
  }
  const w = weekends.find((x) => x.id === ui.weekend) || currentWeekend();
  ui.weekend = w.id;
  const locked = isLocked(w);
  const st = weekendStatus(w);
  const order = [...state.participants].sort((a, b) => (a.id === me()?.id ? -1 : b.id === me()?.id ? 1 : calc.totals[b.id] - calc.totals[a.id]));
  return head + `
    <div class="weeks" id="weeks">${weekends.map((x) => `<button data-action="weekend" data-v="${x.id}" class="${x.id === w.id ? 'on' : ''} ${x.champ ? 'champ' : ''}">
      <span class="d">${x.no}. · ${range(x.start, x.end)}${x.champ ? ' · MŚ' : ''}${weekendStatus(x) === 'live' ? ' · trwa' : ''}</span><span class="n">${esc(x.name)}</span></button>`).join('')}</div>
    ${weekBanner(w)}
    <div class="row" style="margin:.5rem 0 1rem">
      ${locked ? `<span class="tag ${st === 'live' ? 'warn live' : ''}">${icon('lock')}${st === 'live' ? 'Weekend trwa — składy zablokowane' : 'Składy zablokowane'}</span>`
        : `<span class="tag good">${icon('unlock')}${changesLabel(w)}</span>`}
      ${isAdmin() && locked ? '<span class="tag warn">admin może edytować</span>' : ''}
      ${weekendStatus(w) !== 'past' ? (hasStartlist(w) ? `<span class="tag">${icon('check')}Listy startowe FIS pobrane — „nie startuje” = brak na liście</span>` : '<span class="tag muted">Listy startowe FIS pojawią się ok. dzień przed zawodami</span>') : ''}
    </div>
    <div class="grid">${order.map((p) => teamCard(p, w, false)).join('')}</div>`;
}

// Duży nagłówek wybranego weekendu w Drużynach, ze strzałkami do poprzedniego / następnego.
function weekBanner(w) {
  const i = weekends.indexOf(w);
  const st = weekendStatus(w);
  const n = w.races.filter((r) => r.category !== 'QUA').length;
  const label = { live: 'Trwa teraz', next: i === weekends.indexOf(currentWeekend()) ? 'Najbliższy weekend' : 'Nadchodzący', past: 'Zakończony' }[st] || '';
  const nav = (j, dir) => (weekends[j] ? `<button class="wb-nav" data-action="weekend" data-v="${weekends[j].id}" title="${esc(weekends[j].name)}" aria-label="${dir === 'l' ? 'Poprzedni' : 'Następny'} weekend">${dir === 'l' ? '‹' : '›'}</button>` : '<span class="wb-nav off"></span>');
  return `<div class="weekbanner ${w.champ ? 'champ' : ''} ${st}">
    ${nav(i - 1, 'l')}
    <div class="wb-body"><div class="wb-eyebrow">Weekend ${w.no} z ${weekends.length}${label ? ` · ${label}` : ''}${w.champ ? ' · Mistrzostwa Świata' : ''}</div>
      <div class="wb-name">${esc(w.name)}</div>
      <div class="wb-sub">${range(w.start, w.end)} · ${n} ${pl(n, 'konkurs', 'konkursy', 'konkursów')}</div></div>
    ${nav(i + 1, 'r')}
  </div>`;
}

// Listy startowe FIS weekendu (scraper pobiera je ~dzień przed zawodami).
// null = lista dla tej płci jeszcze nie wyszła; inaczej Set id zawodników na liście.
function startlistOf(w, g) {
  let s = null;
  for (const e of w?.events || []) for (const id of e.startlist?.[g] || []) (s = s || new Set()).add(id);
  return s;
}
const hasStartlist = (w) => ['M', 'W'].some((g) => startlistOf(w, g));
const notStarting = (w, id) => { const s = startlistOf(w, byId[id]?.gender); return !!s && !s.has(id); };
const OUT_TAG = '<span class="tag out" title="Nie ma go na liście startowej FIS na ten weekend">nie startuje</span>';

function teamCard(p, w, drafting) {
  if (!p) return '';
  const ids = calc.teams[p.id] || [];
  const l = drafting ? { starters: ids, captain: null } : lineupFor(state, weekends, w.id, p.id, ids, byId);
  const locked = isLocked(w);
  const editable = !drafting && (p.id === me()?.id || isAdmin()) && (!locked || isAdmin()) && ids.length === TEAM_SIZE;
  const hasRes = w.races.some((r) => results[r.id]);
  const wpts = {};
  for (const r of w.races) for (const a of calc.byRace[r.id]?.[p.id]?.athletes || []) wpts[a.id] = (wpts[a.id] || 0) + a.pts;
  const reserves = ids.filter((id) => !l.starters.includes(id));

  // osobna blokada płci: zablokowanej płci nie można już wstawić ani zrobić kapitanem (ani zdjąć z kapitana)
  const gLocked = (id) => !isAdmin() && isGenderLocked(w, byId[id]?.gender);
  const capLocked = l.captain && gLocked(l.captain);
  const line = (id, starter) => {
    const a = byId[id];
    const isCap = l.captain === id;
    const lockedHere = editable && gLocked(id);
    let ctrl = '';
    if (editable && starter && !lockedHere && !capLocked) {
      ctrl = `<button class="capbtn ${isCap ? 'on' : ''}" data-action="captain" data-p="${p.id}" data-id="${id}" title="${isCap ? 'Kapitan (×2) — kliknij, by zdjąć' : 'Zrób kapitanem (×2)'}" aria-label="Kapitan">C</button>`;
    } else if (isCap) {
      ctrl = '<span class="cap" title="Kapitan — punkty ×2">C</span>';
    }
    if (editable && !starter && !lockedHere) {
      ctrl = `<button class="sm" data-action="swap" data-p="${p.id}" data-id="${id}" title="Wstaw tego zawodnika do składu">${icon('swap')}Wstaw</button>`;
    }
    if (lockedHere) ctrl += `<span class="lockmini" title="${a?.gender === 'W' ? 'Kobiety' : 'Mężczyźni'} już zablokowani na ten weekend">${icon('lock')}</span>`;
    const v = hasRes ? wpts[id] || 0 : calc.athleteTotals[id] || 0;
    const out = !drafting && notStarting(w, id);
    return `<div class="player ${starter ? '' : 'res'} ${out ? 'isout' : ''}">${ath(id, { gender: false, photo: true })}${out ? OUT_TAG : ''}
      ${drafting || !calc.playedW[a?.gender] ? '' : `<span class="muted xs avgpp" title="Średnio punktów ligi na weekend w tym sezonie (bez kapitana)">śr. ${fmt1(avgNow(id))}</span>`}
      ${drafting ? '' : `<span class="pp ${v ? '' : 'z'}">${v}</span>`}${ctrl}</div>`;
  };
  const men = l.starters.filter((id) => byId[id]?.gender === 'M');
  const women = l.starters.filter((id) => byId[id]?.gender === 'W');
  const label = hasRes ? 'pkt w weekendzie' : 'pkt w sezonie';
  const mine = p.id === me()?.id;
  return `<div class="card team ${mine ? 'mine' : ''}">
    ${mine ? '<div class="mybadge">★ Twoja drużyna</div>' : ''}
    <div class="team-head" style="--c:${p.color}">${avatar(p)}<div><div class="nm">${esc(tname(p))}</div>
      <div class="muted xs">${esc(p.name)}${ids.length ? ` · śr. wiek ${fmt1(avgAge(ids))}` : ''}</div></div><span class="spacer"></span>
      ${drafting ? '' : `<div class="tot"><div class="v">${hasRes ? calc.byWeekend[w.id]?.[p.id] || 0 : calc.totals[p.id]}</div><div class="l">${hasRes ? 'weekend' : 'sezon'}</div></div>`}</div>
    <div class="team-body">
      ${drafting ? (ids.map((id) => line(id, true)).join('') || '<div class="muted small" style="padding:.6rem 0">Jeszcze nikogo nie wybrano</div>') : `
      ${editable ? `<div class="hint">${icon('info')}<span>Kliknij <b class="capdot">C</b>, by wybrać kapitana (×2). Przyciskiem <b>Wstaw</b> wprowadzasz rezerwowego do składu.</span></div>` : ''}
      <div class="sect">Mężczyźni<span class="sect-r">${label}</span></div>${men.map((id) => line(id, true)).join('')}
      <div class="sect">Kobieta</div>${women.map((id) => line(id, true)).join('')}
      <div class="sect">Rezerwowi</div>${reserves.map((id) => line(id, false)).join('') || '<div class="muted small">—</div>'}
      ${!l.captain ? (editable ? `<div class="warnline">${icon('info')}Nie masz kapitana na ten weekend</div>` : '<div class="muted xs" style="margin-top:.6rem">Bez kapitana na ten weekend</div>') : ''}
      ${tripleBox(p, w, (p.id === me()?.id || isAdmin()) && ids.length === TEAM_SIZE)}
      ${reactionsBar(p, w)}
`}
    </div></div>`;
}

// Reakcje emotkami pod składem – osobno dla każdego weekendu, każdy gracz może dać każdą emotkę raz.
const EMOJIS = ['🔥', '😂', '🐐', '👏', '🤡', '💀', '😭', '💩'];
function reactionsBar(p, w) {
  const r = state.reactions?.[w.id]?.[p.id] || {};
  const m = me();
  return `<div class="reactions">${EMOJIS.map((e) => {
    const who = r[e] || [];
    const mine = m && who.includes(m.id);
    const names = who.map((id) => P(id)?.name).filter(Boolean).join(', ');
    return `<button class="rx ${who.length ? 'has' : ''} ${mine ? 'mine' : ''}" data-action="react" data-p="${p.id}" data-e="${e}"
      title="${names ? esc(names) : m ? 'Zareaguj' : 'Reagować mogą gracze'}" ${m ? '' : 'disabled'}>${e}${who.length ? `<b>${who.length}</b>` : ''}</button>`;
  }).join('')}</div>`;
}

// Mnożnik ×3 – raz w sezonie na wybrany konkurs (nie kwalifikacje).
function tripleBox(p, w, editable) {
  const used = state.triples?.[p.id];
  const uw = used && weekends.find((x) => x.races.some((r) => r.id === used));
  const ur = uw?.races.find((r) => r.id === used);
  const label = (r) => `${raceLabel(r)} · ${esc(r.place)} · ${fmtDow(r.date)}`;
  if (ur && raceStarted(ur) && !isAdmin()) {
    const v = calc.byRace[used]?.[p.id]?.total;
    return `<div class="triple used"><div class="th">${icon('star')}Mnożnik ×${TRIPLE} wykorzystany</div><div class="tv">${label(ur)}${v != null ? ` · <b>${v > 0 ? '+' : ''}${v} pkt</b>` : ''}</div></div>`;
  }
  if (!editable) {
    return ur ? `<div class="triple on"><div class="th">${icon('star')}Mnożnik ×${TRIPLE} ustawiony</div><div class="tv">${label(ur)}</div></div>`
      : `<div class="triple"><div class="th">${icon('star')}Mnożnik ×${TRIPLE} jeszcze niewykorzystany</div></div>`;
  }
  const races = w.races.filter((r) => canTriple(r) && (!raceStarted(r) || isAdmin() || r.id === used));
  if (!races.length) {
    if (ur) return `<div class="triple on"><div class="th">${icon('star')}Mnożnik ×${TRIPLE} ustawiony</div><div class="tv">${label(ur)}</div></div>`;
    return w.champ ? `<div class="triple"><div class="th">${icon('star')}Mnożnika ×${TRIPLE} nie można użyć na MŚ</div></div>` : '';
  }
  return `<div class="triple ${ur && uw === w ? 'on' : ''}"><div class="th">${icon('star')}Mnożnik ×${TRIPLE}<span class="muted xs" style="font-weight:600">raz w sezonie · do startu konkursu</span></div>
    <select data-action="triple" data-p="${p.id}"><option value="">${ur && uw !== w ? '— ustawiony na inny weekend —' : '— nie używam w tym weekendzie —'}</option>
      ${races.map((r) => `<option value="${r.id}" ${r.id === used ? 'selected' : ''}>${label(r)}</option>`).join('')}</select>
    ${ur && uw !== w ? `<div class="xs muted">Obecnie: ${label(ur)}. Wybór tutaj go przeniesie.</div>` : ''}</div>`;
}

// ================================================================ kalendarz

function kalendarz() {
  const cur = currentWeekend();
  const ps = state.participants;
  return `<div class="page-head"><div><h1>Kalendarz</h1><div class="sub">Puchar Świata ${seasonLabel(calendar.season)} · ${weekends.length} weekendów · godziny czasu polskiego · „wstępnie” = FIS nie opublikował jeszcze programu zawodów</div></div></div>
  ${weekends.map((w) => {
    const st = weekendStatus(w);
    const hasRes = w.races.some((r) => results[r.id]);
    const d = new Date(w.start + 'T12:00:00');
    const wpts = ps.map((p) => calc.byWeekend[w.id][p.id]);
    const wmax = Math.max(0, ...wpts);
    return `<div class="card wk ${w.champ ? 'champ' : ''} ${st === 'live' ? 'live' : w === cur && st === 'next' ? 'next' : ''}" id="w-${w.id}">
      <div class="date"><div class="dd">${d.getDate()}${w.end !== w.start ? `<span style="font-size:.7em">–${new Date(w.end + 'T12:00:00').getDate()}</span>` : ''}</div>
        <div class="mm">${d.toLocaleDateString('pl-PL', { month: 'short' }).replace('.', '')}</div><div class="no">#${w.no}</div></div>
      <div class="body">${hillPhotos(w.events)}
        <div class="wh">${w.events.map((e) => `<span class="row nowrap" style="gap:.4rem">${flag(e.nation)}<span class="t">${esc(e.place)}</span></span>`).join('<span class="muted">·</span>')}
          ${w.champ ? champTag() : ''}
          ${st === 'live' ? '<span class="tag warn live">trwa</span>' : st === 'past' ? '<span class="tag">zakończony</span>' : w === cur ? `<span class="tag acc">${inDays(daysTo(w.start))}</span>` : ''}
          <span class="spacer"></span>
          ${hasRes && ps.length ? `<div class="chips">${ps.map((p, i) => `<span class="chip ${wpts[i] === wmax && wmax > 0 ? 'top' : ''}">${avatar(p, 'sm')}<b>${wpts[i]}</b></span>`).join('')}</div>` : ''}
        </div>
        <div class="races">${w.races.map((r) => {
          const res = results[r.id];
          const win = res?.results.find((x) => x.rank === 1);
          const sl = !res && !r.cancelled && r.startlist;
          const tag = r.cancelled ? 'div' : 'a';
          const live = !res && !r.cancelled && r.date === today();
          const hd = hillOf(r);
          return `<${tag} class="race ${res ? 'has-res' : ''} ${sl ? 'has-sl' : ''} ${r.cancelled ? 'off' : ''} ${r.category === 'QUA' ? 'qua' : ''}" ${r.cancelled ? '' : `href="#race/${r.id}" title="${res ? 'Zobacz wyniki i punkty' : sl ? 'Zobacz listę startową' : 'Lista startowa i wyniki pojawią się tutaj'}"`}>
            <span class="when" ${r.time ? '' : 'title="FIS nie opublikował jeszcze programu zawodów – dzień i godzina mogą się zmienić"'}>${fmtDow(r.date)}<b>${r.time ? localTime(r) : '<span class="tbd">wstępnie</span>'}</b></span>
            <span class="what"><span class="g ${r.gender === 'W' ? 'w' : ''}">${r.gender === 'W' ? 'K' : 'M'}</span>
              <span class="l">${raceLabel(r)}</span><span class="h">${r.champ ? `<b class="champ-ink">MŚ</b> · ` : ''}${esc(r.place)} · skocznia ${hillShort(r.discipline)}${hd ? ` HS ${hd.hs}` : ''}${r.cancelled ? ' · odwołany' : ''}${r.champ && !countsForLeague(r, state.settings) ? ' · nie liczy się do ligi' : ''}</span>
              ${win ? `<span class="win">· ${flag(win.nation)}${esc(prettyName(win.name).last)}</span>` : ''}</span>
            <span class="chips">${res && ps.length ? ps.map((p) => {
              const v = calc.byRace[r.id]?.[p.id]?.total || 0;
              return v ? `<span class="chip">${avatar(p, 'sm')}<b>+${v}</b></span>` : '';
            }).join('') : ''}</span>
            ${res ? `<span class="go">${(state.raceComments?.[r.id] || []).length ? `<span class="cmt-count">💬 ${state.raceComments[r.id].length}</span>` : ''}Wyniki${icon('chevron')}</span>`
              : sl ? `<span class="go sl">Lista startowa${icon('chevron')}</span>`
              : r.cancelled ? '<span class="soon">odwołany</span>'
              : `<span class="go wait">${live ? 'dziś · ' : ''}${r.date < today() ? 'Wyniki' : 'Lista startowa'}${icon('chevron')}</span>`}
          </${tag}>`;
        }).join('')}</div>
      </div></div>`;
  }).join('')}`;
}

// Tabelka danych skoczni w nagłówku konkursu (ta skocznia, rekord płci konkursu).
const heroHill = (race) => {
  const tab = hillTable(race.place, [race]);
  return tab ? `<div class="hero-hill">${tab}</div>` : '';
};

// Przed konkursem: lista startowa FIS (kolejność startu) z pustymi polami odległości i punktów.
// Gdy FIS nie opublikował jeszcze listy (ani wyników) – pusta tabela z informacją.
function startlistView(w, race) {
  const sl = race.startlist || { kind: '', list: [] };
  const none = !sl.list.length;
  const after = race.date < today() || (race.date === today() && race.time && raceStart(race) < Date.now());
  const m = me();
  const lineups = Object.fromEntries(state.participants.map((p) => [p.id, lineupFor(state, weekends, w.id, p.id, calc.teams[p.id] || [], byId)]));
  const ownerInfo = (aid) => {
    const pid = aid && ownerOf(aid);
    if (!pid) return '';
    const l = lineups[pid];
    return owner(pid, `${l.captain === aid ? ' <span class="cap">C</span>' : ''}${l.starters.includes(aid) ? '' : ' <span class="muted xs">(rez.)</span>'}`);
  };
  const training = sl.kind === 'Start List Training';
  const photo = hills[race.place];
  return `<a class="back" href="#kalendarz">${icon('back')}Kalendarz</a>
    <div class="hero race-hero ${race.champ ? 'champ' : ''} ${photo ? 'has-photo' : ''}" ${photo ? `style="--photo:url('${new URL(`${DATA}/${photo.file}`, location.href).href}')"` : ''}>${photo ? '' : MOUNTAINS}
      <div class="eyebrow">Weekend ${w.no} · ${race.champ ? `${CHAMP} ${calendar.season}${race.category === 'QUA' ? ' · kwalifikacje' : ''}` : race.category === 'QUA' ? 'kwalifikacje' : 'Puchar Świata'} · ${none && after ? 'wyniki' : 'lista startowa'}</div>
      <div class="big">${raceLabel(race)} — ${esc(race.place)}</div>
      <div class="meta"><span>${icon('calendar')}${fmtLong(race.date)}${race.time ? `, ${localTime(race)} (czasu polskiego)` : ''}</span><span>${flag(race.nation)}skocznia ${hillShort(race.discipline)}</span>
        <span><a href="https://www.fis-ski.com/DB/general/results.html?sectorcode=JP&raceid=${race.id}" target="_blank" rel="noopener" style="color:#fff;text-decoration:underline">FIS ↗</a></span></div>
      ${photo ? `<div class="photo-credit">${esc(photo.hill)} · ${photoCredit(photo)}</div>` : ''}
      ${heroHill(race)}
    </div>
    <div class="section"><div class="row"><h2>${none && after ? 'Wyniki' : 'Lista startowa'}</h2>${none ? '' : `<span class="muted small">${sl.list.length} ${pl(sl.list.length, 'zawodnik', 'zawodników', 'zawodników')}</span>`}<span class="spacer"></span>
      <span class="tag ${none ? 'muted' : ''}">${none ? 'jeszcze brak' : training ? 'zgłoszeni (lista z treningu)' : 'oficjalna lista FIS'}</span></div>
    ${none ? `<div class="hint" style="margin-bottom:.8rem">${icon('info')}<span>${after
      ? 'Wyników jeszcze nie ma. Pojawią się tu automatycznie — bot sprawdza FIS co ok. 15 minut.'
      : 'FIS nie opublikował jeszcze listy startowej. Pojawi się tu automatycznie, zwykle dzień przed zawodami (bot sprawdza FIS co ok. 15 minut).'}</span></div>` : ''}
    ${training ? `<div class="hint" style="margin-bottom:.8rem">${icon('info')}<span>FIS nie opublikował jeszcze listy startowej tych kwalifikacji — poniżej zawodnicy zgłoszeni na trening. Kolejność może się zmienić.</span></div>` : ''}
    <div class="card pad0"><div class="tablewrap"><table>
      <thead><tr><th class="num">Nr</th><th>Zawodnik</th><th class="num">${race.category === 'QUA' ? 'Odl.' : 'Skoki'}</th><th class="num hide-sm">Nota</th><th class="num">Pkt ligi</th><th>Drużyna</th></tr></thead>
      <tbody>${sl.list.map((x, i) => {
        const mine = m && x.id && ownerOf(x.id) === m.id;
        return `<tr class="${mine ? 'mine' : ''}"><td class="rank muted">${i + 1}</td>
          <td>${ath(x.id, { fallback: { ...x, gender: race.gender }, gender: false, photo: true })}</td>
          <td class="num muted">–</td><td class="num hide-sm muted">–</td><td class="num muted">–</td><td>${ownerInfo(x.id)}</td></tr>`;
      }).join('') || `<tr><td colspan="6" class="empty-row">${icon('clock')}${after ? 'Czekamy na wyniki z FIS' : 'Czekamy na listę startową z FIS'}</td></tr>`}</tbody></table></div></div>
    <p class="muted xs" style="margin-top:.6rem">Nr = kolejność startu. Odległości i punkty pojawią się po konkursie.${m ? ' Podświetlone wiersze to Twoi zawodnicy.' : ''}</p></div>`;
}

function raceView(id) {
  const w = weekends.find((x) => x.races.some((r) => r.id === id));
  const race = w?.races.find((r) => r.id === id);
  const res = results[id];
  if (race && !res) return startlistView(w, race);
  if (!race) return `<a class="back" href="#kalendarz">${icon('back')}Kalendarz</a><div class="card empty">${icon('calendar')}<b>Brak wyników</b>Ten konkurs jeszcze się nie odbył.</div>`;
  const records = recordIds(state, id, res);
  const pts = racePoints(race, res, state.settings, records);
  const hr = res.hillRecord;
  const lj = race.category === 'WC' ? longestJump(res) : 0;
  const lineups = Object.fromEntries(state.participants.map((p) => [p.id, lineupFor(state, weekends, w.id, p.id, calc.teams[p.id] || [], byId)]));
  const ownerInfo = (aid) => {
    const pid = ownerOf(aid);
    if (!pid) return '';
    const l = lineups[pid];
    const starter = l.starters.includes(aid);
    return owner(pid, `${l.captain === aid ? ' <span class="cap">C</span>' : ''}${starter ? '' : ' <span class="muted xs">(rez.)</span>'}`);
  };
  const sorted = [...res.results].sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
  const ps = [...state.participants].sort((a, b) => (calc.byRace[id]?.[b.id]?.total || 0) - (calc.byRace[id]?.[a.id]?.total || 0));
  const m = me();

  return `<a class="back" href="#kalendarz">${icon('back')}Kalendarz</a>
    <div class="hero race-hero ${race.champ ? 'champ' : ''} ${hills[race.place] ? 'has-photo' : ''}" ${hills[race.place] ? `style="--photo:url('${new URL(`${DATA}/${hills[race.place].file}`, location.href).href}')"` : ''}>${hills[race.place] ? '' : MOUNTAINS}
      <div class="eyebrow">Weekend ${w.no} · ${race.champ ? `${CHAMP} ${calendar.season}${race.category === 'QUA' ? ' · kwalifikacje' : ''}` : race.category === 'QUA' ? 'kwalifikacje' : 'Puchar Świata'}</div>
      <div class="big">${raceLabel(race)} — ${esc(race.place)}</div>
      <div class="meta"><span>${icon('calendar')}${fmtLong(race.date)}${race.time ? `, ${localTime(race)} (czasu polskiego)` : ''}</span><span>${flag(race.nation)}skocznia ${hillShort(race.discipline)}</span>
        ${lj ? `<span>${icon('ruler')}najdłuższy skok: <b>${lj} m</b></span>` : ''}
        ${hr ? `<span>${icon('star')}rekord skoczni: <b>${hr.distance} m</b>${records.length ? ' — <b>POBITY!</b>' : ''}</span>` : ''}
        <span><a href="https://www.fis-ski.com/DB/general/results.html?sectorcode=JP&raceid=${id}" target="_blank" rel="noopener" style="color:#fff;text-decoration:underline">wyniki FIS ↗</a></span></div>
      ${hills[race.place] ? `<div class="photo-credit">${esc(hills[race.place].hill)} · ${photoCredit(hills[race.place])}</div>` : ''}
      ${heroHill(race)}
    </div>
    ${!countsForLeague(race, state.settings) ? `<div class="warnline" style="margin-top:1rem">${icon('info')}Mistrzostwa Świata nie liczą się do punktacji ligi (ustawienie admina).</div>` : ''}
    ${ps.length && countsForLeague(race, state.settings) ? `<div class="section grid">${ps.map((p) => {
      const e = calc.byRace[id]?.[p.id] || { total: 0, athletes: [], penalty: 0 };
      return `<div class="card team"><div class="team-head" style="--c:${p.color}">${avatar(p)}<div class="nm">${esc(tname(p))}</div><span class="spacer"></span>
          <div class="tot"><div class="v">+${e.total}</div><div class="l">pkt</div></div></div>
        <div class="team-body">${e.triple ? `<div class="triple on" style="margin:.6rem 0 .2rem"><div class="th">${icon('star')}Mnożnik ×${TRIPLE} — wszystkie punkty potrojone</div></div>` : ''}
          <div class="pblocks">${e.athletes.sort((a, b) => b.pts - a.pts).map((a) => `<div class="pblock"><div class="player">${ath(a.id, { gender: false, photo: true })}
          ${a.captain ? '<span class="cap">C</span>' : ''}<span class="pp">${a.pts}</span></div>
          <div class="pbreak">${breakdown(a.base)}${a.captain ? ' · ×2 kapitan' : ''}</div></div>`).join('') || '<div class="muted small" style="padding:.6rem 0">Brak punktów w tym konkursie</div>'}
          ${e.penalty ? `<div class="pblock bad"><div class="player"><span class="ath"><span class="ph ini bad">!</span><span class="nm">Kapitan poza top 30</span></span><span class="pp" style="color:var(--bad)">${e.penalty}</span></div></div>` : ''}</div></div></div>`;
    }).join('')}</div>` : ''}
    <div class="section"><div class="row"><h2>Wyniki</h2><span class="spacer"></span>
      ${isAdmin() ? `<button class="sm" data-action="editRecord">${icon(ui.editRecord ? 'check' : 'star')}${ui.editRecord ? 'Gotowe' : 'Popraw rekord skoczni'}</button>` : ''}</div>
    ${records.length ? `<div class="warnline champline" style="margin:0 0 .8rem">${icon('star')}Nowy rekord skoczni: ${records.map((rid) => esc(prettyName(athInfo(rid, res.results.find((x) => x.id === rid)).name).last)).join(', ')} (+${scoringSettings(state.settings).bonus.record} pkt)</div>` : ''}
    ${ui.editRecord ? `<div class="warnline" style="margin:0 0 .8rem">${icon('info')}Rekord wykrywany jest automatycznie z protokołu FIS. Tu możesz go poprawić, np. gdy skok z upadkiem nie został uznany.
      ${Array.isArray(state.hillRecords?.[id]) ? `<button class="sm" data-action="recordAuto" data-race="${id}">Przywróć automatyczne</button>` : ''}</div>` : ''}
    <div class="card pad0"><div class="tablewrap"><table>
      <thead><tr><th class="num">Msc</th><th>Zawodnik</th><th class="num">${race.category === 'WC' ? 'Skoki' : 'Odl.'}</th><th class="num hide-sm">Nota</th><th class="num">Pkt ligi</th><th>Drużyna</th>${ui.editRecord ? '<th>Rekord</th>' : ''}</tr></thead>
      <tbody>${sorted.map((r) => {
        const p = pts.get(r.id);
        const mine = m && ownerOf(r.id) === m.id;
        return `<tr class="${mine ? 'mine' : ''}">
          <td class="rank">${r.rank ? (r.rank <= 3 ? `<span class="medal m${r.rank}">${r.rank}</span>` : r.rank) : '<span class="tag bad">DSQ</span>'}</td>
          <td>${ath(r.id, { fallback: { ...r, gender: race.gender }, gender: false, photo: true })}</td>
          <td class="num">${r.jumps.map((j) => (j === lj ? `<span class="longest">${j}</span>` : j)).join('<span class="muted"> / </span>')}</td>
          <td class="num hide-sm muted">${r.total ?? ''}</td>
          <td class="pts">${p?.total ? `${p.quali ? '<span class="bonus">wygrane kwal.</span>' : ''}${p.longest ? '<span class="bonus">najdłuższy</span>' : ''}${p.record ? '<span class="bonus gold">rekord</span>' : ''} ${p.total}` : ''}</td>
          <td>${ownerInfo(r.id)}</td>
          ${ui.editRecord ? `<td><input type="checkbox" data-action="record" data-race="${id}" data-id="${r.id}" ${records.includes(r.id) ? 'checked' : ''}></td>` : ''}
        </tr>`;
      }).join('')}</tbody></table></div></div>
    <p class="muted xs" style="margin-top:.6rem">„Pkt ligi” — punkty zawodnika w tym konkursie, bez kapitana i mnożnika. ${m ? 'Podświetlone wiersze to Twoi zawodnicy. ' : ''}Zielona odległość = najdłuższy skok konkursu.</p></div>
    ${raceTalk(id)}`;
}

// Reakcje i komentarze pod wynikami konkursu.
function raceTalk(raceId) {
  const m = me();
  const rx = state.raceReactions?.[raceId] || {};
  const comments = state.raceComments?.[raceId] || [];
  const when = (iso) => new Date(iso).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return `<div class="section card talk">
    <div class="row"><h2>Reakcje i komentarze</h2><span class="spacer"></span><span class="muted small">${comments.length} ${pl(comments.length, 'komentarz', 'komentarze', 'komentarzy')}</span></div>
    <div class="reactions big">${EMOJIS.map((e) => {
      const who = rx[e] || [];
      const mine = m && who.includes(m.id);
      const names = who.map((id) => P(id)?.name).filter(Boolean).join(', ');
      return `<button class="rx ${who.length ? 'has' : ''} ${mine ? 'mine' : ''}" data-action="raceReact" data-race="${raceId}" data-e="${e}"
        title="${names ? esc(names) : m ? 'Zareaguj' : 'Reagować mogą gracze'}" ${m ? '' : 'disabled'}>${e}${who.length ? `<b>${who.length}</b>` : ''}</button>`;
    }).join('')}</div>
    <div class="comments">${comments.map((c) => {
      const author = P(c.pid);
      const canDel = (m && m.id === c.pid) || isAdmin();
      return `<div class="cmt">${avatar(author || { name: '?', color: '#64748b' }, 'sm')}
        <div class="cmt-body"><div class="cmt-head"><b>${esc(author ? tname(author) : 'usunięty gracz')}</b><span class="muted xs">${esc(author?.name || '')} · ${when(c.at)}</span>
          ${canDel ? `<button class="icon ghost sm cmt-del" data-action="delComment" data-race="${raceId}" data-c="${c.id}" title="Usuń komentarz">${icon('trash')}</button>` : ''}</div>
        <div class="cmt-text">${esc(c.text)}</div></div></div>`;
    }).join('') || '<div class="muted small" style="padding:.4rem 0">Jeszcze nikt nie skomentował. Bądź pierwszy!</div>'}</div>
    ${m ? `<form data-form="comment" class="cmt-form" autocomplete="off">
      <input type="hidden" name="race" value="${raceId}">
      ${avatar(m, 'sm')}<textarea name="text" maxlength="500" rows="2" placeholder="Napisz komentarz… (np. co za skok Prevca!)" required></textarea>
      <button class="primary" type="submit">Wyślij</button><div class="formerr"></div>
    </form>` : '<p class="muted small">Komentować mogą gracze (zaloguj się na konto gracza).</p>'}
  </div>`;
}

// Zdjęcie skoczni z podpisem autora (licencje Wikimedia Commons wymagają uznania autorstwa).
function photoCredit(h) {
  return `fot. <a href="${esc(h.source)}" target="_blank" rel="noopener">${esc(h.author)}</a>, ${esc(h.license)}`;
}
// Tabelka danych skoczni (HS, punkt K, rekordy PŚ) – kolumna na każdą skocznię miejsca (np. Falun: normalna i duża).
const HILL_TYPE = { N: 'normalna', L: 'duża', F: 'mamucia' };
const hillCode = (d) => (/Flying/.test(d) ? 'F' : /Normal/.test(d) ? 'N' : 'L');
function hillTable(place, races) {
  const types = [...new Set(races.filter((r) => !r.team).map((r) => hillCode(r.discipline)))].sort((a, b) => 'NLF'.indexOf(a) - 'NLF'.indexOf(b));
  const cols = types.map((t) => ({ t, hd: hilldata[`${place}|${t}`] })).filter((c) => c.hd);
  if (!cols.length) return '';
  const genders = ['M', 'W'].filter((g) => races.some((r) => r.gender === g));
  const rec = (hd, g) => {
    const r = hd.records?.[g];
    return r ? `<b>${r.dist.toFixed(1).replace('.', ',')} m</b><small>${esc(recName(r))} ’${esc(r.date.slice(-2))}</small>` : '<span class="na">—</span>';
  };
  return `<table class="hilltab">
    <thead><tr><th></th>${cols.map((c) => `<th>skocznia ${HILL_TYPE[c.t]}</th>`).join('')}</tr></thead>
    <tbody><tr><th>HS</th>${cols.map((c) => `<td><b>${c.hd.hs} m</b></td>`).join('')}</tr>
      <tr><th>Punkt K</th>${cols.map((c) => `<td>${c.hd.k} m</td>`).join('')}</tr>
      ${genders.map((g) => `<tr><th>Rekord PŚ ${g === 'W' ? 'K' : 'M'}</th>${cols.map((c) => `<td>${rec(c.hd, g)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function hillPhotos(events) {
  if (!events.some((e) => hills[e.place] || hillTable(e.place, e.races))) return '';
  return `<div class="hillpics">${events.map((e) => {
    const h = hills[e.place];
    const tab = hillTable(e.place, e.races);
    if (!h) return tab ? `<figure class="hillpic nophoto">${MOUNTAINS}<figcaption><b>${esc(e.place)}</b></figcaption>${tab}</figure>` : '';
    return `<figure class="hillpic ${tab ? 'has-tab' : ''}"><img src="${DATA}/${esc(h.file)}" alt="${esc(h.hill)}" loading="lazy">
      <figcaption><b>${esc(h.hill)}</b><span>${photoCredit(h)}</span></figcaption>${tab}</figure>`;
  }).join('')}</div>`;
}

function breakdown(b) {
  const parts = [];
  if (b.place) parts.push(`miejsce +${b.place}`);
  if (b.quali) parts.push(`kwal. +${b.quali}`);
  if (b.longest) parts.push(`najdł. skok +${b.longest}`);
  if (b.record) parts.push(`rekord +${b.record}`);
  return parts.join(' · ');
}

// ================================================================ puchar świata

function puchar() {
  const g = ui.wcGender;
  const prev = ui.wcSeason === 'previous';
  let rows; let note = '';
  if (prev) {
    rows = standings?.previous?.[g] || [];
    note = `Końcowa klasyfikacja sezonu ${seasonLabel(calendar.season - 1)} (FIS)`;
  } else {
    const s = wcStandings(weekends, results, g);
    rows = s.rows;
    note = s.races ? `Po ${s.races} ${pl(s.races, 'konkursie', 'konkursach', 'konkursach')} · liczona z oficjalnych wyników FIS` : 'Sezon jeszcze się nie zaczął';
  }
  const lead = rows[0]?.points || 0;
  const m = me();
  return `<div class="page-head"><div><h1>Puchar Świata</h1><div class="sub">Klasyfikacja generalna · ${note}</div></div></div>
    <div class="row" style="margin-bottom:1rem">
      <div class="seg">${[['M', 'Mężczyźni'], ['W', 'Kobiety']].map(([k, l]) => `<button data-action="wcGender" data-v="${k}" class="${g === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="seg">${[['current', `Sezon ${seasonLabel(calendar.season)}`], ['previous', seasonLabel(calendar.season - 1)]].map(([k, l]) => `<button data-action="wcSeason" data-v="${k}" class="${ui.wcSeason === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    ${rows.length ? `<div class="card pad0"><div class="tablewrap"><table>
      <thead><tr><th class="num">Msc</th><th>Zawodnik</th><th class="num">Pkt</th><th class="num hide-sm">Strata</th><th>W lidze</th></tr></thead>
      <tbody>${rows.map((r) => {
        const o = ownerOf(r.id);
        return `<tr class="${m && o === m.id ? 'mine' : ''}">
          <td class="rank">${r.rank <= 3 ? `<span class="medal m${r.rank}">${r.rank}</span>` : r.rank}</td>
          <td>${ath(r.id, { fallback: { ...r, gender: g }, gender: false, photo: true })}</td>
          <td class="pts">${r.points}</td>
          <td class="num hide-sm muted">${r.points === lead ? '' : `−${lead - r.points}`}</td>
          <td>${o ? owner(o) : '<span class="muted xs">wolny</span>'}</td></tr>`;
      }).join('')}</tbody></table></div></div>`
      : `<div class="card empty">${icon('globe')}<b>Klasyfikacja ruszy po pierwszym konkursie</b>
         ${weekends[0] ? `Start sezonu: ${esc(weekends[0].name)}, ${fmtLong(weekends[0].start)}.` : ''}
         <div style="margin-top:1rem"><button data-action="wcSeason" data-v="previous">Pokaż sezon ${seasonLabel(calendar.season - 1)}</button></div></div>`}`;
}

// ================================================================ zawodnicy

// wyszukiwarka zawodników: nazwisko, kod FIS (POL) albo nazwa kraju (Polska, polsk…)
const athMatch = (a, q) => !q || fold(`${a.name} ${a.nation} ${countryName(a.nation)}`).includes(q);

function zawodnicy() {
  const raw = calc.raw;
  const q = fold(ui.q.trim());
  const list = athletes.filter((a) => (ui.gender === 'ALL' || a.gender === ui.gender) && athMatch(a, q))
    .sort((a, b) => (raw[b.id] || 0) - (raw[a.id] || 0) || byId[a.id].idx - byId[b.id].idx);
  return `<div class="page-head"><div><h1>Zawodnicy</h1><div class="sub">Ile punktów ligi zdobywa każdy skoczek — także ci, których nikt nie wybrał</div></div></div>
    <div class="row" style="margin-bottom:.8rem">${genderSeg()}
      <label class="search">${icon('search')}<input id="q" placeholder="Szukaj zawodnika lub kraju (np. Polska)" value="${esc(ui.q)}"></label></div>
    <div class="card pad0"><div class="tablewrap"><table>
      <thead><tr><th>Zawodnik</th><th class="num" title="Punkty ligi bez kapitana, niezależnie od składu">Pkt sezonu</th><th class="num" title="Punkty ligi na rozegrany weekend (bez kapitana)">Śr./weekend</th><th class="num hide-sm" title="Punkty zdobyte dla drużyny (tylko w składzie, z kapitanem)">Dla drużyny</th><th class="num hide-sm">PŚ ${seasonLabel(athSeason - 1)}</th><th class="num hide-sm" title="Punkty PŚ ${seasonLabel(athSeason - 1)} na weekend PŚ">Śr. ${seasonLabel(athSeason - 1)}</th><th>Drużyna</th></tr></thead>
      <tbody>${list.map((a) => `<tr><td>${ath(a.id, { photo: true })}${athSub(a)}</td><td class="pts">${raw[a.id] || 0}</td>
        <td class="num">${calc.playedW[a.gender] ? fmt1(avgNow(a.id)) : '<span class="muted">–</span>'}</td>
        <td class="num hide-sm">${calc.athleteTotals[a.id] || '<span class="muted">–</span>'}</td>
        <td class="num hide-sm muted">${a.wc || '–'}</td><td class="num hide-sm muted">${a.wc ? fmt1(avgPrev(a.id)) : '–'}</td><td>${owner(ownerOf(a.id))}</td></tr>`).join('')}</tbody>
    </table></div></div>`;
}

// ================================================================ profil zawodnika

// Profile z FIS (scraper/profiles.py): data/profiles/<id>.json, indeks: kto ma profil.
let profIndex = new Set();
const profiles = {};
const hasProfile = (id) => profIndex.has(String(id));
async function loadProfile(id) {
  if (profiles[id] !== undefined) return;
  profiles[id] = null;
  try {
    const r = await fetch(`${DATA}/profiles/${id}.json?v=${calendar.updated}`);
    profiles[id] = r.ok ? await r.json() : false;
  } catch { profiles[id] = false; }
  render();
}

const CAT_NAME = { OWG: 'Igrzyska olimpijskie', WSC: 'Mistrzostwa świata', SFWC: 'MŚ w lotach' };
const TOUR_NAME = {
  'Four Hills': 'Turniej Czterech Skoczni', 'Ski Flying Standing': 'PŚ w lotach', 'RAW AIR Tournament': 'Raw Air',
  'Nordic Tournament': 'Turniej Nordycki', 'Planica7': 'Planica 7', 'Willingen Six': 'Willingen Six', 'Two Nights Tour': 'Two Nights Tour',
};
const MEDAL = ['', '🥇', '🥈', '🥉'];
const TOUR_SHORT = { 'Four Hills': 'TCS', 'Ski Flying Standing': 'Loty', 'RAW AIR Tournament': 'Raw Air', 'Nordic Tournament': 'T. Nordycki' };
const hillPl = (h) => `${/Team/.test(h) ? 'drużynowo, ' : ''}skocznia ${/Flying/.test(h) ? 'mamucia' : /Normal/.test(h) ? 'normalna' : 'duża'}`;
const ageIn = (a, season) => (a?.born ? season - 1 - a.born : null);

// Liczby kariery zebrane z profilu
function careerStats(pr) {
  const ss = pr.seasons.filter((x) => x.points);
  const wc = pr.career.WC || { starts: 0, podiums: 0, wins: 0 };
  const best = ss.reduce((b, x) => (!b || x.points > b.points ? x : b), null);
  const peak = ss.reduce((b, x) => (x.rank && (!b || x.rank < b.rank) ? x : b), null);
  const tourWins = (name) => pr.seasons.filter((x) => x.tours?.[name]?.[0] === 1).map((x) => x.season);
  return {
    wc, best, peak, seasons: ss.length,
    globes: ss.filter((x) => x.rank === 1).map((x) => x.season),
    tcs: tourWins('Four Hills'), flying: tourWins('Ski Flying Standing'), rawair: tourWins('RAW AIR Tournament'),
    medals: pr.medals,
    // medale indywidualne wg bilansu FIS (podia na IO, MŚ i MŚ w lotach) – pełna liczba nawet gdy lista jest niepełna
    indMedals: ['OWG', 'WSC', 'SFWC'].reduce((t, k) => t + (pr.career[k]?.podiums || 0), 0),
    teamMedals: pr.medals.filter((m) => m.team).length,
    podRate: wc.starts ? wc.podiums / wc.starts : 0,
    winRate: wc.starts ? wc.wins / wc.starts : 0,
  };
}

// Słupki punktów PŚ w sezonach (1 zawodnik) albo dwa kolory obok siebie (porównanie)
function profChart(series, byAge) {
  const keys = [...new Set(series.flatMap((s) => s.data.map((d) => d.x)))].sort((a, b) => a - b);
  if (!keys.length) return '<div class="muted small">Brak punktów w PŚ.</div>';
  const W = 760; const H = 230; const L = 40; const B = 34; const T = 18;
  const max = Math.max(100, ...series.flatMap((s) => s.data.map((d) => d.y || 0)));
  const step = [100, 200, 250, 500, 1000].find((v) => max / v <= 5) || 1000;
  const top = Math.ceil(max / step) * step;
  const slot = (W - L - 8) / keys.length;
  const bw = Math.min(34, (slot - 6) / series.length);
  const y = (v) => T + (1 - v / top) * (H - T - B);
  const ticks = []; for (let v = 0; v <= top; v += step) ticks.push(v);
  const every = Math.ceil(keys.length / 14);
  return `<svg class="chart profchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Punkty PŚ w kolejnych sezonach">
    <g class="grid">${ticks.map((v) => `<line x1="${L}" x2="${W - 4}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')}</g>
    ${keys.map((k, i) => {
      const x0 = L + i * slot + (slot - bw * series.length) / 2;
      return series.map((s, j) => {
        const d = s.data.find((v) => v.x === k);
        if (!d || !d.y) return '';
        const x = x0 + j * bw;
        return `<rect x="${x}" y="${y(d.y)}" width="${bw - 2}" height="${y(0) - y(d.y)}" rx="3" fill="${s.color}"><title>${esc(s.name)} · ${byAge ? `${k} lat` : seasonLabel(k)}: ${d.y} pkt${d.rank ? `, ${d.rank}. miejsce` : ''}</title></rect>
          ${series.length === 1 && d.rank ? `<text x="${x + bw / 2 - 1}" y="${y(d.y) - 4}" text-anchor="middle" class="rk">${d.rank}.</text>` : ''}`;
      }).join('') + (i % every === 0 ? `<text x="${L + i * slot + slot / 2}" y="${H - 12}" text-anchor="middle">${byAge ? k : `${String(k - 1).slice(2)}/${String(k).slice(2)}`}</text>` : '');
    }).join('')}
    <text x="${L}" y="${H - 1}" style="font-size:10px">${byAge ? 'wiek →' : 'sezon →'}</text>
  </svg>`;
}

function profileView(id) {
  const a = byId[id];
  if (!a) return `<a class="back" href="#zawodnicy">${icon('back')}Zawodnicy</a><div class="card empty">${icon('info')}<b>Nie ma takiego zawodnika</b></div>`;
  if (hasProfile(id) && profiles[id] === undefined) loadProfile(id);
  const pr = profiles[id];
  const n = prettyName(a.name);
  const own = ownerOf(id);
  const age = a.born ? Number(today().slice(0, 4)) - a.born : null;
  const back = `<button type="button" class="back backbtn" data-action="goBack">${icon('back')}Wróć</button>`;
  const head = `<div class="card prof-head">
    <div class="prof-photo">${portrait(a, 'xl')}</div>
    <div class="prof-id"><div class="prof-name">${esc(n.first)} <b>${esc(n.last)}</b></div>
      <div class="prof-sub">${flag(a.nation)} ${esc(countryName(a.nation))} · ${age != null ? `${age} ${pl(age, 'rok', 'lata', 'lat')} (ur. ${a.born})` : 'wiek nieznany'} · ${a.gender === 'W' ? 'kobieta' : 'mężczyzna'}
        ${a.retired ? ' · <span class="tag">zakończył(a) karierę</span>' : ''}</div>
      <div class="prof-sub">${own ? `W lidze: ${owner(own)}` : a.retired ? '' : '<span class="muted">W lidze: wolny zawodnik</span>'}</div></div>
    ${pr ? (() => {
      const st = careerStats(pr);
      return `<div class="prof-kpis">
        <div><b>${st.wc.wins}</b><span>zwycięstw PŚ</span></div>
        <div><b>${st.wc.podiums}</b><span>podiów PŚ</span></div>
        <div><b>${st.wc.starts}</b><span>startów w PŚ</span></div>
        <div><b>${st.peak ? `${st.peak.rank}.` : '–'}</b><span>najlepsze miejsce w PŚ</span></div>
        <div><b>${st.indMedals}${st.teamMedals ? `<small> +${st.teamMedals}</small>` : ''}</b><span>medali IO / MŚ (ind.${st.teamMedals ? ' + druż.' : ''})</span></div></div>`;
    })() : ''}
  </div>`;
  if (!hasProfile(id)) return back + head + `<div class="section card empty">${icon('info')}<b>Brak szczegółowego profilu</b>Profile mają zawodnicy z punktami w PŚ ${seasonLabel(athSeason - 1)}.</div>${nowSeason(a)}`;
  if (!pr) return back + head + `<div class="section card empty">${pr === false ? `${icon('info')}<b>Nie udało się wczytać profilu</b>` : `${icon('clock')}<b>Wczytuję karierę…</b>`}</div>`;
  return back + head + successes(pr, a) + nowSeason(a) + seasonsBlock(pr, a) + analysis(pr, a) + compareBlock(pr, a);
}

function successes(pr) {
  const st = careerStats(pr);
  const items = [];
  for (const m of pr.medals.filter((x) => !x.team)) items.push([`${MEDAL[m.pos]} ${CAT_NAME[m.cat]} ${m.date.slice(6)}`, `${esc(m.place)} · ${hillPl(m.hill)}`, m.pos]);
  if (st.globes.length) items.push([`🏆 Kryształowa Kula × ${st.globes.length}`, st.globes.map(seasonLabel).join(', '), 0]);
  if (st.tcs.length) items.push([`🦅 Turniej Czterech Skoczni × ${st.tcs.length}`, st.tcs.map(seasonLabel).join(', '), 0]);
  if (st.flying.length) items.push([`✈️ Mała Kryształowa Kula w lotach × ${st.flying.length}`, st.flying.map(seasonLabel).join(', '), 0]);
  if (st.rawair.length) items.push([`❄️ Raw Air × ${st.rawair.length}`, st.rawair.map(seasonLabel).join(', '), 0]);
  for (const m of pr.medals.filter((x) => x.team)) items.push([`${MEDAL[m.pos]} ${CAT_NAME[m.cat]} ${m.date.slice(6)}`, `${esc(m.place)} · ${hillPl(m.hill)}`, m.pos]);
  const firstWin = pr.seasons.find((x) => x.podiums?.[0]);
  const c = pr.career;
  return `<div class="section"><div class="row"><h2>Największe sukcesy</h2></div>
    ${items.length ? `<div class="succ">${items.map(([t, d]) => `<div class="succ-i"><b>${t}</b><span>${d}</span></div>`).join('')}</div>`
      : `<div class="card muted small">Na razie bez medali i trofeów. ${c.WC?.podiums ? `${c.WC.podiums} ${pl(c.WC.podiums, 'podium', 'podia', 'podiów')} w PŚ.` : ''}</div>`}
    <div class="grid-4 prof-career">${['WC', 'OWG', 'WSC', 'SFWC'].filter((k) => c[k]?.starts).map((k) => `<div class="card">
      <div class="muted xs">${k === 'WC' ? 'Puchar Świata' : CAT_NAME[k]}</div>
      <div class="pc-row"><span>starty</span><b>${c[k].starts}</b></div><div class="pc-row"><span>podia</span><b>${c[k].podiums}</b></div><div class="pc-row"><span>zwycięstwa</span><b>${c[k].wins}</b></div></div>`).join('')}</div>
    ${pr.debut?.WC ? `<p class="muted small" style="margin-top:.6rem">Debiut w PŚ: ${esc(pr.debut.WC.date)}, ${esc(pr.debut.WC.place)} (${pr.debut.WC.rank}. miejsce)${firstWin ? ` · pierwsze zwycięstwo w sezonie ${seasonLabel(firstWin.season)}` : ''}.</p>` : ''}
  </div>`;
}

// Bieżący sezon z naszych danych (wyniki FIS w aplikacji + punkty ligi)
function nowSeason(a) {
  const races = weekends.flatMap((w) => w.races).filter((r) => r.category === 'WC' && r.gender === a.gender && results[r.id]);
  if (!races.length) return '';
  const res = races.map((r) => ({ r, x: results[r.id].results.find((y) => y.id === a.id) })).filter((v) => v.x);
  const st = wcStandings(weekends, results, a.gender).rows.find((x) => x.id === a.id);
  const best = res.reduce((b, v) => (v.x.rank && (!b || v.x.rank < b.x.rank) ? v : b), null);
  return `<div class="section"><div class="row"><h2>Sezon ${seasonLabel(calendar.season)}</h2><span class="muted small">${races.length} ${pl(races.length, 'konkurs', 'konkursy', 'konkursów')} rozegranych</span></div>
    <div class="grid-4">
      <div class="card kpi"><div class="v">${st ? `${st.rank}.` : '–'}</div><div class="l">miejsce w PŚ</div></div>
      <div class="card kpi"><div class="v">${st?.points || 0}</div><div class="l">punktów PŚ</div></div>
      <div class="card kpi"><div class="v">${best ? `${best.x.rank}.` : '–'}</div><div class="l">najlepszy wynik${best ? ` (${esc(best.r.place)})` : ''}</div></div>
      <div class="card kpi"><div class="v">${calc.raw[a.id] || 0}</div><div class="l">pkt ligi · śr. ${fmt1(avgNow(a.id))}/weekend</div></div>
    </div></div>`;
}

function seasonsBlock(pr, a) {
  const rows = pr.seasons.filter((x) => x.points || x.rank).slice().reverse();
  if (!rows.length) return '';
  return `<div class="section card"><div class="row"><h3>Punkty PŚ w kolejnych sezonach</h3><span class="spacer"></span><span class="muted xs">nad słupkiem: miejsce w klasyfikacji</span></div>
    ${profChart([{ name: prettyName(a.name).last, color: 'var(--accent)', data: pr.seasons.map((x) => ({ x: x.season, y: x.points, rank: x.rank })) }], false)}
    <div class="tablewrap" style="margin-top:.6rem"><table>
      <thead><tr><th>Sezon</th><th class="num">Wiek</th><th class="num">Miejsce</th><th class="num">Punkty</th><th class="num">🥇</th><th class="num">Podia</th><th class="hide-sm">Cykle</th></tr></thead>
      <tbody>${rows.map((x) => `<tr><td><b>${seasonLabel(x.season)}</b></td><td class="num muted">${ageIn(a, x.season) ?? '–'}</td>
        <td class="num">${x.rank ? (x.rank <= 3 ? `<span class="medal m${x.rank}">${x.rank}</span>` : `${x.rank}.`) : '–'}</td><td class="pts">${x.points || '–'}</td>
        <td class="num">${x.podiums?.[0] || ''}</td><td class="num">${x.podiums ? x.podiums[0] + x.podiums[1] + x.podiums[2] || '' : ''}</td>
        <td class="hide-sm">${Object.entries(x.tours || {}).filter(([, v]) => v[0]).map(([k, v]) => `<span class="tourchip ${v[0] === 1 ? 'tc-gold' : v[0] <= 3 ? 'tc-pod' : v[0] <= 10 ? 'tc-top' : ''}" title="${esc(TOUR_NAME[k] || k)}">${esc(TOUR_SHORT[k] || TOUR_NAME[k] || k)} <b>${v[0]}.</b></span>`).join('')}</td></tr>`).join('')}</tbody>
    </table></div></div>`;
}

function analysis(pr, a) {
  const st = careerStats(pr);
  const ss = pr.seasons.filter((x) => x.points);
  if (!ss.length) return '';
  const last = ss[ss.length - 1];
  const prev = ss[ss.length - 2];
  const last3 = ss.slice(-3);
  const avg3 = last3.reduce((t, x) => t + x.points, 0) / last3.length;
  const trend = prev ? Math.round(((last.points - prev.points) / Math.max(1, prev.points)) * 100) : null;
  const peakAge = st.best ? ageIn(a, st.best.season) : null;
  const lines = [
    st.best && `Najlepszy sezon: <b>${seasonLabel(st.best.season)}</b> — ${st.best.points} pkt, ${st.best.rank}. miejsce${peakAge != null ? ` (w wieku ${peakAge} lat)` : ''}.`,
    trend != null && `Ostatni sezon (${seasonLabel(last.season)}) względem poprzedniego: <b class="${trend >= 0 ? 'up' : 'down'}">${trend >= 0 ? '+' : ''}${trend}%</b> punktów (${prev.points} → ${last.points}).`,
    `Średnio z ostatnich ${last3.length} ${pl(last3.length, 'sezonu', 'sezonów', 'sezonów')}: <b>${Math.round(avg3)} pkt</b> na sezon.`,
    st.wc.starts ? `Skuteczność w PŚ: podium w <b>${(st.podRate * 100).toFixed(1).replace('.', ',')}%</b> startów, zwycięstwo w <b>${(st.winRate * 100).toFixed(1).replace('.', ',')}%</b>.` : '',
    `W PŚ punktował(a) w <b>${st.seasons}</b> ${pl(st.seasons, 'sezonie', 'sezonach', 'sezonach')}${st.peak ? `, najwyżej na <b>${st.peak.rank}. miejscu</b> (${seasonLabel(st.peak.season)})` : ''}.`,
  ].filter(Boolean);
  return `<div class="section card"><h3>Analiza</h3><ul class="prof-an">${lines.map((l) => `<li>${l}</li>`).join('')}</ul></div>`;
}

function compareBlock(pr, a) {
  const otherId = ui.cmp?.[a.id];
  const other = otherId && byId[otherId];
  if (other && hasProfile(otherId) && profiles[otherId] === undefined) loadProfile(otherId);
  const op = other && profiles[otherId];
  const byAge = ui.cmpAge;
  const opts = [...profIndex].filter((x) => x !== a.id && byId[x]).map((x) => byId[x])
    .sort((p, q) => (p.gender === a.gender ? 0 : 1) - (q.gender === a.gender ? 0 : 1) || (q.wc || 0) - (p.wc || 0));
  let body = '<p class="muted small">Wybierz zawodnika, żeby porównać kariery i sezony.</p>';
  if (other && op) {
    const A = careerStats(pr); const O = careerStats(op);
    const nA = prettyName(a.name).last; const nO = prettyName(other.name).last;
    const row = (label, va, vo, better = 'high', fmt = (v) => v) => {
      const win = better === 'none' || va == null || vo == null || va === vo ? 0 : (better === 'high' ? va > vo : va < vo) ? 1 : 2;
      return `<tr><td class="${win === 1 ? 'cmp-win' : ''}">${va == null ? '–' : fmt(va)}</td><th>${label}</th><td class="${win === 2 ? 'cmp-win' : ''}">${vo == null ? '–' : fmt(vo)}</td></tr>`;
    };
    const pct = (v) => `${(v * 100).toFixed(1).replace('.', ',')}%`;
    const medals = (p) => careerStats(p).indMedals;
    const serie = (p, x, color) => ({ name: prettyName(x.name).last, color, data: p.seasons.map((s) => ({ x: byAge ? ageIn(x, s.season) : s.season, y: s.points, rank: s.rank })).filter((d) => d.x != null) });
    body = `<div class="cmp-head"><div>${ath(a.id, { photo: true, gender: false })}</div><span class="muted">vs</span><div>${ath(other.id, { photo: true, gender: false })}</div></div>
      <div class="tablewrap"><table class="cmp-tab"><tbody>
        ${row('Wiek', a.born ? Number(today().slice(0, 4)) - a.born : null, other.born ? Number(today().slice(0, 4)) - other.born : null, 'none')}
        ${row('Zwycięstwa PŚ', A.wc.wins, O.wc.wins)}
        ${row('Podia PŚ', A.wc.podiums, O.wc.podiums)}
        ${row('Starty w PŚ', A.wc.starts, O.wc.starts)}
        ${row('% podiów', A.podRate, O.podRate, 'high', pct)}
        ${row('% zwycięstw', A.winRate, O.winRate, 'high', pct)}
        ${row('Najlepsze miejsce w PŚ', A.peak?.rank ?? null, O.peak?.rank ?? null, 'low', (v) => `${v}.`)}
        ${row('Najlepszy sezon (pkt)', A.best?.points ?? null, O.best?.points ?? null)}
        ${row('Kryształowe Kule', A.globes.length, O.globes.length)}
        ${row('Turnieje Czterech Skoczni', A.tcs.length, O.tcs.length)}
        ${row('Medale IO / MŚ (ind.)', medals(pr), medals(op))}
        ${row(`PŚ ${seasonLabel(athSeason - 1)} (pkt)`, a.wc || 0, other.wc || 0)}
      </tbody></table></div>
      <div class="row" style="margin:.8rem 0 .3rem"><div class="legend"><span><i style="background:var(--accent)"></i>${esc(nA)}</span><span><i style="background:#f59e0b"></i>${esc(nO)}</span></div><span class="spacer"></span>
        <div class="seg sm"><button data-action="cmpAge" data-v="0" class="${byAge ? '' : 'on'}">wg sezonu</button><button data-action="cmpAge" data-v="1" class="${byAge ? 'on' : ''}">wg wieku</button></div></div>
      ${profChart([serie(pr, a, 'var(--accent)'), serie(op, other, '#f59e0b')], byAge)}`;
  } else if (other) body = `<div class="muted small">${icon('clock')} Wczytuję ${esc(prettyName(other.name).last)}…</div>`;
  return `<div class="section card"><div class="row"><h3>Porównaj z innym zawodnikiem</h3><span class="spacer"></span>
      <form data-form="cmp" class="cmp-form" autocomplete="off"><input type="hidden" name="id" value="${a.id}">
        <input id="cmp-q" name="q" list="cmp-list" placeholder="Wpisz nazwisko…" required><datalist id="cmp-list">${opts.map((x) => `<option value="${esc(skLabel(x))}"></option>`).join('')}</datalist>
        <button class="primary sm" type="submit">Porównaj</button><div class="formerr"></div></form></div>
    ${body}</div>`;
}

// ================================================================ kącik gier

// Kółko i krzyżyk skoczków (jak piłkarskie Tiki-Taka-Toe): wiersze – kraje, kolumny – osiągnięcia.
// Pole zajmuje się zawodnikiem, który pasuje do obu; zły strzał oddaje ruch. Gry między graczami ligi, w bazie ligi.
let profSummary = {};
const TTT_NATIONS = ['POL', 'AUT', 'NOR', 'SLO', 'GER', 'JPN', 'SUI', 'FIN', 'ITA', 'CZE', 'USA', 'CAN', 'RUS', 'FRA'];
const TTT_CATS = {
  win: ['🥇', 'Zwycięstwo w PŚ', (a, x) => x.w >= 1],
  pod: ['🏅', 'Podium w PŚ', (a, x) => x.p >= 1],
  w10: ['🔟', '10+ zwycięstw w PŚ', (a, x) => x.w >= 10],
  olymp: ['⭕', 'Medal igrzysk', (a, x) => x.og >= 1],
  wsc: ['🌍', 'Medal MŚ', (a, x) => x.ws >= 1],
  sfwc: ['✈️', 'Medal MŚ w lotach', (a, x) => x.sf >= 1],
  globe: ['🏆', 'Kryształowa Kula', (a, x) => x.gl >= 1],
  tcs: ['🦅', 'Wygrany TCS', (a, x) => x.tc >= 1],
  top10: ['🔝', 'Top 10 klasyfikacji PŚ', (a, x) => x.b != null && x.b <= 10],
  k1000: ['💯', '1000+ pkt w sezonie PŚ', (a, x) => x.mx >= 1000],
  pts25: ['📈', '300+ pkt w PŚ 2025/26', (a) => (a.wc || 0) >= 300],
  young: ['🐣', 'Rocznik 2002 lub młodszy', (a) => a.born >= 2002],
  old: ['🧓', 'Rocznik 1995 lub starszy', (a) => a.born && a.born <= 1995],
  women: ['👩', 'Kobieta', (a) => a.gender === 'W'],
  vet: ['📅', '10+ sezonów z punktami PŚ', (a, x) => x.ss >= 10],
  ss15: ['🗓️', '15+ sezonów z punktami PŚ', (a, x) => x.ss >= 15],
  goldO: ['🟡', 'Złoto igrzysk (ind.)', (a, x) => x.ow >= 1],
  goldW: ['🌟', 'Złoto MŚ (ind.)', (a, x) => x.ww >= 1],
  w30: ['👑', '30+ zwycięstw w PŚ', (a, x) => x.w >= 30],
  p50: ['🎖️', '50+ podiów w PŚ', (a, x) => x.p >= 50],
  retired: ['🏁', 'Zakończył(a) karierę', (a) => !!a.retired],
  active: ['🔥', 'Wciąż skacze w PŚ', (a) => !a.retired],
  born80: ['📼', 'Rocznik 1980 lub starszy', (a) => a.born && a.born <= 1980],
  pre2000: ['📺', 'Punktował(a) w PŚ przed 2000', (a, x) => x.f && x.f < 2000],
  flying: ['🛩️', 'Kula w lotach (od 2010)', (a, x) => x.fl >= 1],
};
const tttPool = () => Object.keys(profSummary).map((id) => byId[id]).filter(Boolean);
// dawne państwa liczą się jak dzisiejsze (Weissflog z NRD = Niemcy itd.)
const NATION_NOW = { GDR: 'GER', FRG: 'GER', TCH: 'CZE', URS: 'RUS', YUG: 'SLO' };
const tttFits = (a, row, col) => !!a && (NATION_NOW[a.nation] || a.nation) === row && TTT_CATS[col][2](a, profSummary[a.id] || {});
const tttAnswers = (row, col) => tttPool().filter((a) => tttFits(a, row, col));

// Losowanie planszy – każde pole musi mieć co najmniej 2 poprawne odpowiedzi
function tttGrid(seed) {
  let n = skHash(seed);
  const rnd = () => { n = Math.imul(n ^ (n >>> 15), 2246822507) >>> 0; n = (n ^ (n >>> 13)) >>> 0; return n / 4294967296; };
  const shuffle = (arr) => arr.map((x) => [rnd(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  for (let i = 0; i < 800; i++) {
    const rows = shuffle(TTT_NATIONS).slice(0, 3);
    const cols = shuffle(Object.keys(TTT_CATS)).slice(0, 3);
    if (rows.every((r) => cols.every((c) => tttAnswers(r, c).length >= 2))) return { rows, cols };
  }
  return { rows: ['POL', 'AUT', 'NOR'], cols: ['pod', 'win', 'wsc'] };
}
const TTT_LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const tttWinner = (cells) => { for (const l of TTT_LINES) { const [a, b, c] = l.map((i) => cells[i]?.p); if (a && a === b && b === c) return { p: a, line: l }; } return null; };
const myGameTurns = () => { const m = me(); return m ? Object.values(state.games || {}).filter((g) => g.status === 'play' && g[g.turn] === m.id).length : 0; };
const tttMark = (p) => `<span class="ttt-mark ${p}">${p === 'x' ? '✕' : '◯'}</span>`;
const catHead = (c) => `<span class="ttt-ico">${TTT_CATS[c][0]}</span><span>${esc(TTT_CATS[c][1])}</span>`;
const natHead = (n) => `${flag(n)}<span>${esc(countryName(n))}</span>`;

// Gra z komputerem – tylko w tej przeglądarce (nie zapisuje się w bazie ligi)
const CPU_LEVELS = { easy: ['Łatwy', 0.5], mid: ['Średni', 0.75], hard: ['Trudny', 0.93] };
const SOLO_KEY = 'ttt-solo';
const soloGame = () => LS.get(SOLO_KEY, null);
const getGame = (id) => (id === 'solo' ? soloGame() : state.games?.[id]);
const meId = () => me()?.id || 'guest';
const gName = (g, pid) => (pid === 'cpu' ? `Komputer · ${CPU_LEVELS[g.level]?.[0] || ''}` : pid === 'guest' ? 'Ty' : P(pid) ? tname(P(pid)) : pid ? '?' : 'czeka…');
const gAvatar = (g, pid) => (pid === 'cpu' ? '<span class="avatar sm cpu">🤖</span>' : avatar(P(pid) || { name: pid === 'guest' ? 'Ty' : '?', color: '#64748b' }, 'sm'));
const LOBBY_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const lobbyCode = () => Array.from({ length: 6 }, () => LOBBY_CHARS[Math.floor(Math.random() * LOBBY_CHARS.length)]).join('');

function gry() {
  const m = me();
  const games = Object.values(state.games || {}).sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
  const mine = m ? games.filter((g) => g.x === m.id || g.o === m.id) : [];
  const lobbies = mine.filter((g) => g.status === 'lobby');
  const turn = mine.filter((g) => g.status === 'play' && g[g.turn] === m?.id);
  const wait = mine.filter((g) => g.status === 'play' && g[g.turn] !== m?.id);
  const done = mine.filter((g) => g.status === 'done').slice(0, 12);
  const solo = soloGame();
  const score = Object.fromEntries(state.participants.map((p) => [p.id, { w: 0, d: 0, l: 0 }]));
  for (const g of games.filter((x) => x.status === 'done')) {
    if (g.winner === 'draw') { score[g.x] && score[g.x].d++; score[g.o] && score[g.o].d++; } else {
      const w = g[g.winner]; const l = g[g.winner === 'x' ? 'o' : 'x'];
      if (score[w]) score[w].w++; if (score[l]) score[l].l++;
    }
  }
  const row = (g) => {
    const oppId = m && g.x === m.id ? g.o : g.x;
    const vs = m ? `z ${esc(gName(g, oppId))}` : `${esc(gName(g, g.x))} vs ${esc(gName(g, g.o))}`;
    const res = g.status === 'lobby' ? `<span class="tag acc">kod ${esc(g.code)}</span>`
      : g.status === 'done' ? (g.winner === 'draw' ? '<span class="tag">remis</span>' : `<span class="tag ${m && g[g.winner] === m.id ? 'good' : m ? 'bad' : ''}">${m ? (g[g.winner] === m.id ? 'wygrana' : 'porażka') : `wygrał(a) ${esc(gName(g, g[g.winner]))}`}</span>`)
        : g[g.turn] === m?.id ? '<span class="tag acc">Twój ruch</span>' : '<span class="tag muted">czeka na ruch rywala</span>';
    return `<a class="game-row" href="#gra/${g.id}">${gAvatar(g, oppId)}<span class="grow"><b>Kółko i krzyżyk</b> ${g.status === 'lobby' ? 'czeka na drugiego gracza' : vs}<span class="muted xs"> · ${g.cells.filter(Boolean).length}/9 pól</span></span>${res}${icon('chevron')}</a>`;
  };
  return `<div class="page-head"><div><h1>Kącik gier</h1><div class="sub">Zagraj ze znajomym (kod zaproszenia) albo z komputerem</div></div></div>
    <div class="card game-hero">
      <div class="gh-text"><div class="eyebrow">Gra 1</div><h2>Kółko i krzyżyk skoczków</h2>
        <p>Jak piłkarskie Tiki-Taka-Toe. Wiersze to kraje, kolumny — osiągnięcia. Zajmujesz pole, podając zawodnika, który pasuje do obu
        (np. <b>Polska × Medal igrzysk</b>). Każdy zawodnik raz na grę. Zła odpowiedź = ruch przeciwnika. Wygrywa trzy w linii.</p>
        <p class="muted small">Baza: ${Object.keys(profSummary).length} zawodników i zawodniczek — wszyscy, którzy punktowali w PŚ od sezonu 1979/80, razem z legendami i emerytami.</p></div>
      <div class="gh-modes">
        <div class="gh-mode"><b>${icon('team')}Ze znajomym</b>
          ${m ? `<button class="primary" data-action="tttLobby">${icon('plus')}Utwórz grę i dostań kod</button>
            <form data-form="joinGame" class="joingame" autocomplete="off"><input name="code" placeholder="Kod zaproszenia" maxlength="6" required>
              <button type="submit">Dołącz</button><div class="formerr"></div></form>`
            : '<p class="muted small">Gra ze znajomym – po zalogowaniu na konto gracza.</p>'}</div>
        <div class="gh-mode"><b>🤖 Z komputerem</b>
          <div class="seg">${Object.entries(CPU_LEVELS).map(([k, [l]]) => `<button data-action="tttSolo" data-v="${k}">${l}</button>`).join('')}</div>
          ${solo && solo.status === 'play' ? '<a class="small" href="#gra/solo">Wróć do rozpoczętej gry ›</a>' : ''}</div>
      </div>
    </div>
    ${skokHero()}
    ${lobbies.length ? `<div class="section"><div class="row"><h2>Twoje zaproszenia</h2></div><div class="card pad0 game-list">${lobbies.map(row).join('')}</div></div>` : ''}
    ${turn.length ? `<div class="section"><div class="row"><h2>Twój ruch</h2><span class="tag acc">${turn.length}</span></div><div class="card pad0 game-list">${turn.map(row).join('')}</div></div>` : ''}
    ${wait.length ? `<div class="section"><div class="row"><h2>Czekasz na rywala</h2></div><div class="card pad0 game-list">${wait.map(row).join('')}</div></div>` : ''}
    ${done.length ? `<div class="section"><div class="row"><h2>Twoje zakończone gry</h2></div><div class="card pad0 game-list">${done.map(row).join('')}</div></div>` : ''}
    ${games.some((g) => g.status === 'done') ? `<div class="section card pad0"><div class="card-head"><h3>Tabela kółka i krzyżyka</h3></div><div class="tablewrap"><table>
      <thead><tr><th>Gracz</th><th class="num">Wygrane</th><th class="num">Remisy</th><th class="num">Porażki</th></tr></thead>
      <tbody>${state.participants.map((p) => ({ p, ...score[p.id] })).filter((r) => r.w + r.d + r.l).sort((a, b) => b.w - a.w || a.l - b.l)
        .map((r) => `<tr class="${r.p.id === m?.id ? 'mine' : ''}"><td>${owner(r.p.id)}</td><td class="pts">${r.w}</td><td class="num">${r.d}</td><td class="num">${r.l}</td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
}

// ================================================================ skok dnia (Deluxe Ski Jump 2)

// Jedna próba dziennie na skoczni dnia w oryginalnym DSJ2 (emulator DOS). Wynik odczytujemy z ekranu gry.
// state.dsj[dzień][pid] = { st: start próby, d: odległość, p: punkty, k: punkt K }
const DSJ_EPOCH = '2026-11-28';
// od 29.11.2026 losujemy z obu stron listy (32 skocznie), wcześniej tylko z pierwszej
const dsjHill = (day = skDay()) => skPick('dsj', (d) => DSJ_HILLS.filter((h) => !h.page || d >= '2026-11-29'), (h) => h.k, 8, day);
const dsjMine = () => { const m = me(); return m ? state.dsj?.[skDay()]?.[m.id] : null; };
const dsjFmt = (r) => `${r.d.toFixed(1)} m · ${r.p.toFixed(1)} pkt`;
const dsjDayRows = (day) => Object.entries(state.dsj?.[day] || {}).filter(([pid, r]) => P(pid) && r.d != null)
  .map(([pid, r]) => ({ pid, ...r })).sort((a, b) => b.p - a.p || b.d - a.d);

// Telefony i tablety (bez myszy) – gra nie do przejścia palcem
const dsjDesktop = () => matchMedia('(any-pointer: fine)').matches && matchMedia('(any-hover: hover)').matches;

function skokHero() {
  const h = dsjHill();
  const r = dsjMine();
  return `<div class="card game-hero dsj-hero">
    <div class="gh-text"><div class="eyebrow">Gra 2 · codziennie</div><h2>Skok dnia — Deluxe Ski Jump 2</h2>
      <p>Oryginalne DSJ2 Jussiego Koskeli w przeglądarce. Każdego dnia inna skocznia, <b>jeden skok na osobę</b>. Wynik trafia do tabeli dnia i rankingu sezonu.</p></div>
    <div class="gh-modes"><div class="gh-mode"><b>Dziś: ${esc(h.name)} K${h.k}</b>
      ${r?.d != null ? `<p class="small">Twój skok: <b>${dsjFmt(r)}</b></p>` : r?.st ? '<p class="small muted">Próba przerwana</p>' : ''}
      <a class="primary btn" href="#skok">${icon('game')}${r?.d != null || r?.st || !dsjDesktop() ? 'Tabela dnia' : 'Oddaj skok'}</a>
      ${!dsjDesktop() && !(r?.d != null || r?.st) ? '<p class="muted xs">Skakać można tylko na komputerze z myszką.</p>' : ''}</div></div>
  </div>`;
}

function skokView() {
  const m = me();
  const day = skDay();
  const h = dsjHill();
  const r = dsjMine();
  const rows = dsjDayRows(day);
  const back = `<a class="back" href="#gry">${icon('back')}Kącik gier</a>`;
  const season = {};
  for (const [d, byP] of Object.entries(state.dsj || {})) {
    if (d < DSJ_EPOCH) continue;
    const top = dsjDayRows(d)[0];
    for (const [pid, x] of Object.entries(byP)) {
      if (!P(pid) || x.d == null) continue;
      const s = (season[pid] = season[pid] || { pid, p: 0, n: 0, w: 0, best: 0 });
      s.p += x.p; s.n++; s.best = Math.max(s.best, x.d); if (top?.pid === pid) s.w++;
    }
  }
  const sRows = Object.values(season).sort((a, b) => b.p - a.p);
  const mineBox = !m ? '<p class="muted">Skok dnia – po zalogowaniu na konto gracza.</p>'
    : r?.d != null ? `<div class="dsj-res"><span class="muted small">Twój skok dnia</span><b>${r.d.toFixed(1)} m</b><span>${r.p.toFixed(1)} pkt · ${rows.findIndex((x) => x.pid === m.id) + 1}. miejsce</span></div>`
      : r?.st ? `<div class="dsj-res bad"><b>Próba przerwana</b><span class="small">Skocznia dnia została wczytana, ale skok nie został ukończony. Kolejna szansa jutro.</span></div>`
        : !dsjDesktop() ? `<div class="dsj-res bad"><b>Tylko na komputerze</b><span class="small">DSJ2 steruje się myszką — Skok dnia odpalisz na komputerze. Tu możesz zobaczyć tabelę.</span></div>`
          : `<button class="primary big" data-action="dsjPlay">${icon('game')}Skacz!</button>`;
  return back + `<div class="page-head"><div><h1>Skok dnia</h1><div class="sub">Deluxe Ski Jump 2 · jedna próba dziennie</div></div></div>
    <div class="card dsj-today">
      <div class="dsj-hill"><span class="eyebrow">Skocznia dnia</span><b>${esc(h.name)}</b><span class="dsj-k">K${h.k}</span></div>
      ${mineBox}
    </div>
    ${m && !r && dsjDesktop() ? `<div class="card dsj-help"><h3>${icon('info')}Jak oddać skok</h3><ol>
      <li>Kliknij <b>Skacz!</b> — gra uruchomi się w oknie i sama wczyta skocznię <b>${esc(h.name)} (K${h.k})</b>.</li>
      <li><b>Masz jedną próbę</b> — liczy się pierwszy skok. Zamknięcie okna w trakcie = próba przerwana.</li>
      <li>Sterowanie myszą jak w DSJ2: klik — start z belki, klik — wybicie, ruch myszy — lot, klik — lądowanie (oba przyciski — telemark).</li>
      <li>Po skoku wynik zapisze się sam, a gra zamknie się po kilku sekundach.</li></ol></div>` : ''}
    <div class="section card pad0"><div class="card-head"><h3>Tabela dnia · ${esc(h.name)} K${h.k}</h3></div>
      ${rows.length ? `<div class="tablewrap"><table><thead><tr><th class="num">#</th><th>Gracz</th><th class="num">Odległość</th><th class="num">Punkty</th></tr></thead>
      <tbody>${rows.map((x, i) => `<tr class="${x.pid === m?.id ? 'mine' : ''}"><td class="num">${i + 1}</td><td>${owner(x.pid)}</td><td class="num">${x.d.toFixed(1)} m</td><td class="pts">${x.p.toFixed(1)}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="empty small">Nikt jeszcze dziś nie skakał.</div>'}</div>
    ${sRows.length ? `<div class="section card pad0"><div class="card-head"><h3>Ranking sezonu</h3><span class="muted small">suma punktów ze wszystkich skoków dnia</span></div><div class="tablewrap"><table>
      <thead><tr><th class="num">#</th><th>Gracz</th><th class="num">Punkty</th><th class="num">Skoki</th><th class="num">Wygrane dni</th><th class="num">Najdłuższy</th></tr></thead>
      <tbody>${sRows.map((x, i) => `<tr class="${x.pid === m?.id ? 'mine' : ''}"><td class="num">${i + 1}</td><td>${owner(x.pid)}</td><td class="pts">${x.p.toFixed(1)}</td><td class="num">${x.n}</td><td class="num">${x.w}</td><td class="num">${x.best.toFixed(1)} m</td></tr>`).join('')}</tbody></table></div></div>` : ''}
    <p class="muted xs dsj-credit">Deluxe Ski Jump 2 © Jussi Koskela (Mediamond) — uruchamiane za zgodą autora w emulatorze js-dos. Wynik odczytywany z ekranu gry.</p>`;
}

// Okno z grą leży poza #root, więc odświeżanie widoku go nie kasuje
let dsjRun = null;
function dsjClose() {
  dsjRun?.game?.stop();
  dsjRun?.el.remove();
  dsjRun = null;
  document.body.classList.remove('sk-lock');
  render();
}
async function dsjPlay() {
  const m = me();
  if (!m || dsjRun || dsjMine() || !dsjDesktop()) return;
  const day = skDay();
  const h = dsjHill(day);
  const el = document.createElement('div');
  el.className = 'dsjov';
  el.innerHTML = `<div class="dsjbar"><b>Skok dnia: ${esc(h.name)} K${h.k}</b><span class="dsjmsg">Ładowanie gry…</span>
    <button class="ghost" data-dsj="close" aria-label="Zamknij">${icon('x')}</button></div>
    <div class="dsjscreen"><div class="dsjcanvas"><canvas width="320" height="200"></canvas><div class="dsjblock"><span>Wczytuję skocznię dnia…</span></div></div></div>`;
  document.body.appendChild(el);
  document.body.classList.add('sk-lock');
  const msg = (t, cls = '') => { const s = el.querySelector('.dsjmsg'); s.textContent = t; s.className = `dsjmsg ${cls}`; };
  const run = (dsjRun = { el, k: null, started: false, done: false, last: null });
  el.querySelector('[data-dsj=close]').onclick = () => {
    if (run.started && !run.done && !confirm('Skok nie został ukończony — próba przepadnie. Zamknąć?')) return;
    dsjClose();
  };
  const store1 = (fields) => save((s) => {
    s.dsj = s.dsj || {};
    const d = (s.dsj[day] = s.dsj[day] || {});
    const cur = d[m.id] || {};
    if (cur.d != null) return s; // wynik już zapisany (np. z innej karty)
    d[m.id] = { ...cur, ...fields };
    return s;
  });
  const onFrame = (px) => {
    if (run.done) return;
    const k = readHillK(px);
    if (k != null && k !== run.k) {
      run.k = k;
      if (k === h.k && !run.started) {
        run.started = true;
        msg('Skocznia dnia wczytana — liczy się ten skok!', 'acc');
        if (!dsjMine()) store1({ st: new Date().toISOString() });
      } else if (k !== h.k) msg(`To nie skocznia dnia (K${k}) — ten skok się nie liczy. Wybierz ${h.name} K${h.k}.`, 'bad');
    }
    const res = readResult(px);
    const key = res && res.pts != null ? `${res.dist}|${res.pts}` : null;
    if (key && key === run.last && run.started && run.k === h.k) {
      run.done = true;
      msg(`Zapisano: ${res.dist.toFixed(1)} m · ${res.pts.toFixed(1)} pkt — gra zamknie się za chwilę`, 'good');
      store1({ d: res.dist, p: res.pts, k: h.k, t: new Date().toISOString() });
      setTimeout(() => { if (dsjRun === run) dsjClose(); }, 4000);
    }
    run.last = key;
  };
  const block = el.querySelector('.dsjblock');
  try {
    run.game = await startDsj(el.querySelector('canvas'), onFrame);
    if (dsjRun !== run) { run.game.stop(); return; }
    msg('Wczytuję skocznię dnia…');
    try {
      await autoHill(run.game, h);
    } catch (e) {
      if (dsjRun !== run) return;
      msg(`Nie udało się samo (${e.message}) — wybierz w grze: Trening → ${h.name} K${h.k}`, 'bad');
    }
    // po wczytaniu skoczni oddajemy grę graczowi
    if (dsjRun === run) block.remove();
  } catch (e) { msg('Błąd: ' + (e.message || e), 'bad'); }
}

function graView(id) {
  const g = getGame(id);
  const back = `<a class="back" href="#gry">${icon('back')}Kącik gier</a>`;
  if (!g) return back + `<div class="card empty">${icon('info')}<b>Nie ma takiej gry</b>${id === 'solo' ? 'Zacznij grę z komputerem w Kąciku gier.' : ''}</div>`;
  const solo = id === 'solo';
  const myP = g.x === meId() ? 'x' : g.o === meId() ? 'o' : null;
  // cudze gry są prywatne (poczekalnię z kodem widać, żeby dało się dołączyć)
  if (!solo && !myP && g.status !== 'lobby' && !isAdmin()) return back + `<div class="card empty">${icon('lock')}<b>To nie Twoja gra</b>Widzisz tylko gry, w których bierzesz udział.</div>`;
  if (g.status === 'lobby') {
    return back + `<div class="card lobby-card"><div class="eyebrow">Kod zaproszenia</div><div class="lobby-code">${esc(g.code)}</div>
      <p>Wyślij ten kod znajomemu z ligi. Gdy wpisze go w <b>Kąciku gier → Dołącz</b>, gra ruszy (kto zaczyna — losujemy).</p>
      <div class="row" style="justify-content:center;gap:.5rem"><button class="primary" data-action="copyCode" data-v="${esc(g.code)}">${icon('copy')}Kopiuj kod</button>
      ${myP ? `<button class="danger ghost" data-action="tttCancel" data-g="${id}">Anuluj</button>` : ''}</div>
      <p class="muted small">${icon('clock')} Czekamy na drugiego gracza…</p></div>`;
  }
  const myTurn = g.status === 'play' && myP === g.turn;
  const win = tttWinner(g.cells);
  const used = new Set(g.cells.filter(Boolean).map((c) => c.a));
  const sel = ui.tttCell?.[id];
  const player = (p) => `<div class="ttt-player ${g.status === 'play' && g.turn === p ? 'on' : ''} ${g.winner === p ? 'won' : ''}">${tttMark(p)}${gAvatar(g, g[p])}<b>${esc(gName(g, g[p]))}</b>${myP === p ? '<span class="tag acc">Ty</span>' : ''}</div>`;
  const status = g.status === 'done'
    ? (g.winner === 'draw' ? 'Remis' : `Wygrywa ${esc(gName(g, g[g.winner]))} ${tttMark(g.winner)}`)
    : myTurn ? 'Twój ruch — wybierz pole' : g[g.turn] === 'cpu' ? 'Komputer myśli…' : `Ruch: ${esc(gName(g, g[g.turn]))}`;
  const cell = (i) => {
    const r = g.rows[Math.floor(i / 3)]; const c = g.cols[i % 3]; const v = g.cells[i];
    if (v) return `<div class="ttt-cell taken ${v.p} ${win?.line.includes(i) ? 'line' : ''}">${tttMark(v.p)}${portrait(byId[v.a] || { name: '?' })}<span class="ttt-name">${esc(prettyName(athInfo(v.a).name).last)}</span></div>`;
    if (!myTurn) return `<div class="ttt-cell empty ${g.status === 'done' ? 'over' : ''}">${g.status === 'done' ? `<span class="muted xs">${tttAnswers(r, c).filter((a) => !used.has(a.id)).length} możliwych</span>` : ''}</div>`;
    return `<button class="ttt-cell pick ${sel === i ? 'sel' : ''}" data-action="tttCell" data-g="${id}" data-i="${i}" title="${esc(countryName(r))} × ${esc(TTT_CATS[c][1])}">＋</button>`;
  };
  const log = (g.log || []).slice().reverse().slice(0, 14).map((e) => {
    const who = esc(gName(g, g[e.p]));
    const where = e.cell != null ? `${esc(countryName(g.rows[Math.floor(e.cell / 3)]))} × ${esc(TTT_CATS[g.cols[e.cell % 3]][1])}` : '';
    const ath = e.a ? esc(prettyName(athInfo(e.a).name).first + ' ' + prettyName(athInfo(e.a).name).last) : '';
    const txt = e.k === 'move' ? `${tttMark(e.p)} <b>${who}</b>: ${ath} ✓ <span class="muted">(${where})</span>`
      : e.k === 'miss' ? `${tttMark(e.p)} <b>${who}</b>: ${ath} ✗ <span class="muted">(${where}) — nie pasuje</span>`
        : e.k === 'pass' ? `${tttMark(e.p)} <b>${who}</b> pasuje` : e.k === 'resign' ? `${tttMark(e.p)} <b>${who}</b> poddaje się` : '';
    return `<li>${txt}</li>`;
  }).join('');
  const opts = tttPool().filter((a) => !used.has(a.id)).sort((a, b) => a.name.localeCompare(b.name));
  if (solo && g.status === 'play' && g[g.turn] === 'cpu') cpuSchedule();
  return back + `<div class="card ttt-top">${player('x')}<div class="ttt-status">${status}</div>${player('o')}</div>
    <div class="ttt-wrap">
      <div class="ttt-board">
        <div class="ttt-corner">${icon('team')}</div>
        ${g.cols.map((c) => `<div class="ttt-head col">${catHead(c)}</div>`).join('')}
        ${[0, 1, 2].map((r) => `<div class="ttt-head row">${natHead(g.rows[r])}</div>${[0, 1, 2].map((c) => cell(r * 3 + c)).join('')}`).join('')}
      </div>
      <div class="ttt-side">
        ${myTurn ? (sel != null ? `<div class="card ttt-ask"><div class="muted xs">Wybrane pole</div>
            <div class="ttt-q">${natHead(g.rows[Math.floor(sel / 3)])} <span class="muted">×</span> ${catHead(g.cols[sel % 3])}</div>
            <form data-form="tttMove" class="ttt-form" autocomplete="off"><input type="hidden" name="g" value="${id}"><input type="hidden" name="i" value="${sel}">
              <input id="ttt-q" name="q" list="ttt-list" placeholder="Wpisz nazwisko zawodnika…" required autofocus>
              <datalist id="ttt-list">${opts.map((a) => `<option value="${esc(skLabel(a))}"></option>`).join('')}</datalist>
              <button class="primary" type="submit">Zatwierdź</button><div class="formerr"></div></form>
            <p class="muted xs">Zła odpowiedź oddaje ruch przeciwnikowi.</p></div>`
          : '<div class="card ttt-ask muted small">Kliknij wolne pole (＋), żeby je zająć.</div>')
          + `<div class="row ttt-actions"><button class="sm" data-action="tttPass" data-g="${id}">Pas</button><button class="sm danger ghost" data-action="tttResign" data-g="${id}">Poddaj się</button></div>` : ''}
        ${g.status === 'done' ? `<div class="row ttt-actions">${solo ? `<button class="primary" data-action="tttSolo" data-v="${g.level}">${icon('plus')}Jeszcze raz</button>` : myP ? `<button class="primary" data-action="tttRematch" data-g="${id}">${icon('plus')}Rewanż</button>` : ''}</div>` : ''}
        <div class="card ttt-log"><h3>Przebieg</h3><ol>${log || '<li class="muted">Jeszcze nikt się nie ruszył.</li>'}</ol></div>
      </div>
    </div>
    ${g.status === 'done' ? `<div class="section card"><h3>Możliwe odpowiedzi</h3><div class="ttt-ans">${g.cells.map((v, i) => {
      const list = tttAnswers(g.rows[Math.floor(i / 3)], g.cols[i % 3]);
      return `<div><div class="muted xs">${esc(countryName(g.rows[Math.floor(i / 3)]))} × ${esc(TTT_CATS[g.cols[i % 3]][1])}</div>${list.map((a) => esc(prettyName(a.name).last)).join(', ')}</div>`;
    }).join('')}</div></div>` : ''}`;
}

// Zapis ruchów: gra w lidze – transakcja w bazie z kontrolą kolejki; gra z komputerem – w przeglądarce
async function tttUpdate(id, fn) {
  if (id === 'solo') {
    const g = soloGame();
    try {
      if (!g || g.status !== 'play') fail('Ta gra już się skończyła');
      fn(g, g.x === meId() ? 'x' : 'o');
    } catch (e) { toast(e.message, 'err'); return false; }
    g.updated = new Date().toISOString();
    LS.set(SOLO_KEY, g);
    render();
    return true;
  }
  const m = me();
  return save((s) => {
    const g = s.games?.[id];
    if (!g || g.status !== 'play') fail('Ta gra już się skończyła');
    const p = g.x === m?.id ? 'x' : g.o === m?.id ? 'o' : null;
    if (!p) fail('To nie Twoja gra');
    fn(g, p);
    g.updated = new Date().toISOString();
    return s;
  });
}
function tttNextTurn(g) {
  const w = tttWinner(g.cells);
  if (w) { g.status = 'done'; g.winner = w.p; return; }
  if (g.cells.every(Boolean) || (g.passes || 0) >= 4) { g.status = 'done'; g.winner = 'draw'; return; }
  g.turn = g.turn === 'x' ? 'o' : 'x';
}
const tttBlank = (id, x, o) => {
  const { rows, cols } = tttGrid(`${id}|${Date.now()}|${Math.random()}`);
  return { id, type: 'ttt', x, o, rows, cols, cells: Array(9).fill(null), turn: 'x', status: 'play', winner: null, passes: 0, log: [],
    created: new Date().toISOString(), updated: new Date().toISOString() };
};
function tttPrune(s) {
  s.games = s.games || {};
  // trzymamy 40 ostatnich zakończonych gier; porzucone zaproszenia znikają po 3 dniach
  const old = Object.values(s.games).filter((g) => g.status === 'done').sort((p, q) => (q.updated || '').localeCompare(p.updated || '')).slice(40);
  for (const g of old) delete s.games[g.id];
  for (const g of Object.values(s.games)) if (g.status === 'lobby' && Date.now() - new Date(g.created) > 3 * 864e5) delete s.games[g.id];
}
// rewanż – od razu gra (obaj już grali); nowa gra ze znajomym – poczekalnia z kodem
function tttNew(s, a, b) {
  tttPrune(s);
  const id = randomId(8);
  const [x, o] = Math.random() < 0.5 ? [a, b] : [b, a];
  s.games[id] = tttBlank(id, x, o);
  return id;
}
function tttNewLobby(s, host) {
  tttPrune(s);
  const id = randomId(8);
  const taken = new Set(Object.values(s.games).map((g) => g.code));
  let code; do { code = lobbyCode(); } while (taken.has(code));
  s.games[id] = { ...tttBlank(id, host, null), status: 'lobby', code };
  return id;
}

// Komputer: wygrywa, gdy może; blokuje; inaczej środek / narożnik. Poziom = szansa trafnej odpowiedzi.
let cpuTimer = null;
function cpuSchedule() {
  if (cpuTimer) return;
  cpuTimer = setTimeout(() => {
    cpuTimer = null;
    const g = soloGame();
    if (!g || g.status !== 'play' || g[g.turn] !== 'cpu') return;
    const p = g.turn; const op = p === 'x' ? 'o' : 'x';
    const used = new Set(g.cells.filter(Boolean).map((c) => c.a));
    const free = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((i) => !g.cells[i]);
    const answers = (i) => tttAnswers(g.rows[Math.floor(i / 3)], g.cols[i % 3]).filter((a) => !used.has(a.id));
    const playable = free.filter((i) => answers(i).length);
    const wins = (who) => playable.filter((i) => TTT_LINES.some((l) => l.includes(i) && l.every((k) => k === i || g.cells[k]?.p === who)));
    const acc = CPU_LEVELS[g.level]?.[1] ?? 0.75;
    let target = wins(p)[0] ?? (Math.random() < acc ? wins(op)[0] : undefined);
    if (target == null) target = [4, 0, 2, 6, 8].find((i) => playable.includes(i) && Math.random() < acc) ?? playable[Math.floor(Math.random() * playable.length)];
    if (target == null) { g.passes = (g.passes || 0) + 1; g.log.push({ k: 'pass', p }); tttNextTurn(g); }
    else if (Math.random() < acc) {
      const pick = answers(target)[Math.floor(Math.random() * answers(target).length)];
      g.cells[target] = { p, a: pick.id }; g.passes = 0; g.log.push({ k: 'move', p, cell: target, a: pick.id }); tttNextTurn(g);
    } else {
      const wrong = tttPool().filter((a) => !used.has(a.id) && !tttFits(a, g.rows[Math.floor(target / 3)], g.cols[target % 3]));
      const w = wrong[Math.floor(Math.random() * wrong.length)];
      g.log.push({ k: 'miss', p, cell: target, a: w?.id }); tttNextTurn(g);
    }
    g.updated = new Date().toISOString();
    LS.set(SOLO_KEY, g);
    render();
  }, 1100);
}

// ================================================================ zasady

// ================================================================ skokdle (codzienna zagadka)

const SK_A_MAX = 8;
const SK_H_MAX = 6;
const SK_K_MAX = 10;
const skDay = () => today();
// FNV-1a – ten sam dzień daje tę samą zagadkę na każdym urządzeniu
function skHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const skNorm = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
// pula: punktujący w PŚ zeszłego sezonu (od 14.11.2026 także ci, którzy zakończyli karierę),
// od 19.11.2026 z kobiet tylko top 10 zeszłego sezonu + Polki. Zmiany zawsze od następnego dnia,
// żeby nie podmienić zagadki komuś w trakcie gry.
const skPool = (day = skDay()) => {
  let pool = athletes.filter((a) => a.wc > 0);
  if (day >= '2026-11-14') pool = [...pool, ...(standings?.previous?.retired || []).map((r) => byId[r.id]).filter(Boolean)];
  if (day >= '2026-11-19') pool = pool.filter((a) => a.gender === 'M' || (a.wcRank && a.wcRank <= 10) || a.nation === 'POL');
  return pool;
};
// skocznie: z kalendarza sezonu, od 19.11.2026 także znane skocznie spoza kalendarza (extra w hills.json)
const skHills = (day = skDay()) => Object.keys(hills).filter((k) => !hills[k].extra || day >= '2026-11-19').sort();
// SK_SEED: zmiana = reset Skokdle (nowe zagadki i czysty postęp u wszystkich)
const SK_SEED = 'v5';
// Od SK_EPOCH zagadki losujemy dzień po dniu bez powtórek: skoczek nie wraca przez 30 dni, skocznia przez 14
// (przy małej puli – przez tyle dni, ile się da). Ten sam wynik na każdym urządzeniu.
const SK_EPOCH = '2026-11-20';
const skNext = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
const skSeq = {};
function skPick(kind, poolFn, keyOf, window, day = skDay()) {
  const memo = `${kind}|${day}`;
  if (memo in skSeq) return skSeq[memo];
  const recent = [];
  let pick = null;
  for (let d = day < SK_EPOCH ? day : SK_EPOCH; d <= day; d = skNext(d)) {
    const pool = poolFn(d);
    if (!pool.length) continue;
    const block = new Set(recent.slice(-Math.min(window, pool.length - 1)));
    const order = pool.map((x) => [skHash(`${SK_SEED}|${d}|${kind}|${keyOf(x)}`), x]).sort((a, b) => a[0] - b[0]);
    pick = (order.find(([, x]) => !block.has(keyOf(x))) || order[0])[1];
    recent.push(keyOf(pick));
  }
  return (skSeq[memo] = pick);
}
const skTargetA = () => skPick('skoczek', skPool, (a) => a.id, 30);
const skTargetH = () => skPick('skocznia', skHills, (h) => h, 14);
// Konkurs dnia: jeden ze 150 znanych konkursów, bez powtórki przez 120 dni
const skTargetK = () => skPick('konkurs', () => histComps, (c) => c.id, 120);
const skLabel = (a) => { const n = prettyName(a.name); return `${n.first} ${n.last.toUpperCase()} · ${a.nation}${a.retired ? ' (emeryt)' : ''}`; };
const skKey = () => `skokdle-${SK_SEED}-${skDay()}`;
// Postęp dnia: zapisany na koncie gracza w bazie ligi (ga/gh = próby), kopia w przeglądarce.
// Bierzemy dłuższą listę prób – inna przeglądarka czy wyczyszczone dane nie dają nowych prób.
function skLoad() {
  const local = LS.get(skKey(), { a: [], h: [] });
  const m = me();
  const srv = m && state.skokdle?.[skDay()]?.[m.id];
  const pick = (a, b) => ((a || []).length >= (b || []).length ? a || [] : b || []);
  return { a: [...pick(srv?.ga, local.a)], h: [...pick(srv?.gh, local.h)], k: [...pick(srv?.gk, local.k)] };
}
function skSave(prog) {
  LS.set(skKey(), prog);
  const m = me();
  if (!m) return;
  const day = skDay();
  const tA = skTargetA();
  const tH = skTargetH();
  const tK = skTargetK();
  const res = (list, hit, max) => (list.includes(hit) ? list.indexOf(hit) + 1 : list.length >= max ? 'x' : undefined);
  save((s) => {
    s.skokdle = s.skokdle || {};
    // listy prób trzymamy tylko z dzisiaj – do rankingu wystarczy wynik (a/h)
    for (const [d, byP] of Object.entries(s.skokdle)) if (d !== day && byP[m.id]) { delete byP[m.id].ga; delete byP[m.id].gh; delete byP[m.id].gk; }
    const d = (s.skokdle[day] = s.skokdle[day] || {});
    const cur = d[m.id] || {};
    const next = { ...cur, ga: prog.a, gh: prog.h, gk: prog.k };
    const a = res(prog.a, tA?.id, SK_A_MAX);
    const h = res(prog.h, tH, SK_H_MAX);
    if (a !== undefined) next.a = a; else delete next.a;
    if (h !== undefined) next.h = h; else delete next.h;
    const k = res(prog.k, tK?.id, SK_K_MAX);
    if (k !== undefined) next.k = k; else delete next.k;
    d[m.id] = next;
    return s;
  });
}
function hillInfo(place) {
  const h = hills[place];
  if (h?.extra) return { nation: h.nation || '', type: h.type || '?' };
  const evs = calendar.events.filter((e) => e.place === place);
  const race = evs.flatMap((e) => e.races).find((r) => r.category !== 'QUA') || evs[0]?.races[0];
  return { nation: evs[0]?.nation || '', type: race ? hillShort(race.discipline) : '?' };
}

// porównanie cechy: ok / blisko / pudło + strzałka (↑ = szukany ma więcej)
function skCmp(g, t, close) {
  if (g == null || t == null) return { c: 'bad', arrow: '' };
  if (g === t) return { c: 'ok', arrow: '' };
  return { c: close(g, t) ? 'close' : 'bad', arrow: t > g ? '↑' : '↓' };
}
// wiek z rocznika (w roku dzisiejszej zagadki)
const skAge = (a) => (a?.born ? Number(skDay().slice(0, 4)) - a.born : null);
function skRow(g, t) {
  return [
    { c: g.gender === t.gender ? 'ok' : 'bad', v: g.gender === 'W' ? 'K' : 'M' },
    { c: !!g.retired === !!t.retired ? 'ok' : 'bad', v: g.retired ? 'emeryt' : 'aktywny' },
    { c: g.nation === t.nation ? 'ok' : 'bad', v: `${flag(g.nation)}${esc(g.nation)}` },
    { ...skCmp(skAge(g), skAge(t), (a, b) => Math.abs(a - b) <= 2), v: skAge(g) ?? '–' },
    { ...skCmp(g.wc, t.wc, (a, b) => Math.abs(a - b) <= Math.max(60, b * 0.15)), v: g.wc },
    { ...skCmp(g.wcRank, t.wcRank, (a, b) => Math.abs(a - b) <= 5), arrow: '', v: g.wcRank ? `${g.wcRank}.` : '–' },
  ];
}

function skokdleCard() {
  if (!athletes.length) return '';
  const prog = skLoad();
  const tab = ui.skTab || 'a';
  const tA = skTargetA();
  const tH = skTargetH();
  const doneA = prog.a.includes(tA?.id) || prog.a.length >= SK_A_MAX;
  const doneH = prog.h.includes(tH) || prog.h.length >= SK_H_MAX;
  const tK = skTargetK();
  const doneK = prog.k.includes(tK?.id) || prog.k.length >= SK_K_MAX;
  const solvers = state.skokdle?.[skDay()] || {};
  const solved = Object.entries(solvers).filter(([pid, v]) => P(pid) && (v.a || v.h || v.k));
  return `<div class="card skok">
    <div class="sk-head"><div><h2>🎯 Skokdle</h2><div class="muted">Codzienna zagadka · ${fmtLong(skDay())} · nowa o północy</div></div>
      <div class="seg">${[['a', 'Skoczek dnia', doneA], ['h', 'Skocznia dnia', doneH], ...(histComps.length ? [['k', 'Konkurs dnia', doneK]] : []), ['r', '🏆 Ranking', false]].map(([k, l, d]) =>
        `<button data-action="skTab" data-v="${k}" class="${tab === k ? 'on' : ''}">${l}${d ? ' ✓' : ''}</button>`).join('')}</div>
      <button class="sk-close" data-action="skToggle" title="Zamknij (Esc)" aria-label="Zamknij Skokdle">✕</button></div>
    ${tab === 'a' ? skAthlete(prog, tA, doneA) : tab === 'h' ? skHill(prog, tH, doneH) : tab === 'k' ? skComp(prog, tK, doneK) : skRanking()}
    ${solved.length ? `<div class="sk-solvers"><span class="muted xs">Dziś w lidze:</span>${solved.map(([pid, v]) => `<span class="chip">${avatar(P(pid), 'sm')}${esc(P(pid).name)}
      ${v.a ? `<b>🧑 ${v.a === 'x' ? '✗' : `${v.a}/${SK_A_MAX}`}</b>` : ''}${v.h ? `<b>🏔 ${v.h === 'x' ? '✗' : `${v.h}/${SK_H_MAX}`}</b>` : ''}${v.k ? `<b>🏆 ${v.k === 'x' ? '✗' : `${v.k}/${SK_K_MAX}`}</b>` : ''}</span>`).join('')}</div>` : ''}
  </div>`;
}

// Skokdle jako dymek w prawym dolnym rogu; po kliknięciu rozwija się panel z grą.
function skBubble() {
  if (!athletes.length || !me()) return '';
  // animacja tylko przy otwarciu – przy zwykłym odświeżeniu (zmiany w lidze) okno nie może migać
  const opening = ui.skAnim;
  ui.skAnim = false;
  if (ui.skOpen) return `<div class="skpanel ${opening ? 'opening' : ''}" role="dialog" aria-modal="true" aria-label="Skokdle"><div class="skwin">${skokdleCard()}</div></div>`;
  const prog = skLoad();
  const tA = skTargetA();
  const tH = skTargetH();
  const left = (prog.a.includes(tA?.id) || prog.a.length >= SK_A_MAX ? 0 : 1) + (prog.h.includes(tH) || prog.h.length >= SK_H_MAX ? 0 : 1)
    + (!histComps.length || prog.k.includes(skTargetK()?.id) || prog.k.length >= SK_K_MAX ? 0 : 1);
  return `<button class="skfab" data-action="skToggle" title="Skokdle — codzienna zagadka">🎯<span>Zagraj w codzienną grę</span>${left ? `<b class="skfab-n">${left}</b>` : '<b class="skfab-ok">✓</b>'}</button>`;
}

// Ranking Skokdle: punkty za szybkość (skoczek 8…1, skocznia 6…1, nieodgadnięte 0), seria dni z rzędu.
const skPts = (v, max) => (typeof v === 'number' ? max + 1 - v : 0);
function skRanking() {
  const all = state.skokdle || {};
  const days = Object.keys(all).sort();
  const rows = state.participants.map((p) => {
    const r = { p, pts: 0, a: 0, h: 0, k: 0, played: 0, tries: [], streak: 0, best: 0 };
    let run = 0;
    let prev = null;
    for (const d of days) {
      const v = all[d][p.id];
      if (!v || (!v.a && !v.h && !v.k)) continue;
      r.played++;
      if (typeof v.a === 'number') { r.a++; r.tries.push(v.a); }
      if (typeof v.h === 'number') { r.h++; r.tries.push(v.h); }
      if (typeof v.k === 'number') { r.k++; r.tries.push(v.k); }
      r.pts += skPts(v.a, SK_A_MAX) + skPts(v.h, SK_H_MAX) + skPts(v.k, SK_K_MAX);
      // seria: kolejne dni z co najmniej jedną odgadniętą zagadką
      const solved = typeof v.a === 'number' || typeof v.h === 'number' || typeof v.k === 'number';
      const next = prev && (new Date(d + 'T12:00:00') - new Date(prev + 'T12:00:00')) / 864e5 === 1;
      run = solved ? (next ? run + 1 : 1) : 0;
      if (solved) prev = d; else prev = null;
      r.best = Math.max(r.best, run);
    }
    // bieżąca seria liczy się tylko, jeśli trwa do dziś albo wczoraj
    const gap = prev ? Math.round((new Date(skDay() + 'T12:00:00') - new Date(prev + 'T12:00:00')) / 864e5) : 99;
    r.streak = gap <= 1 ? run : 0;
    r.avg = r.tries.length ? r.tries.reduce((t, x) => t + x, 0) / r.tries.length : null;
    return r;
  }).sort((a, b) => b.pts - a.pts || (a.avg ?? 99) - (b.avg ?? 99));
  if (!days.length) return '<div class="empty" style="padding:1.5rem">Jeszcze nikt nie zagrał. Zgadnij dzisiejszego skoczka, skocznię albo konkurs, żeby wskoczyć do rankingu!</div>';
  return `<p class="muted small" style="margin:.6rem 0">Punkty za szybkość: skoczek ${SK_A_MAX} pkt za trafienie w 1. próbie … 1 pkt w ${SK_A_MAX}., skocznia ${SK_H_MAX} … 1, konkurs ${SK_K_MAX} … 1. Seria = dni z rzędu z odgadniętą zagadką.</p>
    <div class="tablewrap"><table>
      <thead><tr><th class="num">#</th><th>Gracz</th><th class="num">Punkty</th><th class="num">🧑 Skoczkowie</th><th class="num">🏔 Skocznie</th><th class="num">🏆 Konkursy</th><th class="num hide-sm">Śr. prób</th><th class="num">🔥 Seria</th><th class="num hide-sm">Najdłuższa</th></tr></thead>
      <tbody>${rows.map((x, i) => `<tr class="${x.p.id === me()?.id ? 'mine' : ''}">
        <td class="rank">${x.pts && i < 3 ? `<span class="medal m${i + 1}">${i + 1}</span>` : i + 1}</td>
        <td>${owner(x.p.id)}<div class="muted xs">${esc(x.p.name)} · ${x.played} ${pl(x.played, 'dzień', 'dni', 'dni')} gry</div></td>
        <td class="pts">${x.pts}</td><td class="num">${x.a}</td><td class="num">${x.h}</td><td class="num">${x.k}</td>
        <td class="num hide-sm">${fmt1(x.avg)}</td><td class="num">${x.streak ? `<b>${x.streak}</b>` : '<span class="muted">0</span>'}</td><td class="num hide-sm">${x.best}</td></tr>`).join('')}</tbody>
    </table></div>`;
}

function skAthlete(prog, t, done) {
  if (!t) return '';
  const guesses = prog.a.map((id) => byId[id]).filter(Boolean);
  const won = prog.a.includes(t.id);
  const head = ['Zawodnik', 'Płeć', 'Status', 'Kraj', 'Wiek', `Pkt PŚ ${seasonLabel(athSeason - 1)}`, 'Miejsce PŚ'];
  return `<p class="muted small" style="margin:.6rem 0">Zgadnij zawodnika lub zawodniczkę z punktami w PŚ ${seasonLabel(athSeason - 1)} (także tych, którzy już zakończyli karierę). Po każdej próbie widzisz, co się zgadza:
      <span class="skc ok">trafione</span> <span class="skc close">blisko</span> <span class="skc bad">pudło</span>, ↑ szukany ma więcej (jest starszy / ma więcej punktów), ↓ mniej. Przy miejscu w PŚ: żółte = do 5 miejsc różnicy.</p>
    ${done ? `<div class="sk-done ${won ? 'win' : 'lose'}">${portrait(t, 'lg')}<div><div class="eyebrow">${won ? `Brawo! Zgadnięte w ${prog.a.length}/${SK_A_MAX}` : 'Tym razem się nie udało'}</div>
        <div class="sk-name">${esc(prettyName(t.name).first)} <b>${esc(prettyName(t.name).last)}</b></div>
        <div class="muted small">${flag(t.nation)} ${esc(t.nation)} · ${skAge(t) != null ? `${skAge(t)} ${pl(skAge(t), 'rok', 'lata', 'lat')}` : 'wiek ?'} · ${t.wc} pkt w PŚ ${seasonLabel(athSeason - 1)}${t.wcRank ? ` (${t.wcRank}.)` : ''}${t.retired ? ' · zakończył(a) karierę' : ''}</div></div>
        <button class="sm" data-action="skShare" data-v="a">${icon('upload')}Udostępnij wynik</button></div>`
      : `<form data-form="skokA" class="sk-form" autocomplete="off">
        <input id="sk-ga" name="g" list="sk-athletes" placeholder="Wpisz nazwisko skoczka/skoczkini…" required>
        <datalist id="sk-athletes">${skPool().map((a) => `<option value="${esc(skLabel(a))}"></option>`).join('')}</datalist>
        <button class="primary" type="submit">Zgadnij</button><span class="muted small">${SK_A_MAX - prog.a.length} prób</span><div class="formerr"></div></form>`}
    ${guesses.length ? `<div class="tablewrap"><table class="sk-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${guesses.slice().reverse().map((g) => `<tr><td>${ath(g.id, { photo: true, gender: false })}</td>${skRow(g, t).map((c) =>
        `<td><span class="skc ${c.c}">${c.v}${c.arrow ? ` <i>${c.arrow}</i>` : ''}</span></td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}`;
}

// Zdjęcie skoczni rysujemy na canvasie (bez adresu pliku, który zdradza nazwę skoczni – „otwórz obraz w nowej karcie”
// czy przytrzymanie na telefonie nic nie dają). Na canvas trafia już rozmyta, zmniejszona wersja, więc zapisany
// obrazek też jest rozmyty. Plik wskazuje tylko klucz w pamięci strony, nie nazwa w HTML.
const skFiles = new Map();
const skBitmaps = new Map();
const skFileKey = (file) => { const k = skHash(`${SK_SEED}|${file}`).toString(36); skFiles.set(k, file); return k; };
async function skLoadBitmap(file) {
  if (!skBitmaps.has(file)) {
    skBitmaps.set(file, fetch(`${DATA}/${file}`).then((r) => r.blob()).then((b) => createImageBitmap(b)).catch(() => { skBitmaps.delete(file); return null; }));
  }
  return skBitmaps.get(file);
}
function skPaint() {
  for (const cv of document.querySelectorAll('canvas.sk-photo')) {
    const file = skFiles.get(cv.dataset.f);
    if (!file) continue;
    skLoadBitmap(file).then((bmp) => {
      if (!bmp || !cv.isConnected) return;
      const blur = Number(cv.dataset.blur) || 0;
      const W = Math.min(bmp.width, 960);
      const H = Math.round(bmp.height * W / bmp.width);
      // im mocniejsze rozmycie, tym mniejsza kopia (przeskalowana w górę daje rozmycie także w zapisanym obrazku)
      const f = blur ? Math.max(2, blur * 1.6) : 1;
      const w = Math.max(8, Math.round(W / f));
      const h = Math.max(5, Math.round(H / f));
      const tmp = document.createElement('canvas');
      tmp.width = w; tmp.height = h;
      tmp.getContext('2d').drawImage(bmp, 0, 0, w, h);
      cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(tmp, 0, 0, W, H);
    });
  }
}

function skHill(prog, t, done) {
  if (!t) return '<p class="muted">Brak zdjęć skoczni.</p>';
  const h = hills[t];
  const info = hillInfo(t);
  const wrong = prog.h.filter((x) => x !== t).length;
  const won = prog.h.includes(t);
  const blur = done ? 0 : [22, 16, 11, 7, 4, 2][Math.min(wrong, 5)];
  const hints = [
    wrong >= 2 && `kraj: ${flag(info.nation)} ${esc(info.nation)}`,
    wrong >= 3 && `skocznia ${esc(info.type)}`,
    wrong >= 4 && `miejscowość na „${esc(t.charAt(0))}”`,
  ].filter(Boolean);
  return `<p class="muted small" style="margin:.6rem 0">Która to skocznia? Z kalendarza tego sezonu albo inna znana skocznia Pucharu Świata. Każda nietrafiona próba wyostrza zdjęcie i odkrywa podpowiedź.</p>
    <div class="sk-hill">
      <figure><canvas class="sk-photo" data-f="${skFileKey(h.file)}" data-blur="${blur}" style="filter:blur(${blur / 2}px);transform:scale(${blur ? 1.12 : 1})"></canvas>
        <figcaption>${done ? `${esc(h.hill)} · fot. ${esc(h.author)}, ${esc(h.license)}` : 'fot. Wikimedia Commons · autor i licencja po zakończeniu'}</figcaption></figure>
      <div class="sk-side">
        ${done ? `<div class="sk-done ${won ? 'win' : 'lose'}"><div><div class="eyebrow">${won ? `Brawo! Zgadnięte w ${prog.h.length}/${SK_H_MAX}` : 'Tym razem się nie udało'}</div>
            <div class="sk-name">${flag(info.nation)} <b>${esc(t)}</b></div><div class="muted small">${esc(h.hill)} · skocznia ${esc(info.type)}</div></div>
            <button class="sm" data-action="skShare" data-v="h">${icon('upload')}Udostępnij wynik</button></div>`
          : `<form data-form="skokH" class="sk-form" autocomplete="off">
            <input id="sk-gh" name="g" list="sk-hills" placeholder="Wpisz miejscowość…" required>
            <datalist id="sk-hills">${skHills().map((x) => `<option value="${esc(x)}"></option>`).join('')}</datalist>
            <button class="primary" type="submit">Zgadnij</button><span class="muted small">${SK_H_MAX - prog.h.length} prób</span><div class="formerr"></div></form>`}
        ${hints.length && !done ? `<div class="sk-hints">${hints.map((x) => `<span class="sk-hint">💡 ${x}</span>`).join('')}</div>` : ''}
        ${prog.h.length ? `<div class="sk-hguess">${prog.h.map((x) => `<span class="skc ${x === t ? 'ok' : 'bad'}">${x === t ? '✓' : '✗'} ${esc(x)}</span>`).join('')}</div>` : ''}
      </div>
    </div>`;
}

// ---------------------------------------------------------------- Konkurs dnia
// Zgadnij znany konkurs z historii (igrzyska, MŚ, MŚ w lotach, TCS) po top 10. Na start widać 10. miejsce,
// każda nietrafiona próba odsłania kolejnego zawodnika – zwycięzcę dopiero przy ostatniej próbie.
const SK_KIND = { IO: 'Igrzyska olimpijskie', 'MŚ': 'Mistrzostwa świata', 'MŚL': 'MŚ w lotach', TCS: 'Turniej Czterech Skoczni' };
const skComp1 = (id) => histComps.find((c) => c.id === id);
const skYear = (c) => Number(c.date.slice(0, 4));
// etykieta do podpowiedzi; gdy rok i miejscowość się powtarzają (np. dwa konkursy TCS w Bischofshofen 2021) – z dniem
function skCompLabel(c) {
  const twin = histComps.some((x) => x !== c && x.place === c.place && skYear(x) === skYear(c) && x.kind === c.kind && x.hill === c.hill && x.gender === c.gender);
  return `${twin ? `${c.date.slice(8, 10)}.${c.date.slice(5, 7)}.` : ''}${skYear(c)} ${c.place} · ${c.kind} · skocznia ${c.hill}${c.gender === 'W' ? ' · kobiety' : ''}`;
}
function skRowK(g, t) {
  return [
    { ...skCmp(skYear(g), skYear(t), (a, b) => Math.abs(a - b) <= 3), v: skYear(g) },
    { c: g.place === t.place ? 'ok' : 'bad', v: esc(g.place) },
    { c: g.nation === t.nation ? 'ok' : 'bad', v: `${flag(g.nation)}${esc(g.nation)}` },
    { c: g.kind === t.kind ? 'ok' : 'bad', v: esc(g.kind) },
    { c: g.hill === t.hill ? 'ok' : 'bad', v: esc(g.hill) },
  ];
}
const skHistName = (n) => { const [last, first = ''] = n.split(','); return `${esc(first.trim())} <b>${esc(last.trim().toUpperCase())}</b>`; };
const skNum = (v) => (v == null ? '' : v.toLocaleString('pl-PL', { maximumFractionDigits: 1 }));

function skComp(prog, t, done) {
  if (!t) return '<p class="muted">Brak konkursów.</p>';
  const won = prog.k.includes(t.id);
  const shown = done ? 10 : Math.min(10, prog.k.length + 1);
  const guesses = prog.k.map(skComp1).filter(Boolean);
  const head = ['Rok', 'Miejscowość', 'Kraj', 'Zawody', 'Skocznia'];
  return `<p class="muted small" style="margin:.6rem 0">Jaki to konkurs? Jeden ze ${histComps.length} najsłynniejszych konkursów panów: igrzyska, mistrzostwa świata, MŚ w lotach i Turniej Czterech Skoczni${histComps.length ? ` (od ${skYear(histComps[0])} r.)` : ''}.
      Na start widać 10. miejsce, każda nietrafiona próba odsłania kolejnego zawodnika — zwycięzcę dopiero na koniec. Przy roku: <span class="skc close">blisko</span> = do 3 lat różnicy, ↑ szukany był później, ↓ wcześniej.</p>
    <div class="sk-comp">
      <div class="tablewrap"><table class="sk-top"><tbody>${t.top.map((x, i) => {
        const vis = i >= 10 - shown;
        return `<tr class="${vis ? (i === 10 - shown && !done ? 'new' : '') : 'hid'}"><td class="rank">${x.rank}.</td>
          <td>${vis ? skHistName(x.name) : '<span class="muted">? ? ?</span>'}</td><td>${vis ? `${flag(x.nation)}<span class="muted xs">${esc(x.nation)}</span>` : ''}</td>
          <td class="num hide-sm muted small">${vis && x.jumps?.length ? x.jumps.map((j) => `${skNum(j)} m`).join(' · ') : ''}</td>
          <td class="num"><b>${vis ? skNum(x.total) : ''}</b></td></tr>`;
      }).join('')}</tbody></table></div>
      ${done ? `<div class="sk-done ${won ? 'win' : 'lose'}"><div><div class="eyebrow">${won ? `Brawo! Zgadnięte w ${prog.k.length}/${SK_K_MAX}` : 'Tym razem się nie udało'}</div>
          <div class="sk-name">${flag(t.nation)} <b>${esc(t.place)}</b> ${skYear(t)}</div>
          <div class="muted small">${SK_KIND[t.kind] || esc(t.kind)}${t.gender === 'W' ? ' kobiet' : ''} · ${fmtLong(t.date)} · skocznia ${esc(t.hill)}${t.hs ? ` HS${t.hs}` : ''}</div></div>
          <button class="sm" data-action="skShare" data-v="k">${icon('upload')}Udostępnij wynik</button></div>`
        : `<form data-form="skokK" class="sk-form" autocomplete="off">
          <input id="sk-gk" name="g" list="sk-comps" placeholder="Rok albo miejscowość, np. 2010 Whistler…" required>
          <datalist id="sk-comps">${histComps.map((c) => `<option value="${esc(skCompLabel(c))}"></option>`).join('')}</datalist>
          <button class="primary" type="submit">Zgadnij</button><span class="muted small">${SK_K_MAX - prog.k.length} prób</span><div class="formerr"></div></form>`}
    </div>
    ${guesses.length ? `<div class="tablewrap"><table class="sk-table"><thead><tr><th class="hide-sm">Konkurs</th>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${guesses.slice().reverse().map((g) => `<tr><td class="small hide-sm">${esc(skCompLabel(g))}</td>${skRowK(g, t).map((c) =>
        `<td><span class="skc ${c.c}">${c.v}${c.arrow ? ` <i>${c.arrow}</i>` : ''}</span></td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}`;
}

function skGuessK(text, err) {
  const prog = skLoad();
  const t = skTargetK();
  if (!t || prog.k.includes(t.id) || prog.k.length >= SK_K_MAX) return;
  const q = skNorm(text);
  let hit = histComps.find((c) => skNorm(skCompLabel(c)) === q);
  if (!hit) {
    const cands = histComps.filter((c) => skNorm(skCompLabel(c)).includes(q));
    if (cands.length === 1) [hit] = cands;
    else return err(cands.length ? 'Kilka konkursów pasuje — wybierz z listy podpowiedzi' : 'Nie ma takiego konkursu na liście');
  }
  if (prog.k.includes(hit.id)) return err('Ten już był');
  prog.k.push(hit.id);
  skSave(prog);
  skClear();
  if (hit.id === t.id) { toast(`Brawo! Konkurs dnia odgadnięty w ${prog.k.length} ${pl(prog.k.length, 'próbie', 'próbach', 'próbach')}`, 'ok'); }
  render();
}

// po próbie czyścimy pole, żeby kolejne nazwisko nie doklejało się do poprzedniego
const skClear = () => document.querySelectorAll('.sk-form input[name=g]').forEach((i) => { i.value = ''; });

function skGuessA(text, err) {
  const prog = skLoad();
  const t = skTargetA();
  if (!t || prog.a.includes(t.id) || prog.a.length >= SK_A_MAX) return;
  const q = skNorm(text);
  const pool = skPool();
  let hit = pool.find((a) => skNorm(skLabel(a)) === q);
  if (!hit) {
    const cands = pool.filter((a) => skNorm(skLabel(a)).includes(q));
    if (cands.length === 1) [hit] = cands;
    else return err(cands.length ? 'Kilku pasuje — wybierz z listy podpowiedzi' : 'Nie ma takiego zawodnika w PŚ zeszłego sezonu');
  }
  if (prog.a.includes(hit.id)) return err('Ten już był');
  prog.a.push(hit.id);
  skSave(prog);
  skClear();
  if (hit.id === t.id) { toast(`Brawo! Skoczek dnia odgadnięty w ${prog.a.length} ${pl(prog.a.length, 'próbie', 'próbach', 'próbach')}`, 'ok'); }
  render();
}

function skGuessH(text, err) {
  const prog = skLoad();
  const t = skTargetH();
  if (!t || prog.h.includes(t) || prog.h.length >= SK_H_MAX) return;
  const q = skNorm(text);
  const hit = skHills().find((x) => skNorm(x) === q) || skHills().find((x) => skNorm(x).startsWith(q) && q.length >= 3);
  if (!hit) return err('Wybierz miejscowość z listy podpowiedzi');
  if (prog.h.includes(hit)) return err('Ta już była');
  prog.h.push(hit);
  skSave(prog);
  skClear();
  if (hit === t) { toast(`Brawo! Skocznia dnia odgadnięta w ${prog.h.length} ${pl(prog.h.length, 'próbie', 'próbach', 'próbach')}`, 'ok'); }
  render();
}

function skShareText(kind) {
  const prog = skLoad();
  const d = new Date(skDay() + 'T12:00:00').toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' });
  if (kind === 'a') {
    const t = skTargetA();
    const won = prog.a.includes(t.id);
    const sq = { ok: '🟩', close: '🟨', bad: '⬛' };
    const rows = prog.a.map((id) => skRow(byId[id], t).map((c) => sq[c.c]).join('')).join('\n');
    return `🎯 Skokdle ${d} · skoczek ${won ? prog.a.length : 'X'}/${SK_A_MAX}\n${rows}\n${location.origin}${location.pathname}`;
  }
  if (kind === 'k') {
    const t = skTargetK();
    const won = prog.k.includes(t.id);
    const sq = { ok: '🟩', close: '🟨', bad: '⬛' };
    const rows = prog.k.map((id) => skRowK(skComp1(id), t).map((c) => sq[c.c]).join('')).join('\n');
    return `🎯 Skokdle ${d} · konkurs ${won ? prog.k.length : 'X'}/${SK_K_MAX}\n${rows}\n${location.origin}${location.pathname}`;
  }
  const t = skTargetH();
  const won = prog.h.includes(t);
  return `🎯 Skokdle ${d} · skocznia ${won ? prog.h.length : 'X'}/${SK_H_MAX}\n${prog.h.map((x) => (x === t ? '🟩' : '⬛')).join('')}\n${location.origin}${location.pathname}`;
}

// Obrazek z wynikiem (bez nazwisk – nie zdradza rozwiązania), rysowany na canvasie.
const SK_COL = { ok: '#1f9d55', close: '#e3b008', bad: '#c53030', empty: '#1c2a40' };
async function skShareImage(kind) {
  const prog = skLoad();
  // isA = siatka cech (skoczek i konkurs), skocznia = paski trafiona / pudło
  const isA = kind !== 'h';
  const isK = kind === 'k';
  const t = kind === 'a' ? skTargetA() : isK ? skTargetK() : skTargetH();
  const tries = kind === 'a' ? prog.a : isK ? prog.k : prog.h;
  const max = kind === 'a' ? SK_A_MAX : isK ? SK_K_MAX : SK_H_MAX;
  const won = isA ? tries.includes(t.id) : tries.includes(t);
  const head = isK ? ['Rok', 'Miejsce', 'Kraj', 'Zawody', 'Skocznia'] : isA ? ['Płeć', 'Status', 'Kraj', 'Wiek', 'Punkty', 'Miejsce'] : [];
  const rows = isK ? tries.map((id) => skRowK(skComp1(id), t)) : isA ? tries.map((id) => skRow(byId[id], t)) : tries.map((x) => [{ c: x === t ? 'ok' : 'bad' }]);
  const W = 1080; const pad = 70;
  const cols = isA ? head.length : 1;
  const gap = 14;
  const cell = isA ? Math.floor((W - pad * 2 - gap * (cols - 1)) / cols) : 120;
  const ch = isA ? 92 : 120;
  const gridTop = 330;
  const H = gridTop + (isA ? 46 : 0) + rows.length * (ch + gap) + 170;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  await document.fonts?.ready;
  const FD = '"Barlow Condensed", "Inter", system-ui, sans-serif';
  const FB = '"Inter", system-ui, sans-serif';
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0f2347'); bg.addColorStop(1, '#0a1220');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
  const logo = await new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = 'img/logo.png'; });
  if (logo) g.drawImage(logo, pad, 62, 96, 96 * (logo.height / logo.width));
  g.fillStyle = '#fff'; g.font = `800 92px ${FD}`; g.textBaseline = 'alphabetic';
  g.fillText('SKOKDLE', pad + (logo ? 120 : 0), 140);
  g.fillStyle = '#9fb3d1'; g.font = `500 34px ${FB}`;
  g.fillText(`${isK ? 'Konkurs dnia' : isA ? 'Skoczek dnia' : 'Skocznia dnia'} · ${fmtLong(skDay())}`, pad, 215);
  g.font = `800 62px ${FD}`;
  g.fillStyle = won ? '#3ddc84' : '#ff6b6b';
  g.fillText(won ? `Zgadnięte w ${tries.length}/${max}` : `Nie tym razem · X/${max}`, pad, 290);
  let y = gridTop;
  if (isA) {
    g.fillStyle = '#7f93b2'; g.font = `700 24px ${FB}`; g.textAlign = 'center';
    head.forEach((h, i) => g.fillText(h.toUpperCase(), pad + i * (cell + gap) + cell / 2, y + 26));
    y += 46;
  }
  g.textAlign = 'center';
  for (const r of rows) {
    r.forEach((c, i) => {
      const x = pad + i * (cell + gap);
      g.fillStyle = SK_COL[c.c] || SK_COL.empty;
      rr(isA ? x : pad, y, isA ? cell : W - pad * 2, ch, 18);
      if (c.arrow) { g.fillStyle = c.c === 'close' ? '#2b1d00' : '#fff'; g.font = `800 52px ${FB}`; g.fillText(c.arrow, x + cell / 2, y + ch / 2 + 19); }
    });
    if (!isA) { g.fillStyle = '#fff'; g.font = `700 40px ${FB}`; g.fillText(r[0].c === 'ok' ? 'Trafiona!' : 'Pudło', W / 2, y + ch / 2 + 14); }
    y += ch + gap;
  }
  g.textAlign = 'left'; g.fillStyle = '#7f93b2'; g.font = `600 28px ${FB}`;
  const who = me();
  g.fillText(`${who ? tname(who) + ' · ' : ''}${state.setup?.leagueName || 'Draft Skoków'}`, pad, H - 90);
  g.fillStyle = '#5b6f8e'; g.font = `500 24px ${FB}`;
  g.fillText(`${location.host}${location.pathname}`.replace(/\/$/, ''), pad, H - 52);
  return new Promise((res) => cv.toBlob((b) => res(b), 'image/png'));
}

// Podgląd obrazka: Zapisz (pobranie PNG) albo Udostępnij (menu udostępniania telefonu).
async function skShareDialog(kind) {
  const blob = await skShareImage(kind);
  const text = skShareText(kind);
  const name = `skokdle-${skDay()}-${({ a: 'skoczek', h: 'skocznia', k: 'konkurs' })[kind]}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  const canShare = !!navigator.canShare?.({ files: [file] });
  const bg = document.createElement('div');
  bg.className = 'modal-bg sk-share-bg';
  bg.innerHTML = `<div class="modal sk-share"><h3>Twój wynik</h3><img src="${url}" alt="Wynik Skokdle">
    <div class="row" style="gap:.5rem;margin-top:1rem;flex-wrap:wrap">
      <button class="primary" data-dl>${icon('download')}Zapisz obraz</button>
      ${canShare ? `<button class="primary ghost" data-sh>${icon('upload')}Udostępnij</button>` : ''}
      <button data-cp>Kopiuj tekst</button><span class="spacer"></span><button class="ghost" data-x>Zamknij</button></div></div>`;
  const close = () => { bg.remove(); URL.revokeObjectURL(url); };
  bg.addEventListener('click', async (e) => {
    if (e.target === bg || e.target.closest('[data-x]')) close();
    else if (e.target.closest('[data-dl]')) { const l = document.createElement('a'); l.href = url; l.download = name; document.body.appendChild(l); l.click(); l.remove(); toast('Zapisano obraz', 'ok'); }
    else if (e.target.closest('[data-sh]')) { try { await navigator.share({ files: [file], text }); } catch { /* anulowane */ } }
    else if (e.target.closest('[data-cp]')) { try { await navigator.clipboard.writeText(text); toast('Skopiowano tekst', 'ok'); } catch { toast('Nie udało się skopiować', 'warn'); } }
  });
  document.body.appendChild(bg);
}

// ================================================================ analityka

// Przełączniki analityki: płeć (łącznie / mężczyźni / kobiety) i rodzaj punktów
// (na czysto = miejsca + bonusy skoków; bonusy = dodatek za kapitana, ×3 i kary; łącznie = punkty ligi)
const AN_G = [['ALL', 'Łącznie'], ['M', 'Mężczyźni'], ['W', 'Kobiety']];
const AN_MODE = [['total', 'Łącznie'], ['clean', 'Na czysto'], ['bonus', 'Same bonusy']];
const anG = () => ui.anG || LS.get('skoki-an-g', 'ALL');
const anMode = () => ui.anMode || LS.get('skoki-an-mode', 'total');
const anGLabel = () => ({ ALL: '', M: ' · mężczyźni', W: ' · kobiety' })[anG()];
const anModeLabel = () => ({ total: 'punkty ligi (z kapitanem, ×3 i karami)', clean: 'punkty na czysto (bez kapitana, ×3 i kar)', bonus: 'same bonusy: dodatek za kapitana, ×3 i kary' })[anMode()];
const anSwitches = () => `<div class="card an-switch">
    <div class="an-sw"><span class="muted xs">Zawodnicy</span><div class="seg">${AN_G.map(([k, l]) => `<button data-action="anG" data-v="${k}" class="${anG() === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="an-sw"><span class="muted xs">Punkty</span><div class="seg">${AN_MODE.map(([k, l]) => `<button data-action="anMode" data-v="${k}" class="${anMode() === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="muted xs an-note">Wykresy i tabele poniżej: ${anModeLabel()}${anGLabel()}.</div>
  </div>`;

// Punkty drużyn i zawodników po filtrze płci i rodzaju punktów – z rozbicia calc.byRace
function anCalc(ps, g, mode) {
  const wk = {}; const ath = {}; const team = {}; const perf = []; const share = {}; const rc = {}; const athW = {};
  for (const p of ps) { team[p.id] = 0; share[p.id] = { M: 0, W: 0 }; }
  for (const w of weekends) {
    wk[w.id] = Object.fromEntries(ps.map((p) => [p.id, 0]));
    athW[w.id] = {};
    for (const r of w.races) {
      const byP = calc.byRace[r.id];
      if (!byP) continue;
      rc[r.id] = Object.fromEntries(ps.map((p) => [p.id, 0]));
      for (const p of ps) {
        const e = byP[p.id];
        if (!e) continue;
        for (const a of e.athletes) {
          const gen = byId[a.id]?.gender;
          const clean = a.base.total;
          const v = mode === 'clean' ? clean : mode === 'bonus' ? a.pts - clean : a.pts;
          if (gen === 'M' || gen === 'W') share[p.id][gen] += v;
          if (g !== 'ALL' && gen !== g) continue;
          wk[w.id][p.id] += v; team[p.id] += v; rc[r.id][p.id] += v;
          ath[a.id] = (ath[a.id] || 0) + v;
          athW[w.id][a.id] = (athW[w.id][a.id] || 0) + v;
          if (v) perf.push({ id: a.id, pid: p.id, r, w, v, captain: a.captain, triple: e.triple });
        }
        // kara za kapitana należy do płci konkursu
        if (e.penalty && mode !== 'clean') {
          share[p.id][r.gender] += e.penalty;
          if (g === 'ALL' || r.gender === g) { wk[w.id][p.id] += e.penalty; team[p.id] += e.penalty; rc[r.id][p.id] += e.penalty; }
        }
      }
    }
  }
  return { wk, ath, team, perf, share, rc, athW };
}

const AN_TABS = [['przeglad', 'Przegląd'], ['druzyny', 'Drużyny'], ['zawodnicy', 'Zawodnicy'], ['kapitanowie', 'Kapitan i skład'], ['draft', 'Draft']];
const anTab = () => ui.anTab || LS.get('skoki-an-tab', 'przeglad');
const card = (title, body, sub = '') => `<div class="card"><h3>${title}</h3>${sub ? `<p class="muted small" style="margin:.2rem 0 .8rem">${sub}</p>` : ''}${body}</div>`;
const tcard = (title, body, side = '') => `<div class="card pad0"><div class="card-head"><h3>${title}</h3><span class="spacer"></span>${side ? `<span class="muted xs">${side}</span>` : ''}</div>${body}</div>`;
const sect = (...cards) => (cards.length > 1 ? `<div class="section grid-2">${cards.join('')}</div>` : `<div class="section">${cards[0]}</div>`);

function analityka() {
  const head = `<div class="page-head"><div><h1>Analityka</h1><div class="sub">Wykresy, statystyki i ciekawostki ligi</div></div></div>`;
  if (!state.picks.length) return head + `<div class="card empty">${icon('chart')}<b>Analityka ruszy po drafcie</b>Gdy drużyny będą wybrane, pojawią się tu statystyki.</div>`;
  const ps = [...state.participants].sort((a, b) => calc.totals[b.id] - calc.totals[a.id]);
  const played = weekends.filter((w) => w.races.some((r) => results[r.id] && countsForLeague(r, state.settings)));
  const st = seasonAnalytics(ps, played);
  const an = anCalc(ps, anG(), anMode());
  const label = seasonLabel(athSeason - 1);
  const G = anGLabel();
  const tab = anTab();
  let html = head + `<div class="seg an-tabs">${AN_TABS.map(([k, l]) => `<button data-action="anTab" data-v="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>` + anSwitches();
  if (!played.length && tab !== 'druzyny') {
    return html + `<div class="section card empty">${icon('snow')}<b>Statystyki pojawią się po pierwszym konkursie</b>Na razie zobacz zakładkę Drużyny — składy na podstawie sezonu ${label}.</div>`;
  }
  const sortedPs = [...ps].sort((a, b) => an.team[b.id] - an.team[a.id]);
  if (tab === 'przeglad') {
    html += kpis(st, played, an, ps)
      + sect(card('Punkty w każdym weekendzie', legend(ps) + groupedBars(ps, played, an)), card('Pozycje po każdym weekendzie', legend(ps) + bumpChart(ps, played, an)))
      + `<div class="section card"><h3>Przebieg sezonu${G}</h3>${legend(ps)}${chart(ps, played, (w, p) => an.wk[w.id][p.id])}</div>`
      + sect(card('Strata do lidera', legend(ps) + gapChart(ps, played, an), 'Ile punktów brakowało do pierwszego miejsca po każdym weekendzie.'), card('Liderzy ligi', leaderHistory(ps, played, an), 'Kto prowadził po każdym weekendzie.'))
      + `<div class="section">${tcard('Mapa weekendów', heatmap(ps, played, an), `punkty drużyn w każdym weekendzie${G}`)}</div>`
      + sect(card('Suma punktów', simpleBars(sortedPs.map((p) => [p, an.team[p.id]]), 'pkt'), 'Ranking ligi według wybranego filtra.'), card('Prognoza na koniec sezonu', projection(ps, played, an), `Średnia z ${played.length} weekend. × ${weekends.length} weekendów sezonu.`))
      + sect(card('Wygrane weekendy', simpleBars(weekendWins(ps, played, an), 'wygr.'), 'W ilu weekendach drużyna zdobyła najwięcej punktów.'), card('Podia weekendów', weekendPodia(ps, played, an), 'Ile razy drużyna była 1., 2. i 3. w weekendzie.'))
      + sect(card('Wygrane konkursy', simpleBars(raceWins(ps, an), 'wygr.'), 'W ilu pojedynczych konkursach (i kwalifikacjach) drużyna zdobyła najwięcej.'), card('Forma: ostatnie 2 weekendy', hotCold(ps, played, an), 'Średnia z dwóch ostatnich weekendów wobec średniej sezonu.'))
      + sect(card('Rekordy ligi', leagueRecords(ps, played, an)), card('Najciaśniejsze weekendy', closeWeekends(ps, played, an), 'Najmniejsza różnica między 1. a 2. drużyną weekendu.'));
  } else if (tab === 'druzyny') {
    if (played.length) {
      html += `<div class="section card"><h3>Skąd biorą się punkty</h3><p class="muted small" style="margin:.2rem 0 .8rem">Podział punktów każdej drużyny: miejsca, bonusy, dodatek za kapitana, mnożnik ×3 i kary (wszyscy zawodnicy, punkty ligi).</p>${sourceBars(ps, st)}</div>`
        + `<div class="section">${tcard('Regularność', steadiness(ps, played, an), `punkty na weekend${G}`)}</div>`
        + `<div class="section">${tcard('Bilans bezpośredni', headToHead(ps, played, an), 'wygrane weekendy w parach: wiersz kontra kolumna')}</div>`
        + `<div class="section">${tcard('Mocne strony', strongSides(ps), 'miejsce drużyny w osobnych rankingach')}</div>`
        + sect(card('Mężczyźni i kobiety w punktach', genderShare(ps, an), `Ile punktów drużyny dali mężczyźni, a ile kobiety (${({ total: 'punkty ligi', clean: 'na czysto', bonus: 'same bonusy' })[anMode()]}).`), card(`Typy skoczni${G}`, hillTypes(ps, an), 'Punkty na skoczniach normalnych, dużych i mamucich.'))
        + sect(card(`Konkursy i kwalifikacje${G}`, qualiVsComp(ps, an), 'Ile punktów dały konkursy, a ile kwalifikacje.'), card(`Udział w punktach PŚ${G}`, wcShare(ps), 'Jaki procent wszystkich punktów PŚ za miejsca zdobyli zawodnicy drużyny.'))
        + sect(card('Wykorzystanie potencjału', potential(ps, played), `Punkty ligi wobec idealnego składu: najlepszych ${TEAM.men} mężczyzn + ${TEAM.women} kobieta w każdym weekendzie i najlepszy z nich jako kapitan.`), card(`Punkty na zawodnika w składzie${G}`, perStarter(ps, played, an), 'Średnio na jednego zawodnika w składzie w weekendzie.'))
        + sect(card(`Zgranie składu${G}`, chemistry(ps, played, an), 'Średnio jaki procent zawodników w składzie punktował w weekendzie.'), card(`Polacy w składach${G}`, simpleBars(ps.map((p) => [p, polishPoints(p.id, an)]), 'pkt'), 'Punkty, które drużynie dali Polacy i Polki.'));
    }
    html += sect(card('Średni wiek drużyn', simpleBars(ps.map((p) => [p, avgAge(calc.teams[p.id] || [])]), 'lat', true)),
      card(`Siła wg sezonu ${label}`, simpleBars(ps.map((p) => [p, (calc.teams[p.id] || []).reduce((t, id) => t + (avgPrev(id) || 0), 0)]), 'pkt/weekend', true), `Średnio punktów PŚ ${label} na weekend — suma zawodników drużyny.`))
      + `<div class="section card"><h3>Kraje w składach</h3>${nationsTable(ps)}</div>`;
  } else if (tab === 'zawodnicy') {
    html += sect(tcard(`MVP sezonu${G}`, mvpTable(an), 'punkty dla drużyny'), tcard(`Najlepsze występy${G}`, bestPerformances(an), 'jeden konkurs'))
      + sect(tcard(`Najlepsze weekendy zawodników${G}`, bestAthleteWeekends(an, played)), card(`Forma względem sezonu ${label}${G}`, formVsPrev()))
      + `<div class="section">${tcard(`Miejsca zawodników drużyn${G}`, placesTable(ps), 'wszyscy zawodnicy drużyny, także rezerwowi')}</div>`
      + sect(card(`Kto ciągnie drużynę${G}`, carry(ps, an), 'Najlepszy zawodnik i jego udział w punktach drużyny.'), card(`Bonusy zdobyte w składzie${G}`, bonusCounts(ps), 'Ile razy zawodnicy ze składu zgarnęli bonus.'))
      + sect(card(`Najdłuższe skoki zawodników ligi${G}`, longestJumps()), card(`Średnia odległość${G}`, avgDistance(ps), 'Średnia długość wszystkich skoków zawodników drużyny w konkursach.'))
      + sect(card(`Tuż za punktami${G}`, nearMisses(ps), 'Miejsca 31–40 w konkursach — zabrakło niewiele do punktów.'), card(`Jeszcze bez punktów${G}`, zeroes(ps, an), 'Zawodnicy, którzy nie dali drużynie ani punktu — także ci, którzy punktowali, siedząc na ławce.'))
      + sect(card(`Punkty według krajów${G}`, nationPoints(an), 'Ile punktów drużynom dali zawodnicy z danego kraju.'), card(`Wiek a punkty${G}`, agePoints(an), 'Punkty zawodników z drużyn według wieku.'));
  } else if (tab === 'kapitanowie') {
    html += sect(tcard('Kapitanowie', captainTable(ps, st)), card('Trafność wyboru kapitana', simpleBars(captainMiss(ps, played), 'pkt straty'), 'Ile punktów drużyna straciła, bo kapitanem nie był najlepszy zawodnik składu w danym weekendzie (bez kar).'))
      + sect(card('Kapitanowie — kogo wybierano', captainsList(ps, played)), card('Kapitanowie z karą', captainPenalties(ps), 'Kto jako kapitan skończył poza top 30 i kosztował drużynę karę.'))
      + sect(card('Punkty na ławce', simpleBars(ps.map((p) => [p, st.bench[p.id]]), 'pkt'), 'Ile punktów zdobyli rezerwowi, którzy nie byli w składzie — czyli ile przepadło.'), card('Najdroższe ławki', benchList(ps, played), 'Rezerwowi, którzy zdobyli najwięcej punktów poza składem.'))
      + `<div class="section">${tcard('Aktywność menedżerów', managerActivity(ps))}</div>`;
  } else {
    html += sect(card(`Zaskoczenia i rozczarowania draftu${G}`, draftValue(an)), card(`Wartość rund draftu${G}`, roundValue(an), 'Średnio punktów zawodnika wybranego w danej rundzie.'))
      + sect(card(`Wybór a wynik${G}`, valueOverPick(an), 'Numer wyboru w drafcie wobec miejsca w rankingu punktów zawodników z drużyn.'), card(`Najlepsi niewybrani${G}`, undrafted(), 'Zawodnicy spoza drużyn z największą liczbą punktów ligi (bez kapitana).'))
      + `<div class="section">${tcard('Draft drużyn — bilans', draftTeams(ps, an), 'suma punktów zawodników według rundy wyboru')}</div>`;
  }
  return html;
}

function projection(ps, played, an) {
  const n = played.length || 1;
  const rows = [...ps].map((p) => [p, Math.round((an.team[p.id] / n) * weekends.length)]).sort((a, b) => b[1] - a[1]);
  return simpleBars(rows, 'pkt');
}

function weekendPodia(ps, played, an) {
  const c = Object.fromEntries(ps.map((p) => [p.id, [0, 0, 0]]));
  for (const w of played) {
    const order = [...ps].sort((a, b) => an.wk[w.id][b.id] - an.wk[w.id][a.id]);
    order.slice(0, 3).forEach((p, i) => c[p.id][i]++);
  }
  const rows = [...ps].sort((a, b) => c[b.id][0] - c[a.id][0] || c[b.id][1] - c[a.id][1] || c[b.id][2] - c[a.id][2]);
  return `<div class="tablewrap"><table><thead><tr><th>Drużyna</th><th class="num">🥇</th><th class="num">🥈</th><th class="num">🥉</th><th class="num">Razem</th></tr></thead>
    <tbody>${rows.map((p) => `<tr><td>${owner(p.id)}</td>${c[p.id].map((v) => `<td class="num">${v || '<span class="muted">0</span>'}</td>`).join('')}<td class="pts">${c[p.id].reduce((t, v) => t + v, 0)}</td></tr>`).join('')}</tbody></table></div>`;
}

function hotCold(ps, played, an) {
  const last = played.slice(-2);
  const rows = ps.map((p) => {
    const avg = an.team[p.id] / (played.length || 1);
    const rec = last.reduce((t, w) => t + an.wk[w.id][p.id], 0) / (last.length || 1);
    return { p, avg, rec, d: rec - avg };
  }).sort((a, b) => b.d - a.d);
  return rows.map((r) => `<div class="player"><div class="grow">${owner(r.p.id)}<div class="under muted xs">sezon ${fmt1(r.avg)} → ostatnio <b>${fmt1(r.rec)}</b> pkt/weekend</div></div>
    <span class="ptspill" style="color:${r.d >= 0 ? 'var(--good)' : 'var(--bad)'}">${r.d >= 0 ? '🔥 +' : '🧊 '}${fmt1(r.d)}</span></div>`).join('');
}

function leagueRecords(ps, played, an) {
  const items = [];
  let bestRace = null; let worstW = null; let bestW = null; let margin = null;
  for (const w of weekends) for (const r of w.races) {
    const per = an.rc[r.id]; if (!per) continue;
    for (const p of ps) if (!bestRace || per[p.id] > bestRace.v) bestRace = { v: per[p.id], p, r };
  }
  for (const w of played) {
    const order = [...ps].sort((a, b) => an.wk[w.id][b.id] - an.wk[w.id][a.id]);
    const top = order[0]; const low = order[order.length - 1];
    if (!bestW || an.wk[w.id][top.id] > bestW.v) bestW = { v: an.wk[w.id][top.id], p: top, w };
    if (!worstW || an.wk[w.id][low.id] < worstW.v) worstW = { v: an.wk[w.id][low.id], p: low, w };
    if (order[1]) { const d = an.wk[w.id][top.id] - an.wk[w.id][order[1].id]; if (!margin || d > margin.v) margin = { v: d, p: top, w }; }
  }
  const lead = (() => { const best = Math.max(...ps.map((p) => an.team[p.id])); const sorted = [...ps].sort((a, b) => an.team[b.id] - an.team[a.id]); return sorted[1] ? { v: best - an.team[sorted[1].id], p: sorted[0] } : null; })();
  if (bestRace) items.push(['Najwięcej w jednym konkursie', bestRace.v, bestRace.p, `${bestRace.r.place} · ${fmtDay(bestRace.r.date)}${bestRace.r.category === 'QUA' ? ' · kwal.' : ''}`]);
  if (bestW) items.push(['Najlepszy weekend', bestW.v, bestW.p, bestW.w.name]);
  if (worstW) items.push(['Najsłabszy weekend', worstW.v, worstW.p, worstW.w.name]);
  if (margin) items.push(['Najwyższa wygrana weekendu', `+${margin.v}`, margin.p, margin.w.name]);
  if (lead) items.push(['Przewaga lidera teraz', `+${lead.v}`, lead.p, 'nad 2. miejscem']);
  return items.map(([l, v, p, sub]) => `<div class="player"><div class="grow"><b>${l}</b><div class="under muted xs">${owner(p.id)} · ${esc(sub)}</div></div><span class="ptspill">${v}</span></div>`).join('') || '<div class="muted small">—</div>';
}

function closeWeekends(ps, played, an) {
  const rows = played.map((w) => {
    const order = [...ps].sort((a, b) => an.wk[w.id][b.id] - an.wk[w.id][a.id]);
    return { w, a: order[0], b: order[1], d: order[1] ? an.wk[w.id][order[0].id] - an.wk[w.id][order[1].id] : null };
  }).filter((x) => x.d != null).sort((a, b) => a.d - b.d).slice(0, 5);
  return rows.map((x) => `<div class="player"><div class="grow"><b>${esc(x.w.name)}</b><div class="under muted xs">${owner(x.a.id)} ${an.wk[x.w.id][x.a.id]} : ${an.wk[x.w.id][x.b.id]} ${owner(x.b.id)}</div></div><span class="ptspill">${x.d ? `${x.d} pkt` : 'remis'}</span></div>`).join('') || '<div class="muted small">—</div>';
}

// miejsce drużyny w rankingach: łącznie, mężczyźni, kobiety, na czysto, bonusy
function strongSides(ps) {
  const variants = [['Łącznie', 'ALL', 'total'], ['Mężczyźni', 'M', 'total'], ['Kobiety', 'W', 'total'], ['Na czysto', 'ALL', 'clean'], ['Bonusy', 'ALL', 'bonus']];
  const ranks = variants.map(([, g, m]) => {
    const t = anCalc(ps, g, m).team;
    const order = [...ps].sort((a, b) => t[b.id] - t[a.id]);
    return Object.fromEntries(order.map((p, i) => [p.id, { r: i + 1, v: t[p.id] }]));
  });
  const n = ps.length;
  const col = (r) => (r === 1 ? 'var(--good)' : r === n ? 'var(--bad)' : 'inherit');
  return `<div class="tablewrap"><table><thead><tr><th>Drużyna</th>${variants.map(([l]) => `<th class="num">${l}</th>`).join('')}</tr></thead>
    <tbody>${ps.map((p) => `<tr><td>${owner(p.id)}</td>${ranks.map((rk) => `<td class="num" style="color:${col(rk[p.id].r)}"><b>${rk[p.id].r}.</b> <span class="muted xs">${rk[p.id].v}</span></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

const hillKind = (r) => (/Flying/.test(r.discipline) ? 'F' : /Normal/.test(r.discipline) ? 'N' : 'L');
function splitBy(ps, an, keyOf, keys) {
  const s = Object.fromEntries(ps.map((p) => [p.id, Object.fromEntries(keys.map(([k]) => [k, 0]))]));
  for (const w of weekends) for (const r of w.races) {
    const per = an.rc[r.id]; if (!per) continue;
    const k = keyOf(r);
    for (const p of ps) s[p.id][k] += per[p.id];
  }
  return `<div class="tablewrap"><table><thead><tr><th>Drużyna</th>${keys.map(([, l]) => `<th class="num">${l}</th>`).join('')}</tr></thead>
    <tbody>${ps.map((p) => `<tr><td>${owner(p.id)}</td>${keys.map(([k]) => `<td class="num">${s[p.id][k] || '<span class="muted">0</span>'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const hillTypes = (ps, an) => splitBy(ps, an, hillKind, [['N', 'Normalne'], ['L', 'Duże'], ['F', 'Mamucie']]);
const qualiVsComp = (ps, an) => splitBy(ps, an, (r) => (r.category === 'QUA' ? 'Q' : r.champ ? 'C' : 'W'), [['W', 'Konkursy PŚ'], ['Q', 'Kwalifikacje'], ['C', 'MŚ']]);

function wcShare(ps) {
  const rp = anRacePts(); const g = anG();
  let all = 0; const team = Object.fromEntries(ps.map((p) => [p.id, 0]));
  const own = {}; for (const p of ps) for (const id of calc.teams[p.id] || []) own[id] = p.id;
  for (const w of weekends) for (const r of w.races) {
    if (!rp[r.id] || !isMain(r) || r.champ || (g !== 'ALL' && r.gender !== g)) continue;
    for (const [id, pt] of rp[r.id]) { all += pt.place; if (own[id]) team[own[id]] += pt.place; }
  }
  const rows = [...ps].sort((a, b) => team[b.id] - team[a.id]).map((p) => [p, all ? Math.round((team[p.id] / all) * 1000) / 10 : 0]);
  const free = all ? Math.round((1 - Object.values(team).reduce((t, v) => t + v, 0) / all) * 1000) / 10 : 0;
  return simpleBars(rows, '%', true) + `<p class="muted xs" style="margin-top:.5rem">Zawodnicy spoza drużyn: ${fmt1(free)}%</p>`;
}

function chemistry(ps, played, an) {
  const g = anG();
  const rows = ps.map((p) => {
    let sum = 0; let n = 0;
    for (const w of played) {
      const st = lineupFor(state, weekends, w.id, p.id, calc.teams[p.id] || [], byId).starters.filter((id) => g === 'ALL' || byId[id]?.gender === g);
      if (!st.length) continue;
      sum += st.filter((id) => (an.athW[w.id]?.[id] || 0) > 0).length / st.length; n++;
    }
    return [p, n ? Math.round((sum / n) * 100) : 0];
  }).sort((a, b) => b[1] - a[1]);
  return simpleBars(rows, '%');
}

function bonusCounts(ps) {
  const g = anG();
  const c = Object.fromEntries(ps.map((p) => [p.id, { longest: 0, quali: 0, record: 0 }]));
  for (const byP of Object.values(calc.byRace)) for (const p of ps) for (const a of byP[p.id]?.athletes || []) {
    if (g !== 'ALL' && byId[a.id]?.gender !== g) continue;
    if (a.base.longest) c[p.id].longest++;
    if (a.base.quali) c[p.id].quali++;
    if (a.base.record) c[p.id].record++;
  }
  return `<div class="tablewrap"><table><thead><tr><th>Drużyna</th><th class="num" title="Najdłuższy skok konkursu">📏 Najdłuższy</th><th class="num" title="Wygrane kwalifikacje">Kwal.</th><th class="num" title="Rekord skoczni">Rekord</th></tr></thead>
    <tbody>${[...ps].sort((a, b) => (c[b.id].longest + c[b.id].quali + c[b.id].record) - (c[a.id].longest + c[a.id].quali + c[a.id].record)).map((p) => `<tr><td>${owner(p.id)}</td><td class="num">${c[p.id].longest}</td><td class="num">${c[p.id].quali}</td><td class="num">${c[p.id].record}</td></tr>`).join('')}</tbody></table></div>`;
}

function avgDistance(ps) {
  const g = anG();
  const rows = ps.map((p) => {
    const ids = new Set(calc.teams[p.id] || []); let s = 0; let n = 0;
    for (const w of weekends) for (const r of w.races) {
      const res = results[r.id];
      if (!res || !isMain(r) || !countsForLeague(r, state.settings) || (g !== 'ALL' && r.gender !== g)) continue;
      for (const x of res.results) if (ids.has(x.id)) for (const j of x.jumps || []) { s += j; n++; }
    }
    return [p, n ? s / n : null];
  }).sort((a, b) => (b[1] || 0) - (a[1] || 0));
  return simpleBars(rows, 'm', true);
}

function nearMisses(ps) {
  const g = anG(); const cnt = {};
  const owned = new Set(state.picks);
  for (const w of weekends) for (const r of w.races) {
    const res = results[r.id];
    if (!res || !isMain(r) || !countsForLeague(r, state.settings) || (g !== 'ALL' && r.gender !== g)) continue;
    for (const x of res.results) if (owned.has(x.id) && x.rank > 30 && x.rank <= 40) cnt[x.id] = (cnt[x.id] || 0) + 1;
  }
  const top = Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 8);
  return top.map(([id, c]) => `<div class="player"><div class="grow">${ath(id, { photo: true, gender: false })}<div class="under muted xs">${owner(ownerOf(id))}</div></div><span class="ptspill">${c}×</span></div>`).join('') || '<div class="muted small">Nikt — wszyscy albo punktują, albo odpadają wcześniej</div>';
}

function captainPenalties(ps) {
  const cnt = {};
  for (const w of weekends) for (const r of w.races) {
    const byP = calc.byRace[r.id]; if (!byP) continue;
    for (const p of ps) {
      if (!byP[p.id]?.penalty) continue;
      const c = lineupFor(state, weekends, w.id, p.id, calc.teams[p.id] || [], byId).captain;
      if (!c) continue;
      const k = `${p.id}|${c}`;
      cnt[k] = cnt[k] || { pid: p.id, id: c, n: 0, pts: 0 };
      cnt[k].n++; cnt[k].pts += byP[p.id].penalty;
    }
  }
  const rows = Object.values(cnt).sort((a, b) => a.pts - b.pts);
  return rows.map((x) => `<div class="player"><div class="grow">${ath(x.id, { photo: true, gender: false })}<div class="under muted xs">${owner(x.pid)} · ${x.n}× poza top 30</div></div><span class="ptspill" style="color:var(--bad)">${x.pts}</span></div>`).join('') || '<div class="muted small">Jeszcze żadnej kary 👏</div>';
}

function benchList(ps, played) {
  const rp = anRacePts(); const rows = {};
  for (const w of played) for (const p of ps) {
    const ids = calc.teams[p.id] || [];
    const st = lineupFor(state, weekends, w.id, p.id, ids, byId).starters;
    for (const r of w.races) {
      const pts = rp[r.id]; if (!pts) continue;
      for (const id of ids) if (!st.includes(id)) { const v = pts.get(id)?.total || 0; if (v) { rows[id] = rows[id] || { id, pid: p.id, v: 0 }; rows[id].v += v; } }
    }
  }
  return Object.values(rows).sort((a, b) => b.v - a.v).slice(0, 8)
    .map((x) => `<div class="player"><div class="grow">${ath(x.id, { photo: true, gender: false })}<div class="under muted xs">${owner(x.pid)}</div></div><span class="ptspill">${x.v} pkt</span></div>`).join('') || '<div class="muted small">—</div>';
}

function valueOverPick(an) {
  const g = anG();
  const val = (id) => (anMode() === 'clean' ? calc.raw[id] || 0 : an.ath[id] || 0);
  const seq = snakeOrder(state.draftOrder);
  const picks = state.picks.map((id, i) => ({ id, no: i + 1, pid: seq[i]?.pid })).filter((x) => g === 'ALL' || byId[x.id]?.gender === g);
  const byVal = [...picks].sort((a, b) => val(b.id) - val(a.id));
  byVal.forEach((x, i) => { x.vr = i + 1; });
  const pickRank = [...picks].sort((a, b) => a.no - b.no); pickRank.forEach((x, i) => { x.pr = i + 1; });
  const d = picks.map((x) => ({ ...x, d: x.pr - x.vr }));
  const row = (x) => `<div class="player"><div class="grow">${ath(x.id, { photo: true, gender: false })}<div class="under muted xs">wybór ${x.no} → ${x.vr}. w punktach · ${esc(pname(x.pid))}</div></div><span class="ptspill" style="color:${x.d > 0 ? 'var(--good)' : 'var(--bad)'}">${x.d > 0 ? '+' : ''}${x.d}</span></div>`;
  return `<div class="sect">Dużo lepiej niż numer wyboru</div>${[...d].sort((a, b) => b.d - a.d).slice(0, 5).map(row).join('')}
    <div class="sect">Dużo gorzej niż numer wyboru</div>${[...d].sort((a, b) => a.d - b.d).slice(0, 5).map(row).join('')}`;
}

function undrafted() {
  const g = anG(); const owned = new Set(state.picks);
  const rows = Object.entries(calc.raw).filter(([id, v]) => v > 0 && !owned.has(id) && (g === 'ALL' || byId[id]?.gender === g)).sort((a, b) => b[1] - a[1]).slice(0, 10);
  return rows.map(([id, v]) => `<div class="player"><div class="grow">${ath(id, { photo: true, gender: false })}<div class="under muted xs">${byId[id]?.wcRank ? `${byId[id].wcRank}. w PŚ ${seasonLabel(athSeason - 1)}` : 'bez punktów PŚ w zeszłym sezonie'}</div></div><span class="ptspill">${v} pkt</span></div>`).join('') || '<div class="muted small">—</div>';
}

function draftTeams(ps, an) {
  const seq = snakeOrder(state.draftOrder); const g = anG();
  const val = (id) => (anMode() === 'clean' ? calc.raw[id] || 0 : an.ath[id] || 0);
  const rounds = Math.max(0, ...seq.slice(0, state.picks.length).map((x) => x.round));
  const t = Object.fromEntries(ps.map((p) => [p.id, {}]));
  state.picks.forEach((id, i) => { const s = seq[i]; if (!s || !t[s.pid] || (g !== 'ALL' && byId[id]?.gender !== g)) return; t[s.pid][s.round] = (t[s.pid][s.round] || 0) + val(id); });
  const max = Math.max(1, ...Object.values(t).flatMap((x) => Object.values(x)));
  return `<div class="tablewrap"><table class="heattab"><thead><tr><th>Drużyna</th>${Array.from({ length: rounds }, (_, i) => `<th class="num">R${i + 1}</th>`).join('')}</tr></thead>
    <tbody>${ps.map((p) => `<tr><td>${owner(p.id)}</td>${Array.from({ length: rounds }, (_, i) => { const v = t[p.id][i + 1]; return v == null ? '<td class="num muted">–</td>' : `<td class="num heat" style="background:rgba(31,111,235,${0.08 + Math.max(0, v / max) * 0.6})">${v}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function weekendWins(ps, played, an) {
  const wins = Object.fromEntries(ps.map((p) => [p.id, 0]));
  for (const w of played) {
    const best = Math.max(...ps.map((p) => an.wk[w.id][p.id]));
    if (best <= 0) continue;
    for (const p of ps) if (an.wk[w.id][p.id] === best) wins[p.id]++;
  }
  return [...ps].sort((a, b) => wins[b.id] - wins[a.id]).map((p) => [p, wins[p.id]]);
}

function bestPerformances(an) {
  const top = [...an.perf].sort((a, b) => b.v - a.v).slice(0, 10);
  return `<div class="tablewrap"><table><tbody>${top.map((x, i) => `<tr><td class="rank">${i + 1}</td>
    <td>${ath(x.id, { photo: true, gender: false })}<div class="under muted xs">${esc(x.r.place)} · ${fmtDay(x.r.date)}${x.r.category === 'QUA' ? ' · kwal.' : ''}${x.captain ? ' · <span class="cap">C</span>' : ''}${x.triple ? ` · ×${TRIPLE}` : ''} · ${owner(x.pid)}</div></td>
    <td class="pts">${x.v}</td></tr>`).join('') || '<tr><td class="muted">—</td></tr>'}</tbody></table></div>`;
}

// Forma: średnia na weekend w tym sezonie (punkty ligi bez kapitana) wobec średniej PŚ zeszłego sezonu
function formVsPrev() {
  const g = anG();
  const rows = state.picks.filter((id) => (g === 'ALL' || byId[id]?.gender === g) && calc.playedW[byId[id]?.gender])
    .map((id) => ({ id, now: avgNow(id) || 0, prev: avgPrev(id) || 0 }))
    .map((x) => ({ ...x, d: x.now - x.prev }));
  const up = [...rows].sort((a, b) => b.d - a.d).slice(0, 5).filter((x) => x.d > 0);
  const down = [...rows].sort((a, b) => a.d - b.d).slice(0, 5).filter((x) => x.d < 0);
  const row = (x) => `<div class="player"><div class="grow">${ath(x.id, { photo: true, gender: false })}<div class="under muted xs">${fmt1(x.prev)} → <b>${fmt1(x.now)}</b> pkt/weekend · ${owner(ownerOf(x.id))}</div></div>
    <span class="ptspill" style="color:${x.d > 0 ? 'var(--good)' : 'var(--bad)'}">${x.d > 0 ? '+' : ''}${fmt1(x.d)}</span></div>`;
  return `<div class="sect">Zaskoczenia — dużo lepiej niż rok temu</div>${up.map(row).join('') || '<div class="muted small">—</div>'}
    <div class="sect">Rozczarowania — dużo gorzej niż rok temu</div>${down.map(row).join('') || '<div class="muted small">—</div>'}
    <p class="muted xs" style="margin-top:.6rem">Średnio punktów na weekend: zeszły sezon (PŚ) → ten sezon (punkty ligi bez kapitana, niezależnie od składu).</p>`;
}

// Strata na kapitanie: w każdym weekendzie najlepszy zawodnik składu (punkty z ×3, bez kapitana) minus wybrany kapitan
function captainMiss(ps, played) {
  const lost = Object.fromEntries(ps.map((p) => [p.id, 0]));
  for (const w of played) {
    for (const p of ps) {
      const sum = {}; let cap = null;
      for (const r of w.races) {
        const e = calc.byRace[r.id]?.[p.id];
        if (!e) continue;
        for (const a of e.athletes) { const v = a.pts / (a.captain ? 2 : 1); sum[a.id] = (sum[a.id] || 0) + v; if (a.captain) cap = a.id; }
      }
      const l = lineupFor(state, weekends, w.id, p.id, calc.teams[p.id] || [], byId);
      cap = cap || l.captain;
      const best = Math.max(0, ...Object.values(sum));
      lost[p.id] += Math.max(0, best - (sum[cap] || 0));
    }
  }
  return [...ps].sort((a, b) => lost[a.id] - lost[b.id]).map((p) => [p, Math.round(lost[p.id])]);
}

function genderShare(ps, an) {
  const max = Math.max(1, ...ps.map((p) => Math.abs(an.share[p.id].M) + Math.abs(an.share[p.id].W)));
  return `<div class="legend" style="margin-bottom:.8rem"><span><i style="background:#1f6feb"></i>mężczyźni</span><span><i style="background:#e54d9e"></i>kobiety</span></div>
    <div class="srcbars">${ps.map((p) => {
      const s = an.share[p.id]; const tot = s.M + s.W;
      return `<div class="srcrow"><div class="srcname">${owner(p.id)}</div>
        <div class="srcbar">${s.M > 0 ? `<i style="width:${(s.M / max) * 100}%;background:#1f6feb" title="mężczyźni: ${s.M} pkt"></i>` : ''}${s.W > 0 ? `<i style="width:${(s.W / max) * 100}%;background:#e54d9e" title="kobiety: ${s.W} pkt"></i>` : ''}</div>
        <div class="srcnum"><b>${tot}</b> <span class="muted xs">${tot ? `${Math.round((s.W / tot) * 100)}% K` : ''}</span></div></div>`;
    }).join('')}</div>`;
}

const polishPoints = (pid, an) => (calc.teams[pid] || []).filter((id) => byId[id]?.nation === 'POL').reduce((t, id) => t + (an.ath[id] || 0), 0);

function steadiness(ps, played, an) {
  const rows = ps.map((p) => {
    const vals = played.map((w) => an.wk[w.id][p.id]);
    const avg = vals.reduce((t, v) => t + v, 0) / (vals.length || 1);
    const sd = Math.sqrt(vals.reduce((t, v) => t + (v - avg) ** 2, 0) / (vals.length || 1));
    const bi = vals.indexOf(Math.max(...vals)); const wi = vals.indexOf(Math.min(...vals));
    return { p, avg, sd, best: vals[bi], bw: played[bi], worst: vals[wi], ww: played[wi] };
  }).sort((a, b) => b.avg - a.avg);
  return `<div class="tablewrap"><table>
    <thead><tr><th>Drużyna</th><th class="num">Średnio</th><th class="num" title="Odchylenie standardowe – im mniej, tym równiej">Wahania</th><th class="num">Najlepszy</th><th class="num hide-sm">Najsłabszy</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${owner(r.p.id)}</td><td class="pts">${fmt1(r.avg)}</td><td class="num">±${fmt1(r.sd)}</td>
      <td class="num"><b>${r.best}</b> <span class="muted xs">${esc(r.bw?.name || '')}</span></td>
      <td class="num hide-sm">${r.worst} <span class="muted xs">${esc(r.ww?.name || '')}</span></td></tr>`).join('')}</tbody></table></div>`;
}

function headToHead(ps, played, an) {
  const cell = (a, b) => {
    if (a.id === b.id) return '<td class="num muted">—</td>';
    let w = 0; let l = 0;
    for (const wk of played) { const x = an.wk[wk.id][a.id]; const y = an.wk[wk.id][b.id]; if (x > y) w++; else if (x < y) l++; }
    return `<td class="num" style="color:${w > l ? 'var(--good)' : w < l ? 'var(--bad)' : 'inherit'}" title="${esc(tname(a))} – ${esc(tname(b))}: ${w} wygr., ${l} przegr.">${w}:${l}</td>`;
  };
  return `<div class="tablewrap"><table class="h2h">
    <thead><tr><th></th>${ps.map((p) => `<th class="num" title="${esc(tname(p))}">${avatar(p)}</th>`).join('')}</tr></thead>
    <tbody>${ps.map((a) => `<tr><td>${owner(a.id)}</td>${ps.map((b) => cell(a, b)).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function longestJumps() {
  const g = anG();
  const owned = new Set(state.picks);
  const best = {};
  for (const w of weekends) for (const r of w.races) {
    const res = results[r.id];
    if (!res || !isMain(r) || !countsForLeague(r, state.settings) || (g !== 'ALL' && r.gender !== g)) continue;
    for (const x of res.results) {
      if (!owned.has(x.id)) continue;
      for (const j of x.jumps || []) if (!best[x.id] || j > best[x.id].d) best[x.id] = { d: j, r };
    }
  }
  const top = Object.entries(best).sort((a, b) => b[1].d - a[1].d).slice(0, 8);
  return top.map(([id, b]) => `<div class="player"><div class="grow">${ath(id, { photo: true, gender: false })}<div class="under muted xs">${esc(b.r.place)} · ${fmtDay(b.r.date)} · ${owner(ownerOf(id))}</div></div><span class="ptspill">${fmt1(b.d)} m</span></div>`).join('') || '<div class="muted small">—</div>';
}

// ---------------------------------------------------------------- analityka: dodatkowe statystyki

// punkty (bez kapitana) każdego zawodnika w każdym konkursie – racePoints liczone raz na konkurs
let anPtsCache = null;
function anRacePts() {
  if (anPtsCache?.res === results && anPtsCache?.settings === state.settings) return anPtsCache.map;
  const map = {};
  for (const w of weekends) for (const r of w.races) {
    const res = results[r.id];
    if (res && countsForLeague(r, state.settings)) map[r.id] = racePoints(r, res, state.settings, recordIds(state, r.id, res));
  }
  anPtsCache = { res: results, settings: state.settings, map };
  return map;
}
const anOwned = (g) => state.picks.filter((id) => g === 'ALL' || byId[id]?.gender === g);
const pctTxt = (v) => `${Math.round(v * 100)}%`;

// Mapa cieplna: punkty drużyn w każdym weekendzie
function heatmap(ps, played, an) {
  const vals = played.flatMap((w) => ps.map((p) => an.wk[w.id][p.id]));
  const max = Math.max(1, ...vals.map(Math.abs));
  const cell = (v) => {
    const a = Math.min(1, Math.abs(v) / max);
    const bg = v >= 0 ? `rgba(31,111,235,${0.12 + a * 0.6})` : `rgba(229,72,77,${0.15 + a * 0.6})`;
    return `<td class="num heat" style="background:${bg}">${v}</td>`;
  };
  return `<div class="tablewrap"><table class="heattab">
    <thead><tr><th>Drużyna</th>${played.map((w) => `<th class="num" title="${esc(w.name)}">${w.no}</th>`).join('')}<th class="num">Σ</th></tr></thead>
    <tbody>${ps.map((p) => `<tr><td>${owner(p.id)}</td>${played.map((w) => cell(an.wk[w.id][p.id])).join('')}<td class="pts">${an.team[p.id]}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted xs" style="margin:.5rem 1.2rem .8rem">${played.map((w) => `${w.no} = ${esc(w.name)}`).join(' · ')}</p>`;
}

// Strata do lidera po każdym weekendzie
function gapChart(ps, played, an) {
  const cum = Object.fromEntries(ps.map((p) => [p.id, 0]));
  const rows = played.map((w) => { for (const p of ps) cum[p.id] += an.wk[w.id][p.id]; const top = Math.max(...ps.map((p) => cum[p.id])); return Object.fromEntries(ps.map((p) => [p.id, cum[p.id] - top])); });
  const W = 460; const H = 230; const L = 40; const R = 14; const T = 10; const B = 24;
  const min = Math.min(-10, ...rows.flatMap((r) => Object.values(r)));
  const x = (i) => L + (played.length > 1 ? (i / (played.length - 1)) * (W - L - R) : (W - L - R) / 2);
  const y = (v) => T + (v / min) * (H - T - B);
  const ticks = [0, Math.round(min / 2), Math.round(min)];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}">
    <g class="grid">${ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')}</g>
    ${played.map((w, i) => `<text x="${x(i)}" y="${H - 6}" text-anchor="middle"><title>${esc(w.name)}</title>${w.no}</text>`).join('')}
    ${ps.map((p) => `<polyline fill="none" stroke="${p.color}" stroke-width="2.5" stroke-linejoin="round" points="${rows.map((r, i) => `${x(i)},${y(r[p.id])}`).join(' ')}"/>
      ${rows.map((r, i) => `<circle cx="${x(i)}" cy="${y(r[p.id])}" r="3.5" fill="${p.color}"><title>${esc(tname(p))} po weekendzie ${played[i].no}: ${r[p.id] ? r[p.id] : 'lider'}</title></circle>`).join('')}`).join('')}
  </svg>`;
}

// Kto prowadził po każdym weekendzie i ile weekendów jako lider
function leaderHistory(ps, played, an) {
  const cum = Object.fromEntries(ps.map((p) => [p.id, 0]));
  const led = Object.fromEntries(ps.map((p) => [p.id, 0]));
  const seq = played.map((w) => {
    for (const p of ps) cum[p.id] += an.wk[w.id][p.id];
    const top = Math.max(...ps.map((p) => cum[p.id]));
    const leaders = ps.filter((p) => cum[p.id] === top);
    for (const l of leaders) led[l.id]++;
    return { w, leaders };
  });
  return `<div class="leadseq">${seq.map((x) => `<div class="leadstep" title="${esc(x.w.name)}"><span class="muted xs">${x.w.no}</span>${x.leaders.map((p) => avatar(p, 'sm')).join('')}</div>`).join('')}</div>
    ${simpleBars([...ps].sort((a, b) => led[b.id] - led[a.id]).map((p) => [p, led[p.id]]), 'weekend. na 1. miejscu')}`;
}

// Wygrane pojedyncze konkursy (drużyna z największą liczbą punktów w konkursie)
function raceWins(ps, an) {
  const wins = Object.fromEntries(ps.map((p) => [p.id, 0]));
  for (const per of Object.values(an.rc)) {
    const best = Math.max(...ps.map((p) => per[p.id]));
    if (best <= 0) continue;
    for (const p of ps) if (per[p.id] === best) wins[p.id]++;
  }
  return [...ps].sort((a, b) => wins[b.id] - wins[a.id]).map((p) => [p, wins[p.id]]);
}

// Miejsca zawodników drużyn w konkursach (wszyscy zawodnicy drużyny, także rezerwowi)
function placesTable(ps) {
  const g = anG();
  const rows = ps.map((p) => {
    const ids = new Set((calc.teams[p.id] || []).filter((id) => g === 'ALL' || byId[id]?.gender === g));
    const c = { win: 0, pod: 0, t10: 0, t30: 0, starts: 0, sum: 0, qwin: 0 };
    for (const w of weekends) for (const r of w.races) {
      const res = results[r.id];
      if (!res || !countsForLeague(r, state.settings)) continue;
      for (const x of res.results) {
        if (!ids.has(x.id)) continue;
        if (r.category === 'QUA') { if (x.rank === 1) c.qwin++; continue; }
        c.starts++;
        if (!x.rank) continue;
        if (x.rank === 1) c.win++;
        if (x.rank <= 3) c.pod++;
        if (x.rank <= 10) c.t10++;
        if (x.rank <= 30) { c.t30++; c.sum += x.rank; }
      }
    }
    return { p, ...c };
  }).sort((a, b) => b.win - a.win || b.pod - a.pod || b.t10 - a.t10);
  return `<div class="tablewrap"><table>
    <thead><tr><th>Drużyna</th><th class="num" title="Zwycięstwa w konkursach">🥇</th><th class="num" title="Miejsca 1–3">Podia</th><th class="num">Top 10</th><th class="num">Top 30</th><th class="num hide-sm" title="Średnie miejsce w top 30">Śr. miejsce</th><th class="num hide-sm" title="Wygrane kwalifikacje">Kwal. 1.</th><th class="num hide-sm" title="Starty w konkursach">Starty</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${owner(r.p.id)}</td><td class="pts">${r.win}</td><td class="num"><b>${r.pod}</b></td><td class="num">${r.t10}</td><td class="num">${r.t30}</td>
      <td class="num hide-sm">${r.t30 ? fmt1(r.sum / r.t30) : '–'}</td><td class="num hide-sm">${r.qwin}</td><td class="num hide-sm">${r.starts}</td></tr>`).join('')}</tbody></table></div>`;
}

// Idealny skład: najlepszych 6 mężczyzn + 1 kobieta z drużyny w każdym weekendzie, najlepszy z nich jako kapitan
function potential(ps, played) {
  const rp = anRacePts();
  const rows = ps.map((p) => {
    const ids = calc.teams[p.id] || [];
    let best = 0; let got = 0;
    for (const w of played) {
      const sum = {};
      for (const r of w.races) {
        const pts = rp[r.id];
        if (!pts) continue;
        const mult = canTriple(r) && state.triples?.[p.id] === r.id ? TRIPLE : 1;
        for (const id of ids) sum[id] = (sum[id] || 0) + (pts.get(id)?.total || 0) * mult;
      }
      const top = (gen, n) => ids.filter((id) => byId[id]?.gender === gen).map((id) => sum[id] || 0).sort((a, b) => b - a).slice(0, n);
      const pick = [...top('M', TEAM.men), ...top('W', TEAM.women)];
      best += pick.reduce((t, v) => t + v, 0) + Math.max(0, ...pick);
      got += calc.byWeekend[w.id][p.id];
    }
    return { p, best, got, pct: best ? got / best : 0 };
  }).sort((a, b) => b.pct - a.pct);
  return `<div class="srcbars">${rows.map((r) => `<div class="srcrow"><div class="srcname">${owner(r.p.id)}</div>
    <div class="srcbar"><i style="width:${Math.max(0, r.pct) * 100}%;background:${r.p.color}"></i></div>
    <div class="srcnum"><b>${pctTxt(r.pct)}</b> <span class="muted xs">${r.got}/${r.best}</span></div></div>`).join('')}</div>`;
}

// Najczęstsi kapitanowie każdej drużyny
function captainsList(ps, played) {
  return `<div class="nations">${ps.map((p) => {
    const cnt = {};
    for (const w of played) {
      const c = lineupFor(state, weekends, w.id, p.id, calc.teams[p.id] || [], byId).captain;
      if (c) cnt[c] = (cnt[c] || 0) + 1;
    }
    const list = Object.entries(cnt).sort((a, b) => b[1] - a[1]);
    const miss = played.length - list.reduce((t, [, v]) => t + v, 0);
    return `<div class="nrow">${owner(p.id)}<div class="nchips">${list.map(([id, c]) => `<span class="chip">${esc(prettyName(athInfo(id, {}).name).last)} <b>×${c}</b></span>`).join('')}${miss ? `<span class="chip muted">bez kapitana <b>×${miss}</b></span>` : ''}</div></div>`;
  }).join('')}</div>`;
}

// Wartość rund draftu: średnio punktów zawodnika wybranego w danej rundzie
function roundValue(an) {
  const seq = snakeOrder(state.draftOrder);
  const g = anG();
  const val = (id) => (anMode() === 'clean' ? calc.raw[id] || 0 : an.ath[id] || 0);
  const rounds = {};
  state.picks.forEach((id, i) => {
    if (g !== 'ALL' && byId[id]?.gender !== g) return;
    const r = seq[i]?.round; if (!r) return;
    (rounds[r] = rounds[r] || []).push(val(id));
  });
  const rows = Object.entries(rounds).map(([r, v]) => [Number(r), v.reduce((t, x) => t + x, 0) / v.length, v.length]);
  const max = Math.max(1, ...rows.map(([, v]) => v));
  return `<div class="srcbars">${rows.map(([r, v, n]) => `<div class="srcrow"><div class="srcname"><b>Runda ${r}</b> <span class="muted xs">${n} zaw.</span></div>
    <div class="srcbar"><i style="width:${(Math.max(0, v) / max) * 100}%;background:var(--accent)"></i></div>
    <div class="srcnum"><b>${fmt1(v)}</b> <span class="muted xs">pkt</span></div></div>`).join('')}</div>`;
}

// Kraje: ile punktów ligi dali zawodnicy z danego kraju (zawodnicy z drużyn)
function nationPoints(an) {
  const by = {};
  for (const [id, v] of Object.entries(an.ath)) { const n = byId[id]?.nation || '?'; by[n] = (by[n] || 0) + v; }
  const rows = Object.entries(by).filter(([, v]) => v).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const max = Math.max(1, ...rows.map(([, v]) => Math.abs(v)));
  return `<div class="srcbars">${rows.map(([n, v]) => `<div class="srcrow"><div class="srcname">${flag(n)} ${esc(countryName(n) || n)}</div>
    <div class="srcbar"><i style="width:${(Math.abs(v) / max) * 100}%;background:var(--accent)"></i></div>
    <div class="srcnum"><b>${v}</b> <span class="muted xs">pkt</span></div></div>`).join('') || '<div class="muted small">—</div>'}</div>`;
}

// Najlepsze weekendy pojedynczych zawodników
function bestAthleteWeekends(an, played) {
  const rows = [];
  for (const w of played) for (const [id, v] of Object.entries(an.athW[w.id] || {})) if (v) rows.push({ id, v, w });
  rows.sort((a, b) => b.v - a.v);
  return `<div class="tablewrap"><table><tbody>${rows.slice(0, 10).map((x, i) => `<tr><td class="rank">${i + 1}</td>
    <td>${ath(x.id, { photo: true, gender: false })}<div class="under muted xs">${esc(x.w.name)} · ${owner(ownerOf(x.id))}</div></td><td class="pts">${x.v}</td></tr>`).join('') || '<tr><td class="muted">—</td></tr>'}</tbody></table></div>`;
}

// Wiek a punkty
function agePoints(an) {
  const groups = [['do 21', 0, 21], ['22–25', 22, 25], ['26–29', 26, 29], ['30–33', 30, 33], ['34+', 34, 99]];
  const rows = groups.map(([l, a, b]) => {
    const ids = anOwned(anG()).filter((id) => { const x = ageOf(id); return x != null && x >= a && x <= b; });
    return [l, ids.reduce((t, id) => t + (an.ath[id] || 0), 0), ids.length];
  });
  const max = Math.max(1, ...rows.map(([, v]) => Math.abs(v)));
  return `<div class="srcbars">${rows.map(([l, v, n]) => `<div class="srcrow"><div class="srcname"><b>${l}</b> <span class="muted xs">${n} zaw.</span></div>
    <div class="srcbar"><i style="width:${(Math.abs(v) / max) * 100}%;background:var(--accent)"></i></div>
    <div class="srcnum"><b>${v}</b> <span class="muted xs">${n ? `${fmt1(v / n)}/zaw.` : ''}</span></div></div>`).join('')}</div>`;
}

// Zawodnicy bez punktów dla drużyny
function zeroes(ps, an) {
  const g = anG();
  return `<div class="nations">${ps.map((p) => {
    const z = (calc.teams[p.id] || []).filter((id) => (g === 'ALL' || byId[id]?.gender === g) && !(an.ath[id] || 0));
    return `<div class="nrow">${owner(p.id)}<div class="nchips">${z.map((id) => `<span class="chip">${flag(byId[id]?.nation)}${esc(prettyName(athInfo(id, {}).name).last)}</span>`).join('') || '<span class="muted xs">wszyscy punktują 💪</span>'}</div></div>`;
  }).join('')}</div>`;
}

// Kto ciągnie drużynę: udział najlepszego zawodnika w punktach drużyny
function carry(ps, an) {
  const rows = ps.map((p) => {
    const ids = (calc.teams[p.id] || []).filter((id) => an.ath[id]);
    const top = ids.sort((a, b) => an.ath[b] - an.ath[a])[0];
    const tot = ids.reduce((t, id) => t + an.ath[id], 0);
    return { p, top, v: top ? an.ath[top] : 0, share: tot > 0 && top ? an.ath[top] / tot : 0 };
  }).sort((a, b) => b.share - a.share);
  return rows.map((r) => `<div class="player"><div class="grow">${r.top ? ath(r.top, { photo: true, gender: false }) : '—'}<div class="under muted xs">${owner(r.p.id)} · ${r.v} pkt</div></div><span class="ptspill">${pctTxt(r.share)}</span></div>`).join('');
}

// Aktywność menedżerów: ile razy ustawiony skład, zmiany składu i kapitana
function managerActivity(ps) {
  const rows = ps.map((p) => {
    let set = 0; let swaps = 0; let capCh = 0; let prev = null;
    for (const w of weekends) {
      const l = state.lineups?.[w.id]?.[p.id];
      if (l) set++;
      const cur = lineupFor(state, weekends, w.id, p.id, calc.teams[p.id] || [], byId);
      if (prev && weekendStatus(w) !== 'next') {
        swaps += cur.starters.filter((id) => !prev.starters.includes(id)).length;
        if (cur.captain && prev.captain && cur.captain !== prev.captain) capCh++;
      }
      if (weekendStatus(w) === 'past' || weekendStatus(w) === 'live') prev = cur;
    }
    return { p, set, swaps, capCh, triple: !!state.triples?.[p.id] };
  }).sort((a, b) => b.set - a.set || b.swaps - a.swaps);
  return `<div class="tablewrap"><table>
    <thead><tr><th>Drużyna</th><th class="num" title="Weekendy z ręcznie ustawionym składem">Ustawione</th><th class="num" title="Ilu zawodników wstawiono z ławki">Zmiany</th><th class="num" title="Zmiany kapitana między weekendami">Zm. kapitana</th><th class="num">×${TRIPLE}</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${owner(r.p.id)}</td><td class="num"><b>${r.set}</b></td><td class="num">${r.swaps}</td><td class="num">${r.capCh}</td><td class="num">${r.triple ? '✔' : '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div>`;
}

// Skuteczność rezerwowych i składu: punkty na zawodnika w składzie
function perStarter(ps, played, an) {
  const rows = ps.map((p) => {
    let n = 0;
    for (const w of played) n += lineupFor(state, weekends, w.id, p.id, calc.teams[p.id] || [], byId).starters.filter((id) => anG() === 'ALL' || byId[id]?.gender === anG()).length;
    return [p, n ? an.team[p.id] / n : 0];
  }).sort((a, b) => b[1] - a[1]);
  return simpleBars(rows, 'pkt/zaw./weekend', true);
}


function seasonAnalytics(ps, played) {
  const src = {};
  const bench = {};
  const capt = {};
  for (const p of ps) {
    src[p.id] = { place: 0, longest: 0, quali: 0, record: 0, captain: 0, triple: 0, penalty: 0 };
    bench[p.id] = 0;
    capt[p.id] = { pts: 0, races: 0, top10: 0, pens: 0 };
  }
  let bestWeekend = null;
  let longest = null;
  for (const w of played) {
    for (const p of ps) {
      const v = calc.byWeekend[w.id][p.id];
      if (!bestWeekend || v > bestWeekend.v) bestWeekend = { v, p, w };
    }
    for (const r of w.races) {
      const res = results[r.id];
      if (!res || !countsForLeague(r, state.settings)) continue;
      if (isMain(r)) {
        for (const x of res.results) for (const j of x.jumps || []) if (!longest || j > longest.d) longest = { d: j, id: x.id, name: x.name, r };
      }
      const pts = racePoints(r, res, state.settings, recordIds(state, r.id, res));
      const rank = Object.fromEntries(res.results.map((x) => [x.id, x.rank]));
      for (const p of ps) {
        const e = calc.byRace[r.id]?.[p.id];
        if (!e) continue;
        const mult = e.triple ? TRIPLE : 1;
        for (const a of e.athletes) {
          const b = a.base;
          const s = src[p.id];
          s.place += b.place; s.longest += b.longest; s.quali += b.quali; s.record += b.record;
          if (a.captain) s.captain += b.total;
          s.triple += b.total * (a.captain ? 2 : 1) * (mult - 1);
        }
        src[p.id].penalty += e.penalty;
        const l = lineupFor(state, weekends, w.id, p.id, calc.teams[p.id] || [], byId);
        for (const id of calc.teams[p.id] || []) if (!l.starters.includes(id)) bench[p.id] += pts.get(id)?.total || 0;
        if (l.captain && isMain(r) && byId[l.captain]?.gender === r.gender) {
          const c = capt[p.id];
          c.races++;
          if (rank[l.captain] && rank[l.captain] <= 10) c.top10++;
          if (e.penalty) c.pens++;
          c.pts += (pts.get(l.captain)?.total || 0) * mult;
        }
      }
    }
  }
  return { src, bench, capt, bestWeekend, longest };
}

function kpis(st, played, an, ps) {
  const races = played.reduce((t, w) => t + w.races.filter((r) => results[r.id] && isMain(r)).length, 0);
  const tile = (v, l, sub = '') => `<div class="card stat kpi"><div class="v">${v}</div><div class="l">${l}</div>${sub ? `<div class="muted xs">${sub}</div>` : ''}</div>`;
  const bw = st.bestWeekend;
  const lj = st.longest;
  return `<div class="grid kpis">
    ${tile(`${played.length}<small>/${weekends.length}</small>`, 'rozegrane weekendy')}
    ${tile(races, 'konkursów z wynikami')}
    ${tile(bw && bw.v > 0 ? bw.v : '–', 'rekord weekendu', bw && bw.v > 0 ? `${esc(tname(bw.p))} · ${esc(bw.w.name)}` : 'jeszcze brak')}
    ${tile(lj ? `${lj.d}<small> m</small>` : '–', 'najdłuższy skok sezonu', lj ? `${esc(prettyName(athInfo(lj.id, { name: lj.name }).name).last)} · ${esc(lj.r.place)}` : 'jeszcze brak')}
    ${an ? kpiExtra(an, ps, tile) : ''}
  </div>`;
}

// dodatkowe kafelki: lider wg filtra, najlepszy zawodnik, udział bonusów
function kpiExtra(an, ps, tile) {
  const lead = [...ps].sort((a, b) => an.team[b.id] - an.team[a.id])[0];
  const mvp = Object.entries(an.ath).sort((a, b) => b[1] - a[1])[0];
  const avg = ps.length ? ps.reduce((t, p) => t + an.team[p.id], 0) / ps.length : 0;
  return `${tile(lead && an.team[lead.id] ? an.team[lead.id] : '–', `lider${anGLabel()}`, lead && an.team[lead.id] ? esc(tname(lead)) : 'jeszcze brak')}
    ${tile(mvp && mvp[1] ? mvp[1] : '–', `MVP${anGLabel()}`, mvp && mvp[1] ? esc(prettyName(athInfo(mvp[0], {}).name).last) : 'jeszcze brak')}
    ${tile(fmt1(avg), 'średnio na drużynę', ({ total: 'punkty ligi', clean: 'na czysto', bonus: 'same bonusy' })[anMode()])}`;
}

const legend = (ps) => `<div class="legend" style="margin:.4rem 0 .6rem">${ps.map((p) => `<span><i style="background:${p.color}"></i>${esc(tname(p))}</span>`).join('')}</div>`;

function groupedBars(ps, played, an) {
  const W = 460; const H = 230; const L = 36; const B = 24; const T = 8;
  const max = Math.max(10, ...played.flatMap((w) => ps.map((p) => an.wk[w.id][p.id])));
  const gw = (W - L) / played.length;
  const bw = Math.max(2, Math.min(18, (gw - 6) / ps.length));
  const y = (v) => T + (1 - Math.max(0, v) / max) * (H - T - B);
  const ticks = [0, Math.round(max / 2), max];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}">
    <g class="grid">${ticks.map((v) => `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')}</g>
    ${played.map((w, i) => {
      const x0 = L + i * gw + (gw - bw * ps.length) / 2;
      return ps.map((p, k) => { const v = an.wk[w.id][p.id]; return `<rect x="${x0 + k * bw}" y="${y(v)}" width="${bw - 1}" height="${Math.max(0, H - B - y(v))}" rx="2" fill="${p.color}"><title>${esc(tname(p))} · ${esc(w.name)}: ${v} pkt</title></rect>`; }).join('')
        + `<text x="${L + i * gw + gw / 2}" y="${H - 8}" text-anchor="middle"><title>${esc(w.name)}</title>${w.no}</text>`;
    }).join('')}
  </svg>`;
}

function bumpChart(ps, played, an) {
  const W = 460; const H = 230; const L = 30; const R = 14; const T = 14; const B = 24;
  const n = ps.length;
  const cum = Object.fromEntries(ps.map((p) => [p.id, 0]));
  const ranks = played.map((w) => {
    for (const p of ps) cum[p.id] += an.wk[w.id][p.id];
    const order = [...ps].sort((a, b) => cum[b.id] - cum[a.id]);
    return Object.fromEntries(order.map((p, i) => [p.id, i + 1]));
  });
  const x = (i) => L + (played.length > 1 ? (i / (played.length - 1)) * (W - L - R) : (W - L - R) / 2);
  const y = (rk) => T + ((rk - 1) / Math.max(1, n - 1)) * (H - T - B);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}">
    <g class="grid">${ps.map((_, i) => `<line x1="${L}" x2="${W - R}" y1="${y(i + 1)}" y2="${y(i + 1)}"/><text x="${L - 8}" y="${y(i + 1) + 4}" text-anchor="end">${i + 1}.</text>`).join('')}</g>
    ${played.map((w, i) => `<text x="${x(i)}" y="${H - 6}" text-anchor="middle"><title>${esc(w.name)}</title>${w.no}</text>`).join('')}
    ${ps.map((p) => `<polyline fill="none" stroke="${p.color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" points="${ranks.map((rk, i) => `${x(i)},${y(rk[p.id])}`).join(' ')}"/>
      ${ranks.map((rk, i) => `<circle cx="${x(i)}" cy="${y(rk[p.id])}" r="4" fill="${p.color}"><title>${esc(tname(p))} · po weekendzie ${played[i].no}: ${rk[p.id]}. miejsce</title></circle>`).join('')}`).join('')}
  </svg>`;
}

function sourceBars(ps, st) {
  const parts = [['place', 'miejsca', '#1f6feb'], ['longest', 'najdłuższy skok', '#12a594'], ['quali', 'wygrane kwal.', '#8e4ec6'],
    ['record', 'rekord skoczni', '#c38b00'], ['captain', 'kapitan', '#f59e0b'], ['triple', '×3', '#e54d9e']];
  const max = Math.max(1, ...ps.map((p) => parts.reduce((t, [k]) => t + st.src[p.id][k], 0)));
  return `<div class="legend" style="margin-bottom:.8rem">${parts.map(([, l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join('')}<span><i style="background:var(--bad)"></i>kary</span></div>
    <div class="srcbars">${ps.map((p) => {
      const s = st.src[p.id];
      const tot = parts.reduce((t, [k]) => t + s[k], 0);
      return `<div class="srcrow"><div class="srcname">${owner(p.id)}</div>
        <div class="srcbar">${parts.map(([k, l, c]) => (s[k] ? `<i style="width:${(s[k] / max) * 100}%;background:${c}" title="${l}: ${s[k]} pkt"></i>` : '')).join('')}</div>
        <div class="srcnum"><b>${tot}</b>${s.penalty ? ` <span style="color:var(--bad)">${s.penalty}</span>` : ''}</div></div>`;
    }).join('')}</div>`;
}

function simpleBars(rows, unit, decimals = false) {
  const max = Math.max(1, ...rows.map(([, v]) => v || 0));
  return `<div class="srcbars">${rows.map(([p, v]) => `<div class="srcrow"><div class="srcname">${owner(p.id)}</div>
    <div class="srcbar"><i style="width:${((v || 0) / max) * 100}%;background:${p.color}"></i></div>
    <div class="srcnum"><b>${v == null ? '–' : decimals ? fmt1(v) : v}</b> <span class="muted xs">${unit}</span></div></div>`).join('')}</div>`;
}

function mvpTable(an) {
  const top = Object.entries(an.ath).filter(([, v]) => v).sort((a, b) => b[1] - a[1]).slice(0, 10);
  return `<div class="tablewrap"><table><tbody>${top.map(([id, v], i) => `<tr><td class="rank">${i < 3 ? `<span class="medal m${i + 1}">${i + 1}</span>` : i + 1}</td>
    <td>${ath(id, { photo: true, gender: false })}<div class="under">${owner(ownerOf(id))}</div></td><td class="pts">${v}</td></tr>`).join('') || '<tr><td class="muted">—</td></tr>'}</tbody></table></div>`;
}

function captainTable(ps, st) {
  return `<div class="tablewrap"><table>
    <thead><tr><th>Drużyna</th><th class="num" title="Punkty zdobyte przez kapitanów (z mnożnikiem kapitana)">Pkt kapitanów</th><th class="num" title="W ilu konkursach kapitan był w top 10">Top 10</th><th class="num" title="Kary za kapitana poza top 30">Kary</th></tr></thead>
    <tbody>${ps.map((p) => { const c = st.capt[p.id]; return `<tr><td>${owner(p.id)}</td><td class="pts">${c.pts * 2}</td>
      <td class="num">${c.races ? `${c.top10}/${c.races} <span class="muted xs">(${Math.round((c.top10 / c.races) * 100)}%)</span>` : '–'}</td>
      <td class="num" style="color:${c.pens ? 'var(--bad)' : 'inherit'}">${c.pens}</td></tr>`; }).join('')}</tbody></table></div>`;
}

function draftValue(an) {
  const seq = snakeOrder(state.draftOrder);
  const g = anG();
  const val = (id) => (anMode() === 'clean' ? calc.raw[id] || 0 : an.ath[id] || 0);
  const picks = state.picks.map((id, i) => ({ id, no: i + 1, round: seq[i]?.round, pid: seq[i]?.pid, pts: val(id) })).filter((x) => g === 'ALL' || byId[x.id]?.gender === g);
  const steals = picks.filter((x) => x.round >= 5).sort((a, b) => b.pts - a.pts).slice(0, 5);
  const busts = picks.filter((x) => x.round <= 2).sort((a, b) => a.pts - b.pts).slice(0, 5);
  const row = (x) => `<div class="player"><div class="grow">${ath(x.id, { photo: true, gender: false })}<div class="under muted xs">wybór ${x.no} · ${esc(pname(x.pid))}</div></div><span class="ptspill">${x.pts} pkt</span></div>`;
  return `<div class="sect">Najlepsze wybory z dalszych rund (5+)</div>${steals.map(row).join('') || '<div class="muted small">—</div>'}
    <div class="sect">Rozczarowania z pierwszych rund (1–2)</div>${busts.map(row).join('') || '<div class="muted small">—</div>'}
    <p class="muted xs" style="margin-top:.6rem">${anMode() === 'clean' ? 'Punkty ligi zawodnika w sezonie (bez kapitana i ×3), niezależnie od składu.' : anMode() === 'bonus' ? 'Bonusy (kapitan, ×3, kary), które zawodnik dał drużynie.' : 'Punkty, które zawodnik dał drużynie (z kapitanem i ×3).'}</p>`;
}

function nationsTable(ps) {
  return `<div class="nations">${ps.map((p) => {
    const cnt = {};
    for (const id of calc.teams[p.id] || []) { const n = byId[id]?.nation || '?'; cnt[n] = (cnt[n] || 0) + 1; }
    const list = Object.entries(cnt).sort((a, b) => b[1] - a[1]);
    return `<div class="nrow">${owner(p.id)}<div class="nchips">${list.map(([n, c]) => `<span class="chip">${flag(n)}${esc(n)} <b>${c}</b></span>`).join('')}</div></div>`;
  }).join('')}</div>`;
}

// ================================================================ nagrody

function nagrody() {
  const ps = [...state.participants].sort((a, b) => calc.totals[b.id] - calc.totals[a.id]);
  const played = weekends.some((w) => w.races.some((r) => results[r.id]));
  const leader = played && ps.length ? ps[0] : null;
  return `<div class="page-head"><div><h1>Nagrody</h1><div class="sub">O co gramy w sezonie ${seasonLabel(calendar.season)}</div></div></div>
  <div class="card prize">
    <figure><img src="img/nagroda.webp" alt="Uścisk dłoni prezesa"></figure>
    <div class="prize-body">
      <div class="eyebrow">🏆 Nagroda główna</div>
      <div class="prize-title">Uścisk dłoni prezesa</div>
      <p class="muted">Dla zwycięzcy ligi po ostatnim konkursie sezonu. Wręczenie osobiste, uścisk mocny, bez zbędnych formalności.</p>
      <div class="prize-now">${leader
        ? `${avatar(leader)}<div><span class="muted xs">Na dziś po nagrodę jedzie</span><b>${esc(tname(leader))}</b><small>${esc(leader.name)} · ${calc.totals[leader.id]} pkt</small></div>`
        : `${icon('clock')}<div><span class="muted xs">Na dziś po nagrodę jedzie</span><b>jeszcze nikt</b><small>wszystko rozstrzygnie się na skoczniach</small></div>`}</div>
    </div>
  </div>`;
}

function zasady() {
  const c = scoringSettings(state?.settings || {});
  const champsOn = state?.settings?.countChamps !== false;
  const pts = c.placePoints;
  const sec = (title, ic, body) => `<div class="card"><div class="row" style="margin-bottom:.6rem">${icon(ic)}<h3>${title}</h3></div>${body}</div>`;
  const li = (items) => `<ul class="rules">${items.map((x) => `<li>${x}</li>`).join('')}</ul>`;
  return `<div class="page-head"><div><h1>Zasady</h1><div class="sub">Wszystko, co trzeba wiedzieć o lidze — wartości aktualne dla tej ligi</div></div></div>
  <div class="grid-2">
    <div class="stack">
      ${sec('Drużyna i draft', 'team', li([
        `Każdy gracz ma <b>${TEAM_SIZE} zawodników</b>: ${TEAM.men} mężczyzn i ${TEAM.women} kobietę w składzie + ${TEAM.reserves} rezerwowych (dowolnej płci).`,
        'Draft metodą <b>snake</b>: kolejność 1–2–3, potem 3–2–1 i tak na zmianę.',
        'Jeśli w trakcie draftu ktoś wyjdzie albo straci internet, <b>draft się wstrzymuje</b> i czeka, aż wróci — potem rusza sam.',
        'Draft rusza dopiero, gdy liga jest pełna i <b>wszyscy gracze są w poczekalni</b> (mają otwartą zakładkę Draft) — każdy wybiera na żywo.',
        '<b>Kolejność losuje aplikacja</b> w chwili startu draftu. Wynik z godziną losowania widzą wszyscy, a każde ponowne losowanie (po resecie draftu) zostaje w historii.',
        'Każdy zawodnik może trafić tylko do jednej drużyny. Do wyboru są wszyscy aktywni skoczkowie z bazy FIS.',
        'Punkty zdobywają tylko zawodnicy ze składu — rezerwowi nie. Przed każdym weekendem możesz wstawić rezerwowego za zawodnika tej samej płci.',
      ]))}
      ${sec('Kapitan', 'star', li([
        'Wybierasz <b>kapitana</b> spośród zawodników w składzie. Zostaje nim <b>także w kolejnych weekendach</b>, dopóki go nie zmienisz — tak samo jak skład.',
        'Kapitan zdobywa <b>×2</b> punkty za wszystko w danym weekendzie.',
        `<b>Kara −${c.penalty} pkt</b>, gdy kapitan skończy konkurs poza czołową 30 — także gdy odpadnie w kwalifikacjach lub nie wystartuje. Dotyczy konkursów jego płci (PŚ i MŚ), nie kwalifikacji.`,
        'Kapitana nie można zmienić w trakcie weekendu; przed każdym kolejnym możesz wybrać innego.',
      ]))}
      ${sec(`Mnożnik ×${TRIPLE}`, 'star', li([
        `<b>Raz w sezonie</b> wybierasz jeden konkurs, w którym wszystkie punkty Twojej drużyny są mnożone <b>×${TRIPLE}</b> (razem z kapitanem i karą).`,
        'Tylko konkursy Pucharu Świata — nie działa na kwalifikacje ani na Mistrzostwa Świata.',
        'Można go ustawić lub zmienić <b>do startu wybranego konkursu</b> (zakładka Drużyny). Potem jest wykorzystany.',
      ]))}
      ${sec('Terminy', 'clock', li([
        'Skład i kapitan blokują się <b>osobno dla każdej płci</b>: kobieta w składzie (i kapitan-kobieta) <b>minutę przed pierwszym startem kobiet</b> w weekendzie, mężczyźni <b>minutę przed pierwszym startem mężczyzn</b> (od weekendu 27–29.11.2026; wcześniej wszystko razem przed kwalifikacjami mężczyzn) (godzina z FIS; dopóki FIS jej nie poda — o północy przed pierwszym dniem).',
        'Weekend to zawody mężczyzn i kobiet rozgrywane w tych samych dniach (np. Ruka + Hinzenbach).',
        'Mistrzostwa Świata trwają dwa weekendy — to dwie osobne rundy, w każdej możesz mieć innego kapitana.',
      ]))}
    </div>
    <div class="stack">
      ${sec('Punkty za miejsce — Puchar Świata', 'trophy', `<p class="small muted" style="margin-bottom:.6rem">Jak w klasyfikacji PŚ FIS:</p>
        <div class="ptsgrid">${pts.map((v, i) => `<span><b>${i + 1}.</b> ${v}</span>`).join('')}</div>`)}
      ${sec('Mistrzostwa Świata', 'star', `${li([
        `🥇 Złoto <b>${c.champ.gold}</b> · 🥈 Srebro <b>${c.champ.silver}</b> · 🥉 Brąz <b>${c.champ.bronze}</b>`,
        `Miejsca 4–10: <b>${c.champ.top10}</b> pkt`,
        'Bonusy, kapitan i kara za kapitana poza top 30 działają tak samo jak w PŚ. <b>Mnożnika ×3 na MŚ nie można użyć.</b>',
      ])}${champsOn ? '' : '<div class="warnline">W tej lidze MŚ nie liczą się do punktacji (ustawienie admina).</div>'}`)}
      ${sec('Bonusy', 'ruler', `${li([
        `Zwycięstwo w kwalifikacjach: <b>+${c.bonus.quali}</b>`,
        `Najdłuższy skok konkursu: <b>+${c.bonus.longest}</b> — tylko konkurs główny (wszystkie serie); przy remisie obaj dostają punkty.`,
        `Rekord skoczni: <b>+${c.bonus.record}</b> — w konkursie i w kwalifikacjach. Wyrównanie rekordu się nie liczy.`,
        'Bonusy sumują się z punktami za miejsce.',
      ])}`)}
      ${sec('Kwalifikacje', 'list', li([
        'W kwalifikacjach <b>nie ma punktów za miejsce</b>.',
        `Liczy się tylko zwycięzca kwalifikacji (+${c.bonus.quali}) i rekord skoczni (+${c.bonus.record}).`,
      ]))}
      ${sec('Skąd są wyniki', 'globe', li([
        'Wyniki, odległości, kwalifikacje i listy startowe pobierane są automatycznie z Berkutschi (berkutschi.com) co ok. 15 minut.',
        'Dni i godziny startu pochodzą z oficjalnych programów zawodów FIS. W aplikacji zawsze w czasie polskim.',
        'Rekord skoczni liczony jest z danych skoczni i wyników sezonu; admin może go poprawić, jeśli skok nie został uznany.',
        'Liczą się tylko konkursy indywidualne — bez drużynówek, duetów i mikstów.',
      ]))}
    </div>
  </div>`;
}

// ================================================================ więcej (telefon)

function wiecej() {
  const items = [['gry', `Kącik gier${myGameTurns() ? ` <span class="tag acc">${myGameTurns()}</span>` : ''}`, 'game'], ['analityka', 'Analityka', 'chart'], ['zasady', 'Zasady', 'info'], ['nagrody', 'Nagrody', 'trophy'], ['draft', 'Draft', 'draft'], ['zawodnicy', 'Zawodnicy', 'list'], ['puchar', 'Puchar Świata', 'globe']];
  if (isAdmin()) items.push(['admin', 'Panel admina', 'settings']);
  return `<div class="page-head"><h1>Więcej</h1></div>
    <div class="card menu" style="position:static;box-shadow:none;min-width:0">
      ${items.map(([k, l, i]) => `<a href="#${k}">${icon(i)}${l}</a>`).join('')}
      <hr>
      ${me() ? `<button data-action="profile">${icon('user')}Moja drużyna i zdjęcie</button>` : ''}
      <button data-action="changePass">${icon('key')}Zmień hasło</button>
      <button data-action="logout">${icon('logout')}Wyloguj</button>
    </div>`;
}

// ================================================================ admin

function adminView() {
  const ph = phase();
  const s = state.settings;
  const bonus = { ...DEFAULT_BONUS, ...(s.bonus || {}) };
  const cfg = scoringSettings(s);
  const total = state.draftOrder.length * TEAM_SIZE;
  return `<div class="page-head"><div><h1>Panel admina</h1><div class="sub">${esc(state.setup.leagueName)} · ${ph === 'signup' ? 'zapisy otwarte' : ph === 'draft' ? `draft w toku (${state.picks.length}/${total})` : 'sezon trwa'}</div></div></div>
  <div class="grid-2">
    <div class="stack">
      <div class="card">
        <div class="row" style="margin-bottom:.6rem"><h3>Gracze</h3><span class="spacer"></span>
          <span class="tag ${state.participants.length >= maxPlayers() ? 'good' : ''}">${state.participants.length} / ${maxPlayers()}</span>
          ${ph === 'signup' ? '<button class="sm" data-action="setMax">Zmień liczbę</button>' : ''}</div>
        ${(ph === 'signup' ? state.participants.map((p) => p.id) : state.draftOrder).map((pid, i) => {
          const p = P(pid);
          return `<div class="player">${ph === 'signup' ? '' : `<b class="muted" style="width:1.2rem">${i + 1}.</b>`}${avatar(p, 'sm')}<span class="ath"><span class="nm">${esc(tname(p))} <span class="muted xs">· ${esc(p.name)}</span></span></span>
            <span class="spacer"></span>
            <button class="icon ghost" data-action="resetPass" data-id="${p.id}" title="Ustaw nowe hasło">${icon('key')}</button>
            ${ph === 'signup' ? `<button class="icon ghost danger" data-action="removeP" data-id="${p.id}" title="Usuń">${icon('trash')}</button>` : ''}
          </div>`;
        }).join('') || '<div class="muted small">Nikt jeszcze nie dołączył. Wyślij znajomym link do strony i kod zaproszenia.</div>'}
        <div class="row" style="margin-top:1rem">
          <button class="sm" data-action="addP">${icon('plus')}Załóż konto graczowi</button>
        </div>
      </div>
      <div class="card">
        <h3 style="margin-bottom:.4rem">Draft</h3>
        ${ph === 'signup' ? `<p class="muted small" style="margin-bottom:1rem">Rozpoczęcie draftu zamyka zapisy. <b>Kolejność wylosuje aplikacja</b> w chwili startu — wynik i godzinę losowania zobaczą wszyscy gracze.</p>
          ${lobbyCard(true)}`
        : `<p class="muted small" style="margin-bottom:1rem">${ph === 'draft' ? `Wybrano ${state.picks.length} z ${total}.` : 'Draft zakończony.'} Jako admin możesz wybierać za innych w zakładce Draft.</p>
          <div class="row"><button data-action="undo" ${state.picks.length ? '' : 'disabled'}>${icon('undo')}Cofnij ostatni wybór</button>
          <button class="danger" data-action="resetDraft">${icon('trash')}Zresetuj draft</button></div>`}
      </div>
    </div>
    <div class="stack">
      <div class="card">
        <h3 style="margin-bottom:.3rem">Punktacja</h3>
        <p class="muted small" style="margin-bottom:.8rem">Punkty za miejsca 1, 2, 3… (domyślnie punktacja PŚ FIS). Zmiana przelicza cały sezon.</p>
        <label class="field"><span>Punkty za miejsca</span><textarea id="placePts">${(s.placePoints || FIS_POINTS).join(', ')}</textarea></label>
        <div class="grid-3" style="gap:.6rem">
          <label class="field"><span>Wygrane kwalifikacje</span><input id="bQ" type="number" value="${bonus.quali}"></label>
          <label class="field"><span>Najdłuższy skok</span><input id="bL" type="number" value="${bonus.longest}"></label>
          <label class="field"><span>Rekord skoczni</span><input id="bR" type="number" value="${bonus.record}"></label>
        </div>
        <div class="grid-3" style="gap:.6rem">
          <label class="field"><span>Kara: kapitan poza top 30</span><input id="pen" type="number" value="${cfg.penalty}"></label>
        </div>
        <label class="field"><span>Mistrzostwa Świata — złoto, srebro, brąz, miejsca 4–10</span>
          <div class="grid-3" style="gap:.6rem;grid-template-columns:repeat(4,1fr)">
            <input id="cG" type="number" value="${cfg.champ.gold}" title="Złoto"><input id="cS" type="number" value="${cfg.champ.silver}" title="Srebro">
            <input id="cB" type="number" value="${cfg.champ.bronze}" title="Brąz"><input id="cT" type="number" value="${cfg.champ.top10}" title="Miejsca 4–10"></div></label>
        <label class="check" style="margin-bottom:1rem"><input type="checkbox" id="countChamps" ${s.countChamps !== false ? 'checked' : ''}>Mistrzostwa Świata liczą się do punktacji ligi (tak samo jak konkursy PŚ, z kapitanem i bonusami)</label>
        <div class="row"><button class="primary" data-action="saveScoring">${icon('check')}Zapisz</button><button class="ghost" data-action="resetScoring">Przywróć domyślne</button></div>
      </div>
      <div class="card">
        <h3 style="margin-bottom:.8rem">Liga</h3>
        <div class="invite"><span class="muted small">Kod zaproszenia</span><b>${esc(state.setup.invite || '—')}</b>
          <button class="sm" data-action="changeInvite">Zmień</button></div>
        <p class="muted xs" style="margin:.4rem 0 .9rem">Bez kodu nikt nie założy konta. Po starcie draftu konta zakłada już tylko admin.</p>
        <div class="row"><button data-action="renameLeague">Zmień nazwę ligi</button><button data-action="changePass">${icon('key')}Zmień hasło admina</button></div>
      </div>
      <div class="card">
        <h3 style="margin-bottom:.3rem">Kopia zapasowa</h3>
        <p class="muted small" style="margin-bottom:.8rem">Zapisz stan ligi (gracze, draft, składy) do pliku — na wszelki wypadek.</p>
        <div class="row"><button data-action="export">${icon('download')}Pobierz</button>
          <label class="btn">${icon('upload')}Wczytaj z pliku<input type="file" id="importFile" accept=".json" hidden></label>
          <span class="spacer"></span><button class="danger" data-action="deleteLeague">${icon('trash')}Usuń ligę</button></div>
      </div>
    </div>
  </div>`;
}

// ================================================================ akcje

function setSession(s) { session = s; LS.set(SESSION_KEY, s); }

function newParticipant(s, username, passHash, team = '') {
  const n = username.trim();
  if (!USER_RE.test(n)) fail('Login: 3–20 znaków, litery, cyfry, kropka, myślnik lub podkreślnik');
  if (n.toLowerCase() === s.setup.adminUser.toLowerCase()) fail('Ten login jest zajęty');
  if (s.participants.some((p) => p.name.toLowerCase() === n.toLowerCase())) fail('Ten login jest zajęty');
  if (s.setup.maxPlayers && s.participants.length >= s.setup.maxPlayers) fail(`Liga jest pełna (${s.setup.maxPlayers} graczy)`);
  const used = new Set(s.participants.map((p) => p.color));
  const color = COLORS.find((c) => !used.has(c)) || COLORS[s.participants.length % COLORS.length];
  const t = String(team || '').trim().slice(0, 30) || n;
  if (s.participants.some((p) => tname(p).toLowerCase() === t.toLowerCase())) fail('Drużyna o tej nazwie już jest w lidze');
  const p = { id: 'p' + randomId(6), name: n, team: t, passHash, color, joined: new Date().toISOString() };
  s.participants.push(p);
  s.draftOrder.push(p.id);
  return p;
}

const forms = {
  async joinGame(f, err) {
    const m = me();
    if (!m) return err('Dołączyć mogą gracze ligi');
    const code = String(f.code || '').trim().toUpperCase();
    let id;
    const ok = await save((s) => {
      const g = Object.values(s.games || {}).find((x) => x.code === code && x.status === 'lobby');
      if (!g) fail('Nie ma otwartej gry z takim kodem');
      if (g.x === m.id) fail('To Twoja gra – wyślij kod komuś innemu');
      const [x, o] = Math.random() < 0.5 ? [g.x, m.id] : [m.id, g.x];
      Object.assign(g, { x, o, status: 'play', updated: new Date().toISOString() });
      id = g.id;
      return s;
    });
    if (ok) location.hash = `#gra/${id}`;
  },
  async tttMove(f, err) {
    const g = getGame(f.g);
    const i = Number(f.i);
    if (!g) return err('Nie ma takiej gry');
    const q = skNorm(f.q);
    const pool = tttPool();
    const hit = pool.find((a) => skNorm(skLabel(a)) === q) || (pool.filter((a) => skNorm(skLabel(a)).includes(q)).length === 1 && pool.find((a) => skNorm(skLabel(a)).includes(q)));
    if (!hit) return err('Wybierz zawodnika z listy podpowiedzi');
    if (g.cells.some((c) => c?.a === hit.id)) return err('Ten zawodnik już jest na planszy');
    let ok = false;
    const saved = await tttUpdate(f.g, (gg, p) => {
      if (gg.turn !== p) fail('Teraz ruch rywala');
      if (gg.cells[i]) fail('To pole jest już zajęte');
      ok = tttFits(hit, gg.rows[Math.floor(i / 3)], gg.cols[i % 3]);
      if (ok) { gg.cells[i] = { p, a: hit.id }; gg.passes = 0; gg.log.push({ k: 'move', p, cell: i, a: hit.id }); }
      else gg.log.push({ k: 'miss', p, cell: i, a: hit.id });
      tttNextTurn(gg);
    });
    if (!saved) return;
    ui.tttCell = { ...(ui.tttCell || {}), [f.g]: null };
    toast(ok ? `${prettyName(hit.name).last} — dobrze! Pole Twoje.` : `${prettyName(hit.name).last} nie pasuje — ruch przechodzi na rywala.`, ok ? 'ok' : 'warn');
    render();
  },
  async cmp(f, err) {
    const q = skNorm(f.q);
    const list = [...profIndex].map((x) => byId[x]).filter(Boolean);
    const hit = list.find((x) => skNorm(skLabel(x)) === q) || (list.filter((x) => skNorm(skLabel(x)).includes(q)).length === 1 && list.find((x) => skNorm(skLabel(x)).includes(q)));
    if (!hit) return err('Wybierz zawodnika z listy podpowiedzi');
    ui.cmp = { ...(ui.cmp || {}), [f.id]: hit.id };
    render();
  },
  async skokA(f, err) { skGuessA(f.g, err); },
  async skokH(f, err) { skGuessH(f.g, err); },
  async skokK(f, err) { skGuessK(f.g, err); },
  async create(f, err) {
    if (!USER_RE.test(f.user.trim())) return err('Login: 3–20 znaków, litery, cyfry, kropka, myślnik lub podkreślnik');
    if (f.pass.length < 6) return err('Hasło musi mieć co najmniej 6 znaków');
    if (f.pass !== f.pass2) return err('Hasła się różnią');
    const salt = randomId(12);
    const adminUser = f.user.trim();
    const adminHash = await adminHashOf(salt, adminUser, f.pass);
    const ok = await save((s) => {
      if (s.setup?.adminUser) fail('Liga została już założona');
      const maxPlayers = Math.min(12, Math.max(2, Math.round(+f.players) || 3));
      return { ...s, setup: { leagueName: f.league.trim(), salt, adminUser, adminHash, invite: f.invite.trim(), maxPlayers, created: new Date().toISOString() },
        draftStarted: false, participants: [], draftOrder: [], draws: [], picks: [], lineups: {}, triples: {}, hillRecords: {}, reactions: {}, raceReactions: {}, raceComments: {}, skokdle: {} };
    });
    if (ok) {
      setSession({ role: 'admin', h: adminHash });
      location.hash = '#admin';
      render();
      toast('Liga założona! Teraz wyloguj się i załóż swoje konto gracza z kodem zaproszenia.', 'ok');
    }
  },
  async register(f, err) {
    if (f.pass.length < 6) return err('Hasło musi mieć co najmniej 6 znaków');
    if (f.pass !== f.pass2) return err('Hasła się różnią');
    if (f.invite.trim().toUpperCase() !== String(state.setup.invite || '').toUpperCase()) return err('Zły kod zaproszenia');
    const passHash = await userHash(f.user.trim(), f.pass);
    let created;
    try {
      await store.update((s) => {
        if (s.draftStarted) fail('Draft już się zaczął — konto założy Ci administrator');
        created = newParticipant(s, f.user, passHash, f.team);
        return s;
      });
    } catch (e) { return err(e.message); }
    setSession({ role: 'player', id: created.id, h: passHash });
    ui.authMode = null;
    render();
    toast(`Witaj w lidze, ${created.team}!`, 'ok');
  },
  async comment(f, err) {
    const m = me();
    const text = String(f.text || '').trim().slice(0, 500);
    if (!m) return err('Komentować mogą gracze');
    if (!text) return err('Napisz coś');
    const ok = await save((s) => {
      s.raceComments = s.raceComments || {};
      const list = (s.raceComments[f.race] = s.raceComments[f.race] || []);
      list.push({ id: randomId(8), pid: m.id, text, at: new Date().toISOString() });
      return s;
    });
    if (ok) { const t = document.querySelector('.cmt-form textarea'); if (t) t.value = ''; }
  },
  async login(f, err) {
    const user = f.user.trim().toLowerCase();
    if (user === state.setup.adminUser.toLowerCase()) {
      const h = await adminHashOf(state.setup.salt, state.setup.adminUser, f.pass);
      if (h !== state.setup.adminHash) return err('Zły login lub hasło');
      setSession({ role: 'admin', h });
      return render();
    }
    const p = state.participants.find((x) => x.name.toLowerCase() === user);
    const h = p && await userHash(p.name, f.pass);
    if (!p || p.passHash !== h) return err('Zły login lub hasło');
    setSession({ role: 'player', id: p.id, h });
    render();
  },
};

const actions = {
  menu: () => { ui.menu = !ui.menu; ui.navMore = false; render(); },
  navMore: () => { ui.navMore = !ui.navMore; ui.menu = false; render(); },
  authMode: (el) => { ui.authMode = el.dataset.v || null; render(); },
  logout: async () => {
    ui.menu = false;
    if (await confirmModal('Wylogować?', 'Do ponownego zalogowania potrzebny będzie login i hasło.', 'Wyloguj')) { setSession({}); location.hash = ''; render(); }
  },
  profile: () => { ui.menu = false; render(); profileModal(); },
  changePass: async () => {
    ui.menu = false; render();
    const v = await modal({ title: isAdmin() ? 'Hasło administratora' : 'Zmień hasło',
      fields: [{ name: 'old', label: 'Obecne hasło', type: 'password', attrs: 'required autocomplete="current-password"' },
        { name: 'p1', label: 'Nowe hasło (min. 6 znaków)', type: 'password', attrs: 'minlength="6" required autocomplete="new-password"' },
        { name: 'p2', label: 'Powtórz nowe hasło', type: 'password', attrs: 'minlength="6" required autocomplete="new-password"' }], ok: 'Zmień' });
    if (!v) return;
    if (v.p1 !== v.p2) return toast('Nowe hasła się różnią', 'err');
    if (isAdmin()) {
      const { salt, adminUser } = state.setup;
      if (await adminHashOf(salt, adminUser, v.old) !== state.setup.adminHash) return toast('Złe obecne hasło', 'err');
      const h = await adminHashOf(salt, adminUser, v.p1);
      // sesję ustawiamy przed zapisem – odświeżenie po zapisie nie może wylogować
      const prev = session;
      setSession({ role: 'admin', h });
      if (!await save((s) => { s.setup.adminHash = h; return s; }, 'Hasło zmienione')) setSession(prev);
      render();
      return;
    }
    const m = me();
    if (await userHash(m.name, v.old) !== m.passHash) return toast('Złe obecne hasło', 'err');
    const h = await userHash(m.name, v.p1);
    const prev = session;
    setSession({ role: 'player', id: m.id, h });
    if (!await save((s) => { s.participants.find((p) => p.id === m.id).passHash = h; return s; }, 'Hasło zmienione')) setSession(prev);
    render();
  },

  gender: (el) => { ui.gender = el.dataset.v; ui.limit = 150; render(); },
  more: () => { ui.limit += 150; render(); },
  tttCell: (el) => { ui.tttCell = { ...(ui.tttCell || {}), [el.dataset.g]: Number(el.dataset.i) }; render(); setTimeout(() => document.getElementById('ttt-q')?.focus(), 30); },
  tttPass: async (el) => {
    if (!await confirmModal('Spasować?', 'Oddajesz ruch bez zajmowania pola. Po 4 pasach z rzędu gra kończy się remisem.', 'Pas')) return;
    tttUpdate(el.dataset.g, (g, p) => { if (g.turn !== p) fail('Teraz ruch rywala'); g.passes = (g.passes || 0) + 1; g.log.push({ k: 'pass', p }); tttNextTurn(g); });
  },
  tttResign: async (el) => {
    if (!await confirmModal('Poddać się?', 'Rywal wygra tę grę.', 'Poddaj się', true)) return;
    tttUpdate(el.dataset.g, (g, p) => { g.log.push({ k: 'resign', p }); g.status = 'done'; g.winner = p === 'x' ? 'o' : 'x'; });
  },
  tttLobby: async () => {
    const m = me();
    if (!m) return;
    if (!Object.keys(profSummary).length) return toast('Brak danych zawodników – spróbuj za chwilę', 'err');
    let id;
    if (await save((s) => { id = tttNewLobby(s, m.id); return s; })) location.hash = `#gra/${id}`;
  },
  tttCancel: async (el) => {
    const m = me();
    if (await save((s) => { const g = s.games?.[el.dataset.g]; if (g && g.status === 'lobby' && g.x === m?.id) delete s.games[g.id]; return s; })) location.hash = '#gry';
  },
  copyCode: async (el) => {
    try { await navigator.clipboard.writeText(el.dataset.v); toast('Skopiowano kod', 'ok'); } catch { toast(`Kod: ${el.dataset.v}`); }
  },
  dsjPlay: () => dsjPlay(),
  tttSolo: (el) => {
    if (!Object.keys(profSummary).length) return toast('Brak danych zawodników – spróbuj za chwilę', 'err');
    const g = Math.random() < 0.5 ? tttBlank('solo', meId(), 'cpu') : tttBlank('solo', 'cpu', meId());
    g.level = el.dataset.v || 'mid';
    LS.set(SOLO_KEY, g);
    ui.tttCell = { ...(ui.tttCell || {}), solo: null };
    if (location.hash === '#gra/solo') render(); else location.hash = '#gra/solo';
  },
  tttRematch: async (el) => {
    const g0 = state.games?.[el.dataset.g];
    const m = me();
    if (!g0 || !m) return;
    let nid;
    if (await save((s) => { nid = tttNew(s, g0.x, g0.o); return s; })) location.hash = `#gra/${nid}`;
  },
  goBack: (el) => { if (history.length > 1) history.back(); else location.hash = '#zawodnicy'; },
  cmpAge: (el) => { ui.cmpAge = el.dataset.v === '1'; render(); },
  skToggle: () => { ui.skOpen = !ui.skOpen; ui.skAnim = ui.skOpen; render(); },
  skTab: (el) => { ui.skTab = el.dataset.v; render(); },
  skShare: (el) => skShareDialog(el.dataset.v),
  toggleRankSquad: (el) => { ui.rankOpen = ui.rankOpen === el.dataset.p ? null : el.dataset.p; render(); },
  toggleStrength: (el) => {
    ui.strengthOpen = ui.strengthOpen || new Set();
    const id = el.dataset.p;
    ui.strengthOpen.has(id) ? ui.strengthOpen.delete(id) : ui.strengthOpen.add(id);
    render();
  },
  raceReact: (el) => {
    const m = me();
    if (!m) return;
    const { race, e } = el.dataset;
    save((s) => {
      s.raceReactions = s.raceReactions || {};
      const r = (s.raceReactions[race] = s.raceReactions[race] || {});
      const who = new Set(r[e] || []);
      who.has(m.id) ? who.delete(m.id) : who.add(m.id);
      if (who.size) r[e] = [...who]; else delete r[e];
      return s;
    });
  },
  delComment: async (el) => {
    const { race, c } = el.dataset;
    if (!await confirmModal('Usunąć komentarz?', 'Tego nie da się cofnąć.', 'Usuń', true)) return;
    save((s) => {
      const list = s.raceComments?.[race] || [];
      const cm = list.find((x) => x.id === c);
      if (!cm) return s;
      if (!isAdmin() && cm.pid !== session.id) fail('Możesz usuwać tylko swoje komentarze');
      s.raceComments[race] = list.filter((x) => x.id !== c);
      return s;
    });
  },
  react: (el) => {
    const m = me();
    if (!m) return;
    const { p, e } = el.dataset;
    const wid = ui.weekend;
    save((s) => {
      s.reactions = s.reactions || {};
      const byTeam = (s.reactions[wid] = s.reactions[wid] || {});
      const r = (byTeam[p] = byTeam[p] || {});
      const who = new Set(r[e] || []);
      who.has(m.id) ? who.delete(m.id) : who.add(m.id);
      if (who.size) r[e] = [...who]; else delete r[e];
      return s;
    });
  },
  draftTab: (el) => { ui.draftTab = el.dataset.v; render(); },
  triple: (el) => {
    const { p } = el.dataset;
    const raceId = el.value;
    save((s) => {
      s.triples = s.triples || {};
      const cur = s.triples[p];
      const find = (id) => weekends.flatMap((x) => x.races).find((r) => r.id === id);
      const cw = cur && weekends.find((x) => x.races.some((r) => r.id === cur));
      if (cur && raceStarted(find(cur)) && !isAdmin()) fail('Mnożnik ×3 został już wykorzystany w tym sezonie');
      if (raceId && raceStarted(find(raceId)) && !isAdmin()) fail('Ten konkurs już się rozpoczął');
      if (raceId && !canTriple(find(raceId))) fail('Mnożnika ×3 nie można użyć na Mistrzostwach Świata ani w kwalifikacjach');
      if (raceId) s.triples[p] = raceId;
      else if (!cw || cw.id === ui.weekend) delete s.triples[p];
      return s;
    }, raceId ? `Mnożnik ×${TRIPLE} ustawiony` : 'Mnożnik ×3 zdjęty');
  },
  recordAuto: (el) => save((s) => { delete s.hillRecords[el.dataset.race]; return s; }, 'Przywrócono automatyczne wykrywanie'),
  hideTaken: (el) => { ui.hideTaken = el.checked; render(); },
  weekend: (el) => { ui.weekend = el.dataset.v; render(); },
  wcGender: (el) => { ui.wcGender = el.dataset.v; render(); },
  anG: (el) => { ui.anG = el.dataset.v; LS.set('skoki-an-g', ui.anG); render(); },
  anTab: (el) => { ui.anTab = el.dataset.v; LS.set('skoki-an-tab', ui.anTab); render(); },
  anMode: (el) => { ui.anMode = el.dataset.v; LS.set('skoki-an-mode', ui.anMode); render(); },
  strengthCard: () => { ui.strengthShown = !strengthShown(); LS.set('skoki-strength-open', ui.strengthShown); render(); },
  wcSeason: (el) => { ui.wcSeason = el.dataset.v; render(); },
  editRecord: () => { ui.editRecord = !ui.editRecord; render(); },

  pick: async (el) => {
    const aid = el.dataset.id;
    const cur = snakeOrder(state.draftOrder)[state.picks.length];
    if (!cur) return;
    if (draftPaused() && !isAdmin()) return toast('Draft jest wstrzymany — czekamy na powrót gracza', 'warn');
    if (draftPaused() && isAdmin() && !await confirmModal('Draft jest wstrzymany', `Nieobecni: <b>${absentPlayers().map((x) => esc(tname(x))).join(', ')}</b>. Wybrać mimo to (awaryjnie)?`, 'Tak, wybieram')) return;
    const a = athInfo(aid);
    const n = prettyName(a.name);
    const forWho = cur.pid !== me()?.id ? ` dla drużyny <b>${esc(pname(cur.pid))}</b> (gracz ${esc(P(cur.pid)?.name || '')})` : '';
    const ok = await confirmModal(`Wybrać ${n.first} ${n.last}?`,
      `<span class="pick-prev">${portrait(a, 'lg')}<span>${flag(a.nation)} ${esc(a.nation)}${a.wc ? ` · PŚ ${seasonLabel(athSeason - 1)}: ${a.wc} pkt` : ''}</span></span>Wybór jest ostateczny${forWho}.`, 'Wybieram');
    if (!ok) return;
    localPick = aid;
    save((s) => {
      const c = snakeOrder(s.draftOrder)[s.picks.length];
      if (!c || c.pid !== cur.pid || s.picks.includes(aid)) fail('Stan draftu się zmienił — spróbuj ponownie');
      s.picks.push(aid);
      return s;
    }, `Wybrano: ${n.first} ${n.last}`);
  },
  undo: async () => {
    if (!state.picks.length) return;
    const last = prettyName(athInfo(state.picks[state.picks.length - 1]).name);
    if (await confirmModal('Cofnąć ostatni wybór?', `${esc(last.first)} ${esc(last.last)} wróci na listę dostępnych.`, 'Cofnij')) {
      save((s) => { s.picks.pop(); return s; });
    }
  },

  captain: (el) => {
    const { p, id } = el.dataset;
    save((s) => setLineup(s, p, (l) => ({ ...l, captain: l.captain === id ? null : id })));
  },
  swap: async (el) => {
    const { p, id } = el.dataset;
    const ids = calc.teams[p] || [];
    const l = lineupFor(state, weekends, ui.weekend, p, ids, byId);
    const inName = prettyName(athInfo(id).name);
    const out = await choose({
      title: `Wstaw: ${inName.first} ${inName.last}`,
      text: 'Za kogo ma wejść do składu?',
      options: l.starters.filter((s) => byId[s]?.gender === byId[id]?.gender)
        .map((s) => ({ value: s, html: `${ath(s, { gender: false, photo: true })}${l.captain === s ? '<span class="cap">C</span>' : ''}` })),
    });
    if (!out) return;
    save((s) => setLineup(s, p, (l) => ({
      starters: l.starters.map((x) => (x === out ? id : x)),
      captain: l.captain === out ? null : l.captain,
    })), 'Skład zmieniony');
  },
  record: (el) => {
    const { race, id } = el.dataset;
    const on = el.checked;
    save((s) => {
      // ręczna poprawka zastępuje automatyczne wykrycie z protokołu FIS
      const cur = new Set(recordIds(s, race, results[race]));
      on ? cur.add(id) : cur.delete(id);
      s.hillRecords[race] = [...cur];
      return s;
    });
  },

  // admin
  addP: async () => {
    const v = await modal({ title: 'Załóż konto graczowi', text: 'Przekaż mu login i hasło — po zalogowaniu może zmienić hasło.', ok: 'Załóż',
      fields: [{ name: 'user', label: 'Login', attrs: 'maxlength="20" required' }, { name: 'team', label: 'Nazwa drużyny', attrs: 'maxlength="30" required' },
        { name: 'pass', label: 'Hasło (min. 6 znaków)', attrs: 'minlength="6" required' }] });
    if (!v) return;
    const passHash = await userHash(v.user.trim(), v.pass);
    save((s) => { if (s.draftStarted) fail('Draft już trwa — nowych graczy można dodać tylko przed draftem'); newParticipant(s, v.user, passHash, v.team); return s; }, `Założono konto: ${v.user}`);
  },
  removeP: async (el) => {
    const p = P(el.dataset.id);
    if (!await confirmModal(`Usunąć ${esc(p.name)}?`, 'Gracz zniknie z ligi.', 'Usuń', true)) return;
    save((s) => {
      if (s.draftStarted) fail('Nie można usuwać graczy po starcie draftu');
      s.participants = s.participants.filter((x) => x.id !== p.id);
      s.draftOrder = s.draftOrder.filter((x) => x !== p.id);
      return s;
    });
  },
  resetPass: async (el) => {
    const p = P(el.dataset.id);
    const v = await modal({ title: `Nowe hasło: ${p.name}`, text: 'Np. gdy gracz zapomniał hasła. Przekaż mu nowe.', fields: [{ name: 'pass', label: 'Nowe hasło (min. 6 znaków)', attrs: 'minlength="6" required' }], ok: 'Ustaw' });
    if (!v) return;
    const passHash = await userHash(p.name, v.pass);
    save((s) => { s.participants.find((x) => x.id === p.id).passHash = passHash; return s; }, 'Hasło ustawione');
  },
  changeInvite: async () => {
    const v = await modal({ title: 'Kod zaproszenia', fields: [{ name: 'c', label: 'Nowy kod', value: state.setup.invite || '', attrs: 'maxlength="20" required' }], ok: 'Zapisz' });
    if (v) save((s) => { s.setup.invite = v.c.trim(); return s; }, 'Kod zmieniony');
  },
  setMax: async () => {
    const v = await modal({ title: 'Liczba graczy w lidze', text: `Teraz kont: ${state.participants.length}.`,
      fields: [{ name: 'n', label: 'Liczba graczy (2–12)', type: 'number', value: String(maxPlayers()), attrs: `min="${Math.max(2, state.participants.length)}" max="12" required` }], ok: 'Zapisz' });
    if (!v) return;
    const n = Math.round(+v.n);
    save((s) => {
      if (s.draftStarted) fail('Draft już trwa');
      if (n < Math.max(2, s.participants.length) || n > 12) fail(`Podaj liczbę od ${Math.max(2, s.participants.length)} do 12`);
      s.setup.maxPlayers = n;
      return s;
    }, 'Zapisano');
  },
  startDraft: async () => {
    const block = draftBlocker();
    if (block) return toast(block, 'err');
    const names = state.participants.map((p) => esc(tname(p))).join(', ');
    if (!await confirmModal('Rozpocząć draft?', `Gracze: <b>${names}</b>.<br>Aplikacja wylosuje teraz kolejność — wynik zobaczą wszyscy. Zapisy zostaną zamknięte.`, 'Losuj i zaczynaj')) return;
    if (await save((s) => {
      if (s.participants.length < 2) fail('Potrzeba co najmniej 2 graczy');
      if (s.setup.maxPlayers && s.participants.length < s.setup.maxPlayers) fail('Liga nie jest jeszcze pełna');
      if (s.draftStarted) fail('Draft już wystartował');
      s.draftOrder = drawOrder(s.participants.map((p) => p.id));
      s.draws = [...(s.draws || []), { at: new Date().toISOString(), order: s.draftOrder }];
      s.draftStarted = true;
      s.picks = [];
      return s;
    }, 'Kolejność wylosowana — draft wystartował!')) location.hash = '#draft';
  },
  resetDraft: async () => {
    if (await confirmModal('Zresetować draft?', 'Wszystkie wybory i składy zostaną usunięte, a zapisy otwarte ponownie. Przy kolejnym starcie kolejność zostanie wylosowana od nowa, a obecne losowanie zostaje w historii widocznej dla wszystkich. Tego nie da się cofnąć.', 'Resetuj', true)) {
      save((s) => { s.picks = []; s.lineups = {}; s.triples = {}; s.draftStarted = false; return s; }, 'Draft zresetowany');
    }
  },
  saveScoring: () => {
    const placePoints = document.getElementById('placePts').value.split(/[,\s;]+/).filter(Boolean).map(Number).filter((n) => !Number.isNaN(n));
    const bonus = { quali: +document.getElementById('bQ').value, longest: +document.getElementById('bL').value, record: +document.getElementById('bR').value };
    const countChamps = document.getElementById('countChamps').checked;
    const num = (id) => +document.getElementById(id).value;
    const champ = { gold: num('cG'), silver: num('cS'), bronze: num('cB'), top10: num('cT') };
    const captainPenalty = num('pen');
    save((s) => { s.settings = { ...s.settings, placePoints, bonus, countChamps, champ, captainPenalty }; return s; }, 'Punktacja zapisana');
  },
  resetScoring: () => save((s) => { delete s.settings.placePoints; delete s.settings.bonus; delete s.settings.countChamps; delete s.settings.champ; delete s.settings.captainPenalty; return s; }, 'Przywrócono domyślną punktację'),
  renameLeague: async () => {
    const v = await modal({ title: 'Nazwa ligi', fields: [{ name: 'n', label: 'Nazwa', value: state.setup.leagueName, attrs: 'maxlength="40" required' }], ok: 'Zapisz' });
    if (v) save((s) => { s.setup.leagueName = v.n.trim(); return s; });
  },
  export: () => {
    const blob = new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `skoki-draft-${today()}.json`;
    a.click();
  },
  deleteLeague: async () => {
    if (!await confirmModal('Usunąć całą ligę?', 'Znikną konta graczy, draft, składy i konto admina. Najpierw pobierz kopię zapasową. Tego nie da się cofnąć.', 'Usuń ligę', true)) return;
    if (await save((s) => ({ ...s, setup: null, draftStarted: false, participants: [], draftOrder: [], draws: [], picks: [], lineups: {}, triples: {}, hillRecords: {}, reactions: {}, raceReactions: {}, raceComments: {}, skokdle: {}, settings: {} }))) {
      setSession({}); location.hash = ''; render();
    }
  },
};

// Zdjęcie profilowe: kwadrat 192 px, JPEG – kilkanaście KB, trzymane razem z danymi ligi.
async function photoFromFile(file) {
  if (!file.type.startsWith('image/')) throw new Error('To nie jest obrazek');
  const img = await createImageBitmap(file);
  const size = 192;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const side = Math.min(img.width, img.height);
  c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
  return c.toDataURL('image/jpeg', 0.82);
}

function profileModal() {
  const m = me();
  if (!m) return;
  let photo = m.photo || null;
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  const preview = () => avatar({ ...m, photo }, 'xl');
  bg.innerHTML = `<form class="modal profile" autocomplete="off">
    <h3>Moja drużyna</h3>
    <div class="row" style="margin:1rem 0">
      <span id="pp">${preview()}</span>
      <div class="stack" style="flex:1">
        <label class="btn sm">${icon('upload')}Wybierz zdjęcie<input type="file" accept="image/*" hidden id="ppFile"></label>
        <button type="button" class="sm ghost" id="ppDel" ${photo ? '' : 'hidden'}>Usuń zdjęcie</button>
      </div>
    </div>
    <label class="field"><span>Nazwa drużyny</span><input name="team" maxlength="30" required value="${esc(tname(m))}"></label>
    <p class="muted xs">Login (${esc(m.name)}) zostaje bez zmian – nim się logujesz.</p>
    <div class="formerr"></div>
    <div class="actions"><button type="button" data-x>Anuluj</button><button type="submit" class="primary">Zapisz</button></div>
  </form>`;
  const form = bg.querySelector('form');
  const err = form.querySelector('.formerr');
  const refresh = () => { bg.querySelector('#pp').innerHTML = preview(); bg.querySelector('#ppDel').hidden = !photo; };
  bg.querySelector('#ppFile').addEventListener('change', async (e) => {
    err.textContent = '';
    try { photo = await photoFromFile(e.target.files[0]); refresh(); } catch (x) { err.textContent = x.message; }
  });
  bg.querySelector('#ppDel').addEventListener('click', () => { photo = null; refresh(); });
  bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-x]')) bg.remove(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const team = form.team.value.trim();
    if (!team) { err.textContent = 'Podaj nazwę drużyny'; return; }
    const ok = await save((s) => {
      if (s.participants.some((x) => x.id !== m.id && tname(x).toLowerCase() === team.toLowerCase())) fail('Drużyna o tej nazwie już jest w lidze');
      const me_ = s.participants.find((x) => x.id === m.id);
      me_.team = team;
      if (photo) me_.photo = photo; else delete me_.photo;
      return s;
    }, 'Zapisano');
    if (ok) bg.remove();
  });
  document.body.appendChild(bg);
}

// Losowanie kolejności draftu (Fisher–Yates na kryptograficznym generatorze przeglądarki).
function drawOrder(ids) {
  const o = [...ids];
  for (let i = o.length - 1; i > 0; i--) {
    const buf = new Uint32Array(1);
    let x;
    // odrzucanie wartości z „ogona”, żeby każdy wynik był dokładnie tak samo prawdopodobny
    const lim = Math.floor(2 ** 32 / (i + 1)) * (i + 1);
    do { crypto.getRandomValues(buf); x = buf[0]; } while (x >= lim);
    const j = x % (i + 1);
    [o[i], o[j]] = [o[j], o[i]];
  }
  return o;
}

function setLineup(s, pid, fn) {
  const w = weekends.find((x) => x.id === ui.weekend);
  if (!w) fail('Brak weekendu');
  const ids = teams(s)[pid] || [];
  const cur = lineupFor(s, weekends, w.id, pid, ids, byId);
  const next = fn({ starters: cur.starters, captain: cur.captain });
  if (!isAdmin()) {
    // każda zmiana dotyka konkretnych zawodników – ich płeć nie może być już zablokowana
    const touched = new Set([...cur.starters.filter((x) => !next.starters.includes(x)), ...next.starters.filter((x) => !cur.starters.includes(x))]);
    if (cur.captain !== next.captain) [cur.captain, next.captain].filter(Boolean).forEach((x) => touched.add(x));
    for (const x of touched) {
      if (isGenderLocked(w, byId[x]?.gender)) fail(byId[x]?.gender === 'W' ? 'Kobiety są już zablokowane na ten weekend' : 'Mężczyźni są już zablokowani na ten weekend');
    }
  }
  if (!validLineup(next.starters, byId)) fail(`Skład musi mieć ${TEAM.men} mężczyzn i ${TEAM.women} kobietę`);
  if (next.captain && !next.starters.includes(next.captain)) next.captain = null;
  s.lineups[w.id] = { ...(s.lineups[w.id] || {}), [pid]: next };
  return s;
}

// ================================================================ zdarzenia

root.addEventListener('click', (e) => {
  const link = e.target.closest('a[data-week]');
  if (link) {
    ui.weekend = link.dataset.week;
    const id = 'w-' + link.dataset.week;
    setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'center' }), 60);
  }
  // klik w przyciemnione tło zamyka okno Skokdle
  if (e.target.classList?.contains('skpanel')) { ui.skOpen = false; render(); return; }
  // nazwisko / zdjęcie zawodnika -> profil (nie w grze, żeby nie przerywać zgadywania)
  const athEl = e.target.closest('[data-ath]');
  if (athEl && !e.target.closest('.skwin, button, input, select')) { e.preventDefault(); location.hash = `#zawodnik/${athEl.dataset.ath}`; return; }
  const el = e.target.closest('[data-action]');
  if ((ui.menu || ui.navMore) && !e.target.closest('.menu') && !['menu', 'navMore'].includes(el?.dataset.action)) { ui.menu = false; ui.navMore = false; render(); }
  if (!el || el.tagName === 'SELECT' || el.type === 'checkbox') return;
  actions[el.dataset.action]?.(el);
});
root.addEventListener('change', (e) => {
  const el = e.target.closest('[data-action]');
  if (el && (el.tagName === 'SELECT' || el.type === 'checkbox')) actions[el.dataset.action]?.(el);
  if (e.target.id === 'importFile' && e.target.files[0]) {
    e.target.files[0].text().then(async (t) => {
      const data = JSON.parse(t);
      if (!data.setup || !Array.isArray(data.participants)) throw new Error('to nie jest kopia ligi');
      if (await confirmModal('Wczytać kopię?', 'Cały obecny stan ligi zostanie zastąpiony danymi z pliku.', 'Wczytaj', true)) save(() => data, 'Kopia wczytana');
    }).catch((err) => toast('Błędny plik: ' + err.message, 'err'));
  }
});
root.addEventListener('input', (e) => {
  if (e.target.id !== 'q') return;
  ui.q = e.target.value;
  ui.limit = 150;
  render();
});
root.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const errBox = form.querySelector('.formerr');
  const btn = form.querySelector('button[type=submit]');
  errBox.textContent = '';
  btn.disabled = true;
  try {
    await forms[form.dataset.form](Object.fromEntries(new FormData(form)), (m) => { errBox.textContent = m; });
  } finally {
    if (btn.isConnected) btn.disabled = false;
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (ui.menu || ui.navMore)) { ui.menu = false; ui.navMore = false; render(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.skOpen && !document.querySelector('.modal-bg')) { ui.skOpen = false; render(); } });

init();
