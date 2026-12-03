// Skok dnia – oryginalne Deluxe Ski Jump 2 (Jussi Koskela) w emulatorze DOS (js-dos 6.22).
// Wynik odczytujemy z obrazu gry (320×200): punkt K z ekranu ładowania skoczni, odległość i punkty z dolnego paska po skoku.

const JSDOS = 'https://cdn.jsdelivr.net/npm/js-dos@6.22.60/dist/js-dos.js';
// js-dos dokleja „.wasm” do pierwszego „.js” w adresie – stąd unpkg (w „cdn.jsdelivr.net” jest „.js”)
const WDOSBOX = 'https://unpkg.com/js-dos@6.22.60/dist/wdosbox.js';

// Skocznie z listy treningowej DSJ2: dwie strony po 16 (kolumnami: 8 po lewej, 8 po prawej).
// Na tych dwóch stronach punkt K jednoznacznie wskazuje skocznię. Trzecia strona to dodatkowe skocznie – pomijamy.
const PAGES = [
  [['Finlandia', 105], ['Szwajcaria', 170], ['Czechy', 135], ['Białoruś', 220], ['Austria', 70], ['USA', 130], ['Łotwa', 165], ['Polska', 80],
    ['Japonia', 210], ['Belgia', 95], ['Islandia', 190], ['Anglia', 50], ['Niemcy', 120], ['Estonia', 155], ['Norwegia', 90], ['Australia', 240]],
  [['Irlandia', 125], ['Ukraina', 60], ['Węgry', 180], ['Szwecja', 140], ['Włochy', 230], ['Dania', 75], ['Słowacja', 110], ['Kanada', 185],
    ['Litwa', 145], ['Kazachstan', 85], ['Chiny', 205], ['Francja', 160], ['Holandia', 100], ['Rosja', 200], ['Korea', 150], ['Słowenia', 250]],
];
export const DSJ_HILLS = PAGES.flatMap((list, page) => list.map(([name, k], i) => ({ name, k, page, col: i >> 3, row: i & 7 })));

// Położenie elementów menu (piksele ekranu gry 320×200)
const LIST_Y = [73, 84, 95, 106, 117, 128, 139, 150];
const MENU_TRENING = [70, 106];
const MORE_HILLS = [230, 177];

// Czcionka gry (6 px wysokości) – wzorce wycięte z ekranu, „#” = żółty piksel
const GLYPHS = {
  '.###./#####/##.##/##.##/#####/.###.': '0',
  '.##/###/.##/.##/.##/.##': '1',
  '.###./##.##/...##/.###./##.../#####': '2',
  '#####/...##/..##./#..##/#####/.###.': '3',
  '.#.##/##.##/##.##/#####/...##/...##': '4',
  '#####/##.../#####/...##/#####/####.': '5',
  '.####/##.../####./##.##/#####/.###.': '6',
  '#####/...##/..##./..##./..##./..##.': '7',
  '.###./##.##/.###./##.##/#####/.###.': '8',
  '.###./##.##/.####/...##/#####/.###.': '9',
  '../../../../##/##': '.',
  '...../...../##.#./#####/#.#.#/#.#.#': 'm',
  '##.##/####./###../####./##.##/##.##': 'K',
  '...../...../#####/#####/...../.....': '-',
};

const isText = (d, x, y) => { const i = (y * 320 + x) * 4; return d[i] > 170 && d[i + 1] > 150 && d[i + 2] < 110; };

// Linia tekstu (6 wierszy od y0) -> tokeny rozdzielone szerszą przerwą, znaki nieznane jako „?”
function readLine(d, y0) {
  const on = (x) => { for (let y = y0; y < y0 + 6; y++) if (isText(d, x, y)) return true; return false; };
  const glyphs = [];
  let st = null;
  for (let x = 4; x < 317; x++) {
    const o = x < 316 && on(x);
    if (o && st === null) st = x;
    if (!o && st !== null) { glyphs.push([st, x - 1]); st = null; }
  }
  const toks = [];
  glyphs.forEach(([a, b], i) => {
    let bm = '';
    for (let y = y0; y < y0 + 6; y++) { if (y > y0) bm += '/'; for (let x = a; x <= b; x++) bm += isText(d, x, y) ? '#' : '.'; }
    const ch = GLYPHS[bm] || '?';
    if (i === 0 || a - glyphs[i - 1][1] > 5) toks.push(ch); else toks[toks.length - 1] += ch;
  });
  return toks;
}

// Wynik z dolnego paska: „TRENING   111.5m   83.1”
export function readResult(d) {
  const toks = readLine(d, 190);
  const i = toks.findIndex((t) => /^\d{1,3}\.\dm$/.test(t));
  if (i < 0) return null;
  const pts = toks.slice(i + 1).find((t) => /^-?\d{1,3}\.\d$/.test(t));
  return { dist: parseFloat(toks[i]), pts: pts != null ? parseFloat(pts) : null };
}

// Ekran ładowania: „ŁADOWANIE BIAŁORUŚ K220 / PROSZĘ CZEKAĆ...” – jedyny napis „K<liczba>” na ekranie
// (lista skoczni ma ich 16, więc tam nic nie zwracamy)
export function readHillK(d) {
  const ks = new Set();
  for (let y = 2; y < 184; y++) {
    let any = false;
    for (let x = 4; x < 316 && !any; x++) any = isText(d, x, y);
    if (!any) continue;
    for (const t of readLine(d, y)) { const m = t.match(/K(\d{2,3})$/); if (m) ks.add(Number(m[1])); }
    if (ks.size > 1) return null;
  }
  return ks.size === 1 ? [...ks][0] : null;
}

// Odczyt tekstu w prostokącie (np. „K130” na liście skoczni)
function readAt(d, y0, x0, x1) {
  let out = '';
  let st = null;
  const on = (x) => { for (let y = y0; y < y0 + 6; y++) if (isText(d, x, y)) return true; return false; };
  for (let x = x0; x <= x1 + 1; x++) {
    const o = x <= x1 && on(x);
    if (o && st === null) st = x;
    if (!o && st !== null) {
      let bm = '';
      for (let y = y0; y < y0 + 6; y++) { if (y > y0) bm += '/'; for (let k = st; k < x; k++) bm += isText(d, k, y) ? '#' : '.'; }
      out += GLYPHS[bm] || '?';
      st = null;
    }
  }
  return out;
}
const hasLine = (d, y, x0 = 40, x1 = 120) => { for (let x = x0; x < x1; x++) if (isText(d, x, y + 2) || isText(d, x, y + 3)) return true; return false; };
// menu główne: pozycje 80…140 i „Koniec” na 164; lista skoczni: wiersz 73 i „Wyjdź / Więcej skoczni” na 174
const isMenu = (d) => hasLine(d, 80) && hasLine(d, 104) && hasLine(d, 164) && !hasLine(d, 174);
const isList = (d) => hasLine(d, 73) && hasLine(d, 174) && readAt(d, 73, 125, 150).startsWith('K');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(game, test, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const d = game.frame(); if (d && test(d)) return true; await sleep(200); }
  return false;
}

// Sam przechodzi w grze: Trening → (strona) → skocznia dnia. Rzuca błąd, gdy coś pójdzie nie tak.
export async function autoHill(game, hill) {
  if (!(await waitFor(game, isMenu, 60000))) throw new Error('nie widać menu gry');
  await sleep(400);
  await game.click(...MENU_TRENING);
  if (!(await waitFor(game, isList, 8000))) throw new Error('nie otworzyła się lista skoczni');
  const y = LIST_Y[hill.row];
  const kx = hill.col ? 250 : 125;
  for (let i = 0; i < 4; i++) {
    await sleep(300);
    if (readAt(game.frame(), y, kx, kx + 25) === `K${hill.k}`) {
      await game.click(hill.col ? 195 : 70, y + 3);
      return;
    }
    await game.click(...MORE_HILLS);
    await waitFor(game, isList, 4000);
  }
  throw new Error('nie znaleziono skoczni na liście');
}

let loaded = null;
const loadScript = () => loaded || (loaded = new Promise((ok, bad) => {
  const s = document.createElement('script');
  s.src = JSDOS; s.onload = ok; s.onerror = () => bad(new Error('Nie udało się wczytać emulatora'));
  document.head.appendChild(s);
}));

// Uruchamia grę w podanym canvasie; onFrame(imageData) wywoływane co 250 ms
const ZIP = new URL('../games/dsj2/dsj2.zip', import.meta.url).href;
export async function startDsj(canvas, onFrame, opt = {}) {
  await loadScript();
  const { cycles = 'max', core = 'dynamic', extra = '' } = opt;
  const conf = `[sdl]\nautolock=false\n[cpu]\ncore=${core}\ncputype=auto\ncycles=${cycles}\n[render]\nframeskip=0\n[mixer]\nrate=22050\n[sblaster]\nsbtype=sb16\n${extra.replace(/;/g, '\n')}\n`;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  const ci = await window.Dos(canvas, { wdosboxUrl: WDOSBOX, cycles }).ready((fs, main) => fs.extract(ZIP).then(() => {
    fs.createFile('dosbox.conf', conf);
    return main(['-conf', 'dosbox.conf', '-c', 'DSJ.EXE']);
  }));
  const ctx = canvas.getContext('2d');
  const frame = () => { try { return ctx.getImageData(0, 0, 320, 200).data; } catch { return null; } };
  const timer = setInterval(() => {
    if (!canvas.isConnected) { clearInterval(timer); try { ci.exit(); } catch { /* już zamknięty */ } return; }
    const d = frame();
    if (d) onFrame(d);
  }, 250);
  // Mysz w emulatorze idzie za położeniem na canvasie (1 piksel gry = szerokość canvasu / 320)
  let last = null;
  const point = (nx, ny) => { const r = canvas.getBoundingClientRect(); return [r.left + (nx + 0.5) * r.width / 320, r.top + (ny + 0.5) * r.height / 200]; };
  const send = (type, [x, y], extra = {}) => {
    canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, movementX: last ? x - last[0] : 0, movementY: last ? y - last[1] : 0, ...extra }));
    last = [x, y];
  };
  const click = async (nx, ny) => {
    const p = point(nx, ny);
    send('mousemove', p); await sleep(150);
    send('mousemove', p); await sleep(150);
    send('mousedown', p, { button: 0, buttons: 1 }); await sleep(150);
    send('mouseup', p, { button: 0, buttons: 0 }); await sleep(600);
  };
  return { frame, click, stop: () => { clearInterval(timer); try { ci.exit(); } catch { /* już zamknięty */ } } };
}
