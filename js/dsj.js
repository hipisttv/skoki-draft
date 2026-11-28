// Skok dnia – oryginalne Deluxe Ski Jump 2 (Jussi Koskela) w emulatorze DOS (js-dos 6.22).
// Wynik odczytujemy z obrazu gry (320×200): punkt K z ekranu ładowania skoczni, odległość i punkty z dolnego paska po skoku.

const JSDOS = 'https://cdn.jsdelivr.net/npm/js-dos@6.22.60/dist/js-dos.js';
// js-dos dokleja „.wasm” do pierwszego „.js” w adresie – stąd unpkg (w „cdn.jsdelivr.net” jest „.js”)
const WDOSBOX = 'https://unpkg.com/js-dos@6.22.60/dist/wdosbox.js';

// Skocznie z listy treningowej DSJ2 (pierwsza strona) – punkt K jednoznacznie wskazuje skocznię
export const DSJ_HILLS = [
  ['Finlandia', 105], ['Szwajcaria', 170], ['Czechy', 135], ['Białoruś', 220], ['Austria', 70], ['USA', 130], ['Łotwa', 165], ['Polska', 80],
  ['Japonia', 210], ['Belgia', 95], ['Islandia', 190], ['Anglia', 50], ['Niemcy', 120], ['Estonia', 155], ['Norwegia', 90], ['Australia', 240],
].map(([name, k]) => ({ name, k }));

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
    if (i === 0 || a - glyphs[i - 1][1] > 3) toks.push(ch); else toks[toks.length - 1] += ch;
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
    for (const t of readLine(d, y)) { const m = t.match(/^K(\d{2,3})$/); if (m) ks.add(Number(m[1])); }
    if (ks.size > 1) return null;
  }
  return ks.size === 1 ? [...ks][0] : null;
}

let loaded = null;
const loadScript = () => loaded || (loaded = new Promise((ok, bad) => {
  const s = document.createElement('script');
  s.src = JSDOS; s.onload = ok; s.onerror = () => bad(new Error('Nie udało się wczytać emulatora'));
  document.head.appendChild(s);
}));

// Uruchamia grę w podanym canvasie; onFrame(imageData) wywoływane co 250 ms
export async function startDsj(canvas, onFrame) {
  await loadScript();
  const conf = '[sdl]\nautolock=false\n[cpu]\ncore=dynamic\ncputype=auto\ncycles=max\n[render]\nframeskip=0\n[mixer]\nrate=22050\n[sblaster]\nsbtype=sb16\n';
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  const ci = await window.Dos(canvas, { wdosboxUrl: WDOSBOX, cycles: 'max' }).ready((fs, main) => fs.extract('games/dsj2/dsj2.zip').then(() => {
    fs.createFile('dosbox.conf', conf);
    return main(['-conf', 'dosbox.conf', '-c', 'DSJ.EXE']);
  }));
  const ctx = canvas.getContext('2d');
  const timer = setInterval(() => {
    if (!canvas.isConnected) { clearInterval(timer); try { ci.exit(); } catch { /* już zamknięty */ } return; }
    try { onFrame(ctx.getImageData(0, 0, 320, 200).data); } catch { /* klatka jeszcze niegotowa */ }
  }, 250);
  return { stop: () => { clearInterval(timer); try { ci.exit(); } catch { /* już zamknięty */ } } };
}
