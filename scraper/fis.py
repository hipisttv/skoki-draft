"""Pobiera dane z bazy FIS (skoki narciarskie, Puchar Świata) i zapisuje je jako JSON w katalogu data/.

Użycie:
    python scraper/fis.py                 # bieżący sezon (wg daty)
    python scraper/fis.py --season 2027   # sezon 2026/27
    python scraper/fis.py --out data_test --season 2026

Pliki wynikowe:
    data/athletes.json    – wszyscy aktywni skoczkowie FIS, posortowani wg punktów z zeszłego sezonu
    data/photos/          – portrety najlepszych zawodników
    data/calendar.json    – weekendy PŚ i MŚ z listą konkursów
    data/results/<raceid>.json – wyniki konkursu (miejsca, odległości, rekord skoczni z protokołu FIS)
    data/results.json     – wszystkie wyniki w jednym pliku
"""
import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request

BASE = "https://www.fis-ski.com/DB"
# podpis bota: nazwa projektu + adres (FIS od 3.12.2026 odrzuca podpis „Mozilla/5.0 … scraper”)
UA = "skoki-draft/1.0 (+https://github.com/hipisttv/skoki-draft)"
MONTHS = {m: i + 1 for i, m in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split())}


def fetch(url, retries=3):
    for attempt in range(retries):
        try:
            time.sleep(0.3)  # FIS odpowiada 429 przy zbyt szybkich zapytaniach
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read().decode("utf-8", errors="replace")
        except Exception as e:  # noqa: BLE001
            # 403 = FIS blokuje bota – ponawianie tylko by drażniło serwer
            if attempt == retries - 1 or getattr(e, "code", None) == 403:
                raise
            print(f"  retry {url}: {e}", file=sys.stderr)
            time.sleep(10 * (attempt + 1))


def fetch_bytes(url, retries=3):
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read(), r.headers.get("Content-Type", "")
        except Exception as e:  # noqa: BLE001
            if attempt == retries - 1:
                raise
            print(f"  retry {url}: {e}", file=sys.stderr)
            time.sleep(10 * (attempt + 1))


def text(fragment):
    t = re.sub(r"<[^>]+>", " ", fragment)
    return re.sub(r"\s+", " ", html.unescape(t)).strip()


def current_season(today=None):
    """Sezon FIS oznaczany jest rokiem zakończenia (2026/27 -> 2027)."""
    today = today or dt.date.today()
    return today.year + 1 if today.month >= 7 else today.year


def season_date(day, mon, season):
    m = MONTHS[mon]
    year = season - 1 if m >= 7 else season
    return dt.date(year, m, int(day)).isoformat()


# ---------------------------------------------------------------- zawodnicy

def parse_standings(h):
    out = []
    for row in re.split(r'<a class="table-row', h)[1:]:
        cid = re.search(r"competitorid=(\d+)", row)
        if not cid or "cupcode=WCPR" in row:
            continue
        name = re.search(r'justify-left bold align-xs-top">\s*(.*?)\s*<', row, re.S)
        nation = re.search(r'country__name-short">(\w+)<', row)
        bolds = re.findall(r'justify-right bold">([^<]*)<', row)
        if not name or len(bolds) < 2:
            continue
        out.append({
            "id": cid.group(1),
            "name": html.unescape(name.group(1)).strip(),
            "nation": nation.group(1) if nation else "",
            "rank": int(bolds[0]) if bolds[0].strip().isdigit() else None,
            "points": int(re.sub(r"\D", "", bolds[1]) or 0),
        })
    return out


def standings(season, gender, cup="WC"):
    url = (f"{BASE}/general/cup-standings.html?sectorcode=JP&seasoncode={season}"
           f"&cupcode={cup}&disciplinecode=ALL&gendercode={gender}")
    return parse_standings(fetch(url))


def parse_biographies(h, gender):
    out = []
    for row in re.split(r'<a class="table-row', h)[1:]:
        cid = re.search(r"competitorid=(\d+)", row)
        if not cid:
            continue
        t = text(row)
        m = re.search(r"(Active|Inactive|Retired)\s+(\d+)\s+(.+?)\s+([A-Z]{3})\s+\d+\s+\S+\s+(\d{4})", t)
        if not m or m.group(1) != "Active":
            continue
        out.append({"id": cid.group(1), "name": m.group(3).strip(), "nation": m.group(4),
                    "gender": gender, "born": int(m.group(5))})
    return out


def active_athletes(season):
    """Wszyscy skoczkowie ze statusem Active w bazie FIS.

    Wyszukiwarka FIS zwraca najwyżej 1000 osób, więc pytamy rocznik po roczniku.
    """
    found = {}
    for gender in ("M", "W"):
        for year in range(season - 60, season - 5):
            url = (f"{BASE}/ski-jumping/biographies.html?lastname=&firstname=&sectorcode=JP&gendercode={gender}"
                   f"&birthyear={year}&skiclub=&skis=&nationcode=&fiscode=&status=O&search=true")
            rows = parse_biographies(fetch(url), gender)
            if len(rows) >= 1000:
                print(f"  UWAGA: rocznik {year} {gender} ma 1000+ zawodników, lista może być niepełna", file=sys.stderr)
            for r in rows:
                found[r["id"]] = r
        print(f"  aktywni {gender}: {sum(1 for a in found.values() if a['gender'] == gender)}")
    return found


def build_athletes(season):
    """Wszyscy aktywni skoczkowie z bazy FIS.

    Sortowanie: punkty PŚ zeszłego sezonu, potem Pucharu Kontynentalnego zeszłego sezonu,
    potem tegorocznego Letniego Grand Prix.
    """
    prev = season - 1
    athletes = {}
    for a in active_athletes(season).values():
        athletes[a["id"]] = {**a, "wc": 0, "wcRank": None, "coc": 0, "gp": 0}
    if len(athletes) < 500:
        raise RuntimeError(f"podejrzanie mało aktywnych zawodników ({len(athletes)}) – FIS zmienił stronę?")
    skipped = set()
    for gender in ("M", "W"):
        for cup, key, s in (("WC", "wc", prev), ("COC", "coc", prev), ("GP", "gp", season)):
            try:
                rows = standings(s, gender, cup)
            except Exception as e:  # noqa: BLE001
                print(f"  brak {cup} {gender}: {e}", file=sys.stderr)
                rows = []
            print(f"  {cup} {gender}: {len(rows)} z punktami")
            for r in rows:
                a = athletes.get(r["id"])
                if not a:  # zakończył karierę / nieaktywny w FIS
                    skipped.add(r["name"])
                    continue
                a[key] = r["points"]
                if cup == "WC":
                    a["wcRank"] = r["rank"]
    if skipped:
        print(f"  pominięci nieaktywni z punktami: {', '.join(sorted(skipped))}")
    # rocznik z listy FIS bywa pusty – dla punktujących dociągamy go z biogramu
    for a in athletes.values():
        if not a.get("born") and (a["wc"] or a["coc"] or a["gp"]):
            a["born"] = bio_birth_year(a["id"])
            print(f"  rocznik z biogramu: {a['name']} → {a['born']}")
    return sorted(athletes.values(), key=lambda a: (-a["wc"], -a["coc"], -a["gp"], a["name"]))


def download_photos(athletes, out, top=200):
    """Portrety z FIS dla najlepszych zawodników.

    Zawodnik bez zdjęcia dostaje od FIS ten sam zastępczy obrazek – takie pliki (identyczne
    u kilku osób) usuwamy, żeby aplikacja pokazała wtedy inicjały.
    """
    import hashlib
    folder = os.path.join(out, "photos")
    os.makedirs(folder, exist_ok=True)
    for a in athletes[:top]:
        if any(f.startswith(a["id"] + ".") for f in os.listdir(folder)):
            continue
        try:
            data, ctype = fetch_bytes(f"{BASE}/general/load-competitor-picture/{a['id']}.html")
        except Exception as e:  # noqa: BLE001
            print(f"  brak zdjęcia {a['name']}: {e}", file=sys.stderr)
            continue
        if not ctype.startswith("image/"):
            continue
        ext = "png" if "png" in ctype else "jpg"
        with open(os.path.join(folder, f"{a['id']}.{ext}"), "wb") as f:
            f.write(data)
    by_hash = {}
    for f in os.listdir(folder):
        with open(os.path.join(folder, f), "rb") as fh:
            by_hash.setdefault(hashlib.md5(fh.read()).hexdigest(), []).append(f)
    for files in by_hash.values():
        if len(files) > 1:
            for f in files:
                os.remove(os.path.join(folder, f))
    photos = {f.split(".")[0]: f for f in os.listdir(folder)}
    for a in athletes:
        if a["id"] in photos:
            a["photo"] = f"photos/{photos[a['id']]}"
    print(f"  portrety: {len(photos)}")


# ---------------------------------------------------------------- kalendarz

def parse_dates(t):
    """'20-22 Nov 2026', '28 Dec- 06 Jan 2026', '5 Jan 2026' -> (start, end)."""
    t = re.sub(r"\s+", " ", t).strip()
    m = re.fullmatch(r"(\d+) (\w{3}) ?- ?(\d+) (\w{3}) (\d{4})", t)
    if m:
        d1, m1, d2, m2, y = m.groups()
        y = int(y)
        start = dt.date(y - 1 if MONTHS[m1] > MONTHS[m2] else y, MONTHS[m1], int(d1))
        return start, dt.date(y, MONTHS[m2], int(d2))
    m = re.fullmatch(r"(\d+)(?: ?- ?(\d+))? (\w{3}) (\d{4})", t)
    if m:
        d1, d2, mon, y = m.groups()
        return dt.date(int(y), MONTHS[mon], int(d1)), dt.date(int(y), MONTHS[mon], int(d2 or d1))
    return None


def parse_calendar(h, season):
    events = []
    for row in re.split(r'<div class="table-row', h)[1:]:
        eid = re.search(r'id="(\d+)"', row)
        dates = None
        # zawody na przełomie miesięcy mają w dacie <br>: "31 Dec-<br>01 Jan 2027"
        for cand in re.findall(r'target="_self">((?:[^<]|<br\s*/?>)*?\d{4})\s*</a>', row):
            dates = parse_dates(re.sub(r"<br\s*/?>", " ", cand))
            if dates:
                break
        if not eid or not dates:
            continue
        place = (re.search(r'clip-xs">\s*(.*?)\s*<', row, re.S)
                 or re.search(r'font_md_large[^"]*">\s*(.*?)\s*<', row, re.S))
        nation = re.search(r'country__name-short">(\w+)<', row)
        events.append({
            "id": eid.group(1),
            "place": html.unescape(place.group(1)).strip() if place else "?",
            "nation": nation.group(1) if nation else "",
            "start": dates[0].isoformat(),
            "end": dates[1].isoformat(),
        })
    return events


def parse_event(h, season):
    races = []
    for row in re.split(r'<div class="table-row', h)[1:]:
        rid = re.search(r"raceid=(\d+)", row)
        if not rid:
            continue
        t = text(row)
        # przyszłe: "20 Nov 0315 ...", rozegrane: "21 Nov 2025 10:30 3061 ..."
        # między powtórzeniami konkurencji bywa nazwa skoczni/miejsca: "Individual Large Hill Garmisch-Partenkirschen (GER) Individual Large Hill"
        # w dniu zawodów po kodzie jest znacznik „live” (małe litery – konkurencja zaczyna się wielką)
        m = re.search(r"(\d{1,2}) (\w{3})(?: \d{4})?(?: (\d{1,2}:\d{2}))? (\d{4}) (?:[a-z]+ )*(.+?) (?:.*? )?\5 (\w+) (M|W|A) \6 \7", t)
        if not m:
            continue
        day, mon, time_, codex, disc, cat, gender = m.groups()
        races.append({
            "id": rid.group(1),
            "date": season_date(day, mon, season),
            "time": time_,
            "codex": codex,
            "discipline": disc,
            "category": cat,
            "gender": gender,
            "team": bool(re.search(r"Team|Mixed|Super|Duo|Duet|Pair", disc)),
            "cancelled": 'title="Cancelled"' in row,
        })
    races.sort(key=lambda r: (r["date"], r["codex"]))
    return races


def calendar_url(season, category):
    return (f"{BASE}/ski-jumping/calendar-results.html?eventselection=&place=&sectorcode=JP"
            f"&seasoncode={season}&categorycode={category}&disciplinecode=&gendercode=&racedate=&racecodex="
            f"&nationcode=&seasonmonth=X-{season}&saveselection=-1&seasonselection=")


def split_by_gap(ev, races, gap=2):
    """Mistrzostwa trwają ~2 tygodnie – dzielimy je na części (weekendy) po przerwie w startach."""
    parts = [[races[0]]]
    for r in races[1:]:
        prev = dt.date.fromisoformat(parts[-1][-1]["date"])
        if (dt.date.fromisoformat(r["date"]) - prev).days > gap:
            parts.append([])
        parts[-1].append(r)
    if len(parts) == 1:
        return [{**ev, "races": races}]
    return [{**ev, "id": f"{ev['id']}-{i + 1}", "start": p[0]["date"], "end": p[-1]["date"], "races": p}
            for i, p in enumerate(parts)]


def program_times(eh, ev_id):
    """Dni i godziny startu z PDF „Event Program” (czas lokalny skoczni).

    Baza FIS przypisuje kwalifikacje do daty konkursu, do którego się kwalifikuje
    (np. kwalifikacje w piątek mają w bazie datę sobotnią). Program zawodów ma prawdziwy
    dzień – nagłówek „27.11.2026 Event Location Races” – a przy wpisie etykietę z bazy FIS
    („28 Nov - QUA Men's IND”).

    Zwraca (tagged, untagged):
      tagged   = {(data_w_bazie, kategoria, płeć): [(prawdziwa_data, godzina)]}
      untagged = [(prawdziwa_data, "QUA", płeć, godzina)] – wpisy bez etykiety
    """
    m = re.search(r'href="([^"]+\.pdf)"[^>]*data-ga-download="Event Program"', eh)
    if not m:
        return {}, []
    try:
        import io
        import pypdf
        data, _ = fetch_bytes(m.group(1))
        t = "\n".join(pg.extract_text() or "" for pg in pypdf.PdfReader(io.BytesIO(data)).pages)
    except Exception as e:  # noqa: BLE001
        print(f"  brak programu zawodów {ev_id}: {e}", file=sys.stderr)
        return {}, []
    # Wpis zaczyna się od godziny, opis bywa łamany na kilka linii – łączymy je.
    # Nagłówek dnia to „DD.MM.RRRR Event …”; stopki stron („28.11.2026 - 29.11.2026”) pomijamy.
    entries = []
    day = None
    for line in t.splitlines():
        d = re.match(r"\s*(\d{2})\.(\d{2})\.(\d{4})\s+Event\b", line)
        if d:
            day = dt.date(int(d.group(3)), int(d.group(2)), int(d.group(1)))
            entries.append(None)
            continue
        if re.match(r"\s*\d{2}\.\d{2}\.\d{4}\s*-\s*\d{2}\.\d{2}\.\d{4}", line):
            entries.append(None)  # stopka strony – kolejne linie nie należą do poprzedniego wpisu
            continue
        if re.match(r"\s*\d{1,2}:\d{2}\b", line):
            entries.append([day, line])
        elif entries and entries[-1]:
            entries[-1][1] += " " + line
    tagged, untagged = {}, []
    for e in entries:
        if not e or not e[0]:
            continue
        day, txt = e
        mm = re.match(r"\s*(\d{1,2}:\d{2})\s+(Start Qualification|Competition start|Start Competition)\b", txt)
        if not mm:
            continue
        hhmm = mm.group(1).zfill(5)
        is_qua = "Qualification" in mm.group(2)
        tag = re.search(r"(\d{1,2}) (\w{3}) - (QUA|WC|WSC) (Men's|Women's) IND", txt)
        if tag:
            dday, mon, cat, g = tag.groups()
            if is_qua and cat != "QUA":
                # kwalifikacje opisane etykietą konkursu (np. niedzielne kwalifikacje bez osobnego wpisu w bazie)
                untagged.append((day.isoformat(), "QUA", "M" if g == "Men's" else "W", hhmm))
                continue
            if not is_qua and cat == "QUA":
                continue
            try:
                db_date = dt.date(day.year, MONTHS[mon], int(dday)).isoformat()
            except (KeyError, ValueError):
                continue
            tagged.setdefault((db_date, cat, "M" if g == "Men's" else "W"), []).append((day.isoformat(), hhmm))
        elif is_qua and re.search(r"(?i)\b(wom[ae]n|ladies|men)\b", txt):
            g = "W" if re.search(r"(?i)\b(wom[ae]n|ladies)\b", txt) else "M"
            untagged.append((day.isoformat(), "QUA", g, hhmm))
        elif is_qua:
            untagged.append((day.isoformat(), "QUA", "?", hhmm))
    # kwalifikacje bez płci w opisie – płeć najbliższego konkursu po nich tego samego dnia
    comps = sorted((d, hhmm, g) for (_, cat, g), lst in tagged.items() if cat != "QUA" for d, hhmm in lst)
    resolved = []
    for d, cat, g, hhmm in untagged:
        if g == "?":
            nxt = next((c for c in comps if c[0] == d and c[1] > hhmm), None)
            if not nxt:
                continue
            g = nxt[2]
        resolved.append((d, cat, g, hhmm))
    untagged[:] = resolved
    for v in tagged.values():
        v.sort()
    return tagged, untagged


def apply_program(races, tagged, untagged):
    """Ustawia prawdziwy dzień i godzinę startu z programu zawodów."""
    for r in sorted(races, key=lambda x: x["codex"]):
        if r["time"]:
            continue  # rozegrany – godzina z bazy FIS
        hits = tagged.get((r["date"], r["category"], r["gender"]))
        if hits:
            r["date"], r["time"] = hits.pop(0)
            continue
        if r["category"] != "QUA":
            # literówka w etykiecie programu (np. „19 Mar” pod nagłówkiem 20.03) – ten sam rodzaj
            # i płeć zaplanowane dokładnie w dniu konkursu z bazy FIS
            found = False
            for (_, cat, g), lst in tagged.items():
                for i, (day, hhmm) in enumerate(lst):
                    if cat == r["category"] and g == r["gender"] and day == r["date"]:
                        r["time"] = hhmm
                        lst.pop(i)
                        found = True
                        break
                if found:
                    break
            if found:
                continue
        if r["category"] == "QUA":
            # wpis bez etykiety: kwalifikacje tej płci w dniu konkursu albo dzień wcześniej
            for i, (day, cat, g, hhmm) in enumerate(untagged):
                gap = (dt.date.fromisoformat(r["date"]) - dt.date.fromisoformat(day)).days
                if g == r["gender"] and 0 <= gap <= 1:
                    r["date"], r["time"] = day, hhmm
                    untagged.pop(i)
                    break


def program_only_qualis(ev_id, races, tagged, untagged):
    """Kwalifikacje, które są w programie zawodów, ale FIS nie wpisał ich jeszcze do bazy
    (zwykle drugie kwalifikacje weekendu). Gdy FIS je doda, wpis z bazy zajmie miejsce tego."""
    left = [(day, g, hhmm) for day, cat, g, hhmm in untagged if cat == "QUA"]
    left += [(day, g, hhmm) for (_, cat, g), lst in tagged.items() if cat == "QUA" for day, hhmm in lst]
    out = []
    for day, g, hhmm in sorted(left):
        # tylko gdy tego dnia albo dzień później jest konkurs tej płci, a jego kwalifikacji jeszcze nie ma
        main = next((r for r in races if r["gender"] == g and r["category"] != "QUA"
                     and 0 <= (dt.date.fromisoformat(r["date"]) - dt.date.fromisoformat(day)).days <= 1
                     and not any(q["gender"] == g and q["category"] == "QUA" and q["date"] == day for q in races + out)), None)
        if not main:
            continue
        out.append({"id": f"p{ev_id}-{day}-{g}", "date": day, "time": hhmm, "codex": "",
                    "discipline": main["discipline"] + " Qualification", "category": "QUA", "gender": g,
                    "team": False, "cancelled": False, "fromProgram": True})
        print(f"  {day} kwalifikacje {g} z programu (brak w bazie FIS)")
    return out


def name_key(name, nation):
    """Klucz do dopasowania nazwiska z PDF FIS do zawodnika z bazy (bez ogonków i wielkości liter)."""
    n = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().upper()
    return re.sub(r"[^A-Z]+", " ", n).strip() + "|" + nation


def pdf_text(url):
    import io
    import pypdf
    data, _ = fetch_bytes(url)
    return "\n".join(pg.extract_text() or "" for pg in pypdf.PdfReader(io.BytesIO(data)).pages)


def startlist_names(t):
    """Zawodnicy z PDF listy startowej FIS w kolejności startu: [(„NAZWISKO Imię”, NSA)]."""
    out = []
    # wiersz zawodnika: „NAZWISKO Imię NSA”
    for m in re.finditer(r"^([A-Z][A-Z'\-]+(?: [A-Z][A-Z'\-]+)*) ([A-Z][^\n]*?) ([A-Z]{3})\s*$", t, re.M):
        if m.group(1).startswith("BIB") or m.group(3) in ("CUP", "NSA"):
            continue
        given = re.sub(r"\s+YC$", "", m.group(2))  # „YC” = żółta kartka przy nazwisku
        out.append((f"{m.group(1)} {given}", m.group(3)))
    return out


def hill_data(t):
    """HS, punkt K i rekord skoczni z nagłówka PDF FIS (lista startowa / wyniki)."""
    hs = re.search(r"HILL SIZE HS\s*/\s*\(95%\)\s*(\d{2,3})\s*m", t)
    k = re.search(r"K-POINT\s+(\d{2,3})\s*m", t)
    if not hs or not k:
        return None
    out = {"hs": int(hs.group(1)), "k": int(k.group(1))}
    # „(26 JAN 2019 STOCH K. POL G9/86.8km/h)” – kraj bywa pominięty
    rec = re.search(r"Hill Record\s+(\d{2,3}(?:\.\d)?)\s*m\s*\(\s*(\d{1,2} [A-Z]{3} \d{4})\s+([A-Z][A-Z'\- ]*?) ([A-Z][a-z]?)\.(?:\s+([A-Z]{3}))?\s+G", t)
    if rec:
        out["record"] = {"dist": float(rec.group(1)), "date": rec.group(2), "name": f"{rec.group(3).strip()} {rec.group(4)}.", "nation": rec.group(5) or ""}
    return out


def event_startlists(eh, races, index):
    """Listy startowe (trening, kwalifikacje, 1. seria) konkursów indywidualnych zawodów.

    Zwraca (by_gender, by_race, hills):
      by_gender = {płeć: [id]} – wszyscy z jakiejkolwiek listy (do oznaczania „nie startuje”),
      by_race   = {raceId: {"kind": ..., "list": [{"id"|None, "name", "nation"}]}} – lista do pokazania przy konkursie,
      hills     = {raceId: dane skoczni z nagłówka PDF}.
    """
    by_id = {r["id"]: r for r in races}
    out, by_race, hills, unknown = {}, {}, {}, set()
    for row in re.split(r'<div class="table-row', eh)[1:]:
        rid = re.search(r"raceid=(\d+)", row)
        if not rid or rid.group(1) not in by_id:
            continue
        race = by_id[rid.group(1)]
        docs = dict((kind, url) for url, kind in re.findall(r'href="([^"]+)"[^>]*data-ga-download="(Start List[^"]*)"', row))
        # przy konkursie pokazujemy jego listę: kwalifikacji / 1. serii, a zanim wyjdzie – zgłoszonych z treningu
        own = ["Start List Qualification", "Start List Training"] if race["category"] == "QUA" else ["Start List 1st Round"]
        for kind, url in docs.items():
            try:
                t = pdf_text(url)
            except Exception as e:  # noqa: BLE001
                print(f"  lista startowa {race['id']} {kind}: {e}", file=sys.stderr)
                continue
            names = startlist_names(t)
            ids = out.setdefault(race["gender"], set())
            rows = []
            for name, nsa in names:
                aid = index.get(name_key(name, nsa))
                if aid:
                    ids.add(aid)
                else:
                    unknown.add(f"{name} ({nsa})")
                rows.append({"id": aid, "name": name, "nation": nsa})
            if kind in own and rows and (race["id"] not in by_race or own.index(kind) < own.index(by_race[race["id"]]["kind"])):
                by_race[race["id"]] = {"kind": kind, "list": rows}
            hd = hill_data(t)
            if hd:
                hills[race["id"]] = hd
    if unknown:
        print(f"  listy startowe – spoza bazy: {', '.join(sorted(unknown))}")
    return {g: sorted(v) for g, v in out.items() if v}, by_race, hills


FRESH_HILLS = {}  # (miejsce, typ skoczni, płeć) -> dane z tegorocznych list startowych


def hill_type(discipline):
    return "F" if "Flying" in discipline else "N" if "Normal" in discipline else "L"


def update_hilldata(season, events, path):
    """data/hilldata.json: {"Miejsce|N/L/F": {"hs", "k", "records": {"M": {...}, "W": {...}}}}.

    Najpierw tegoroczne listy startowe (aktualny rekord), a czego brakuje – PDF z ostatnich zawodów
    w tym miejscu w zeszłym sezonie (raz dziennie, tylko dla brakujących skoczni).
    """
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    need = {}
    for ev in events:
        for r in ev["races"]:
            need.setdefault(f"{ev['place']}|{hill_type(r['discipline'])}", set()).add(r["gender"])
    for (place, typ, g), hd in FRESH_HILLS.items():
        e = data.setdefault(f"{place}|{typ}", {})
        e.update(hs=hd["hs"], k=hd["k"])
        if hd.get("record"):
            e.setdefault("records", {})[g] = hd["record"]
    today = dt.date.today().isoformat()
    missing = {key: gs for key, gs in need.items()
               if (not data.get(key, {}).get("hs") or not gs <= set(data.get(key, {}).get("records", {})))
               and data.get(key, {}).get("tried") != today}
    if missing:
        # trzy poprzednie sezony (np. Titisee-Neustadt czy Lake Placid nie co roku są w kalendarzu)
        past = []
        for prev in (season - 1, season - 2, season - 3):
            for cat in ("WC", "WSC"):
                try:
                    past += [{**x, "season": prev} for x in parse_calendar(fetch(calendar_url(prev, cat)), prev)]
                except Exception as e:  # noqa: BLE001
                    print(f"  dane skoczni – kalendarz {prev} {cat}: {e}", file=sys.stderr)
        for key, gs in missing.items():
            place, typ = key.split("|")
            e = data.setdefault(key, {})
            e["tried"] = today
            for pev in sorted((x for x in past if x["place"] == place), key=lambda x: x["start"], reverse=True):
                try:
                    eh = fetch(f"{BASE}/general/event-details.html?sectorcode=JP&eventid={pev['id']}&seasoncode={pev['season']}")
                except Exception:  # noqa: BLE001
                    continue
                races = {r["id"]: r for r in parse_event(eh, pev["season"]) if not r["team"] and hill_type(r["discipline"]) == typ}
                for row in re.split(r'<div class="table-row', eh)[1:]:
                    rid = re.search(r"raceid=(\d+)", row)
                    if not rid or rid.group(1) not in races:
                        continue
                    g = races[rid.group(1)]["gender"]
                    if g not in gs or g in e.get("records", {}):
                        continue
                    for url, kind in re.findall(r'href="([^"]+\.pdf)"[^>]*data-ga-download="([^"]+)"', row):
                        if not re.search(r"Results|Start List", kind):
                            continue
                        try:
                            hd = hill_data(pdf_text(url))
                        except Exception:  # noqa: BLE001
                            hd = None
                        if hd:
                            e.setdefault("hs", hd["hs"])
                            e.setdefault("k", hd["k"])
                            if hd.get("record"):
                                e.setdefault("records", {})[g] = hd["record"]
                            break
                if e.get("hs") and gs <= set(e.get("records", {})):
                    break
            print(f"  skocznia {key}: HS {e.get('hs')} K {e.get('k')} rekordy {sorted(e.get('records', {}))}")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)


def build_calendar(season, athletes=None):
    # cykle (Turniej Czterech Skoczni, Two Nights Tour…) mają kraj "FIS" i zawierają tylko
    # klasyfikacje łączne, które nie są osobnymi konkursami
    events = [e for e in parse_calendar(fetch(calendar_url(season, "WC")), season) if e["nation"] != "FIS"]
    # Mistrzostwa Świata (WSC) – w kalendarzu wyróżnione
    for e in parse_calendar(fetch(calendar_url(season, "WSC")), season):
        events.append({**e, "championship": True})
    # Najpierw krótsze zawody, a każdy konkurs przypisany tylko raz.
    events.sort(key=lambda e: (dt.date.fromisoformat(e["end"]) - dt.date.fromisoformat(e["start"]), e["start"]))
    seen = set()
    out = []
    for ev in events:
        eh = fetch(f"{BASE}/general/event-details.html?sectorcode=JP&eventid={ev['id']}&seasoncode={season}")
        # punktowane: konkursy indywidualne PŚ / MŚ + kwalifikacje do nich (bez drużynówek, duetów, mikstów)
        races = [r for r in parse_event(eh, season)
                 if r["category"] in ("WC", "WSC", "QUA") and not r["team"] and r["gender"] in ("M", "W") and r["id"] not in seen]
        if not races:
            continue
        seen.update(r["id"] for r in races)
        # FIS nie wpisuje godzin do bazy przed zawodami, a kwalifikacje ma pod datą konkursu –
        # prawdziwy dzień i godzinę bierzemy z programu zawodów
        if any(not r["time"] for r in races):
            tagged, untagged = program_times(eh, ev["id"])
            apply_program(races, tagged, untagged)
            races += program_only_qualis(ev["id"], races, tagged, untagged)
        races.sort(key=lambda x: (x["date"], x["time"] or "99:99", x["codex"]))
        ev["start"] = min([ev["start"]] + [r["date"] for r in races])
        ev["end"] = max([ev["end"]] + [r["date"] for r in races])
        ev["cancelled"] = all(r["cancelled"] for r in races)
        # listy startowe zbliżających się zawodów – kto faktycznie skacze w ten weekend
        soon = (dt.date.fromisoformat(ev["start"]) - dt.date.today()).days <= 4 and ev["end"] >= dt.date.today().isoformat()
        if athletes and soon:
            index = {name_key(a["name"], a["nation"]): a["id"] for a in athletes}
            sl, by_race, hd = event_startlists(eh, races, index)
            for r in races:
                if r["id"] in hd:
                    FRESH_HILLS[(ev["place"], hill_type(r["discipline"]), r["gender"])] = hd[r["id"]]
            for r in races:
                if r["id"] in by_race:
                    r["startlist"] = by_race[r["id"]]
            if sl:
                ev["startlist"] = sl
                print(f"  {ev['place']}: listy startowe " + ", ".join(f"{g} {len(v)}" for g, v in sl.items()))
        parts = split_by_gap(ev, races) if ev.get("championship") else [{**ev, "races": races}]
        out.extend(parts)
        for p in parts:
            print(f"  {p['start']} {p['place']}{' (MŚ)' if p.get('championship') else ''}: {len(p['races'])} konkursów{' (odwołane)' if p['cancelled'] else ''}")
    out.sort(key=lambda e: e["start"])
    return out


def weekend_counts(season):
    """Ile weekendów PŚ (z rozegranym konkursem indywidualnym) miał dany sezon – osobno mężczyźni i kobiety.

    Weekend = zawody, których terminy na siebie zachodzą (tak samo grupuje aplikacja).
    """
    events = [e for e in build_calendar(season) if not e.get("championship")]
    events.sort(key=lambda e: e["start"])
    groups = []
    for ev in events:
        if groups and ev["start"] <= groups[-1]["end"]:
            groups[-1]["end"] = max(groups[-1]["end"], ev["end"])
            groups[-1]["races"] += ev["races"]
        else:
            groups.append({"end": ev["end"], "races": list(ev["races"])})
    count = {"M": 0, "W": 0}
    for g in groups:
        for gender in count:
            if any(r["category"] == "WC" and r["gender"] == gender and not r["cancelled"] for r in g["races"]):
                count[gender] += 1
    return count


def bio_birth_year(cid):
    """Rok urodzenia z biogramu zawodnika w FIS (None, gdy FIS go nie podaje)."""
    try:
        h = fetch(f"{BASE}/general/athlete-biography.html?sectorcode=JP&competitorid={cid}")
        i = h.find("Birthdate")
        m = re.search(r"Birthdate.*?(\d{4})", text(h[i:i + 400])) if i >= 0 else None
        return int(m.group(1)) if m else None
    except Exception as e:  # noqa: BLE001
        print(f"  biogram {cid}: {e}", file=sys.stderr)
        return None


def retired_scorers(prev, athletes_path, out, cache):
    """Zawodnicy z punktami PŚ zeszłego sezonu, których nie ma już wśród aktywnych w FIS."""
    with open(athletes_path, encoding="utf-8") as f:
        active = {a["id"] for a in json.load(f)["athletes"]}
    res = []
    for gender in ("M", "W"):
        for r in prev.get(gender, []):
            if r["id"] in active:
                continue
            if r["id"] in cache and cache[r["id"]].get("born"):
                res.append(cache[r["id"]])
                continue
            born, photo = None, None
            try:
                h = fetch(f"{BASE}/general/athlete-biography.html?sectorcode=JP&competitorid={r['id']}")
                m = re.search(r"Birthdate.*?(\d{4})", text(h[h.find("Birthdate"):h.find("Birthdate") + 400]))
                born = int(m.group(1)) if m else None
                data, ctype = fetch_bytes(f"{BASE}/general/load-competitor-picture/{r['id']}.html")
                if ctype.startswith("image/") and len(data) > 1500:
                    ext = "png" if "png" in ctype else "jpg"
                    os.makedirs(os.path.join(out, "photos"), exist_ok=True)
                    with open(os.path.join(out, "photos", f"{r['id']}.{ext}"), "wb") as f:
                        f.write(data)
                    photo = f"photos/{r['id']}.{ext}"
            except Exception as e:  # noqa: BLE001
                print(f"  biogram {r['name']}: {e}", file=sys.stderr)
            res.append({"id": r["id"], "name": r["name"], "nation": r["nation"], "gender": gender,
                        "born": born, "wc": r["points"], "wcRank": r["rank"], "photo": photo, "retired": True})
    print(f"  emeryci z punktami: {', '.join(x['name'] for x in res) or 'brak'}")
    return res


# ---------------------------------------------------------------- wyniki

def parse_results(h):
    body = h[h.find('id="events-info-results"'):]
    out = []
    for row in re.split(r'<a class="table-row"', body)[1:]:
        cid = re.search(r"competitorid=(\d+)", row)
        name = re.search(r'g-lg g-md g-sm g-xs justify-left bold">\s*(.*?)\s*<', row, re.S)
        if not cid or not name:
            continue
        rank = re.search(r'g-xs-2 justify-right pr-1 bold">\s*(\d*)\s*<', row)
        nation = re.search(r'country__name-short">(\w+)<', row)
        jumps = []
        for item in re.findall(r'split-row__item reset-padding.*?</div>\s*</div>\s*</div>', row, re.S):
            vals = [v.strip() for v in re.findall(r'style="text-align: right">\s*([^<]*?)\s*<', item)]
            if len(vals) >= 2 and re.match(r"^\d+(\.\d)?$", vals[1]):
                jumps.append(float(vals[1]))
        total = re.findall(r'justify-right blue bold hidden-sm hidden-xs">\s*([\d.]+)', row)
        out.append({
            "id": cid.group(1),
            "name": html.unescape(name.group(1)).strip(),
            "nation": nation.group(1) if nation else "",
            "rank": int(rank.group(1)) if rank and rank.group(1) else None,
            "jumps": jumps,
            "total": float(total[0]) if total else None,
        })
        # wiersze bez miejsca (DSQ, DNS) są na końcu listy
    return out


def results_pdf_url(h):
    """Link do oficjalnego PDF z wynikami (konkurs lub kwalifikacje)."""
    for m in re.finditer(r'data-link="([^"]+\.pdf)"[^>]*?data-ga-download="([^"]*)"', h, re.S):
        if "Results" in m.group(2) and "Start" not in m.group(2):
            return m.group(1)
    return None


def parse_hill_record(pdf_bytes):
    """Rekord skoczni z protokołu FIS: {'distance': 146.0, 'holders': [{'date': '2009-12-06', 'name': 'AMMAN S.'}]}"""
    try:
        import io
        import pypdf
    except ImportError:
        print("  brak pypdf – rekordy skoczni pominięte (pip install pypdf)", file=sys.stderr)
        return None
    try:
        t = pypdf.PdfReader(io.BytesIO(pdf_bytes)).pages[0].extract_text()
    except Exception as e:  # noqa: BLE001
        print(f"  nie udało się odczytać PDF: {e}", file=sys.stderr)
        return None
    m = re.search(r"Hill Record\s+(\d+(?:\.\d)?)\s*m", t)
    hs = re.search(r"HILL SIZE HS\s*/\s*\(95%\)\s*(\d+)\s*m", t)
    if not m:
        return None
    holders = []
    for d, mon, y, name in re.findall(r"\((\d{1,2}) ([A-Z]{3}) (\d{4}) (.+?) [A-Z]{3} G", t[m.end():m.end() + 400]):
        try:
            date = dt.date(int(y), MONTHS[mon.capitalize()], int(d)).isoformat()
        except (KeyError, ValueError):
            continue
        holders.append({"date": date, "name": name.strip()})
    return {"distance": float(m.group(1)), "holders": holders, "hs": int(hs.group(1)) if hs else None}


def record_breakers(rows, record, race_date):
    """Kto ustanowił nowy rekord skoczni w tym konkursie.

    Protokół może podawać rekord sprzed konkursu (wtedy liczy się skok dłuższy od niego) albo już
    zaktualizowany (wtedy autorzy z datą konkursu). Wyrównanie starego rekordu nie jest nowym rekordem.
    """
    if not record:
        return []
    best = max((j for r in rows for j in r["jumps"]), default=0)
    today = [h for h in record["holders"] if h["date"] == race_date]
    older = [h for h in record["holders"] if h["date"] < race_date]
    if today and not older:
        target = record["distance"]
    elif best > record["distance"]:
        target = best
    else:
        return []
    return [r["id"] for r in rows if target in r["jumps"]]


def build_results(race, outdir):
    path = os.path.join(outdir, "results", f"{race['id']}.json")
    old = None
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
        # wyniki z Berkutschi (zapasowe źródło) zawsze zastępujemy danymi FIS
        if old.get("final") and "hillRecord" in old and old.get("source") != "berkutschi":
            return old
    h = fetch(f"{BASE}/general/results.html?sectorcode=JP&raceid={race['id']}")
    rows = parse_results(h)
    # przed konkursem FIS pokazuje tu listę startową (numery bez odległości i not) – to nie są wyniki;
    # przyjmujemy wyniki dopiero, gdy każdy sklasyfikowany ma odległość albo notę
    ranked = [r for r in rows if r["rank"]]
    if not ranked or not all(r["jumps"] or r["total"] for r in ranked):
        print(f"  {race['id']}: brak pełnych wyników ({len(rows)} wierszy, {len(ranked)} z miejscem, "
              f"{sum(1 for r in ranked if r['jumps'] or r['total'])} z odległością/notą)")
        return old
    record = old.get("hillRecord") if old else None
    if not record:
        url = results_pdf_url(h)
        if url:
            try:
                record = parse_hill_record(fetch_bytes(url)[0])
            except Exception as e:  # noqa: BLE001
                print(f"  brak PDF {race['id']}: {e}", file=sys.stderr)
    days_ago = (dt.date.today() - dt.date.fromisoformat(race["date"])).days
    data = {
        "raceId": race["id"],
        "date": race["date"],
        # po 2 dniach uznajemy wyniki za ostateczne (FIS czasem poprawia DSQ)
        "final": days_ago >= 2,
        "fetched": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "hillRecord": record,
        "recordBreakers": record_breakers(rows, record, race["date"]),
        "results": rows,
    }
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    return data


def save(obj, path):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", type=int, default=current_season())
    ap.add_argument("--out", default="data")
    ap.add_argument("--skip-athletes", action="store_true", help="nie odświeżaj listy zawodników")
    args = ap.parse_args()
    out = args.out
    today = dt.date.today().isoformat()

    print(f"Sezon {args.season - 1}/{args.season % 100:02d}")
    athletes_path = os.path.join(out, "athletes.json")
    if not (args.skip_athletes and os.path.exists(athletes_path)):
        print("Zawodnicy (wszyscy aktywni w FIS)...")
        lst = build_athletes(args.season)
        download_photos(lst, out)
        save({"season": args.season, "generated": today, "athletes": lst}, athletes_path)

    print("Kalendarz...")
    with open(athletes_path, encoding="utf-8") as f:
        known = json.load(f)["athletes"]
    events = build_calendar(args.season, known)

    print("Wyniki...")
    for ev in events:
        for race in ev["races"]:
            if race["cancelled"] or race["date"] > today or race.get("fromProgram"):
                continue
            res = build_results(race, out)
            race["hasResults"] = bool(res)
            if res:
                print(f"  {race['date']} {ev['place']} {race['category']} {race['gender']}: {len(res['results'])} zawodników")
    update_hilldata(args.season, events, os.path.join(out, "hilldata.json"))
    save({"season": args.season, "updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
          "events": events}, os.path.join(out, "calendar.json"))

    # wszystkie wyniki w jednym pliku – strona wczytuje jeden plik zamiast kilkuset
    bundle = {}
    for ev in events:
        for race in ev["races"]:
            path = os.path.join(out, "results", f"{race['id']}.json")
            if race.get("hasResults") and os.path.exists(path):
                with open(path, encoding="utf-8") as f:
                    bundle[race["id"]] = json.load(f)
    with open(os.path.join(out, "results.json"), "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, separators=(",", ":"))

    # zawodnicy spoza listy, którzy wystartowali w tym sezonie
    with open(athletes_path, encoding="utf-8") as f:
        adata = json.load(f)
    known = {a["id"] for a in adata["athletes"]}
    added = 0
    for ev in events:
        for race in ev["races"]:
            path = os.path.join(out, "results", f"{race['id']}.json")
            if not race.get("hasResults") or not os.path.exists(path):
                continue
            with open(path, encoding="utf-8") as f:
                for r in json.load(f)["results"]:
                    if r["id"] not in known:
                        known.add(r["id"])
                        adata["athletes"].append({"id": r["id"], "name": r["name"], "nation": r["nation"],
                                                  "gender": race["gender"], "born": None,
                                                  "wc": 0, "wcRank": None, "coc": 0, "gp": 0})
                        added += 1
    if added:
        print(f"  dopisano {added} nowych zawodników")
        save(adata, athletes_path)

    # końcowa klasyfikacja zeszłego sezonu; bieżącą aplikacja liczy sama z wyników
    # (dla nierozpoczętego sezonu FIS zwraca tu inne dane niż zera)
    print("Klasyfikacja PŚ zeszłego sezonu...")
    stand = {"season": args.season, "updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")}
    for key, season in (("previous", args.season - 1),):
        stand[key] = {}
        for gender in ("M", "W"):
            try:
                rows = standings(season, gender)
            except Exception as e:  # noqa: BLE001
                print(f"  brak klasyfikacji {season} {gender}: {e}", file=sys.stderr)
                rows = []
            stand[key][gender] = rows
            print(f"  {season} {gender}: {len(rows)}")
    # liczba weekendów PŚ zeszłego sezonu (osobno M/K) – do średnich „na weekend”; liczona raz i zapamiętana
    path = os.path.join(out, "standings.json")
    old = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    prev_w = old.get("previous", {}).get("weekends") if old.get("season") == args.season else None
    if not prev_w:
        try:
            prev_w = weekend_counts(args.season - 1)
        except Exception as e:  # noqa: BLE001
            print(f"  nie udało się policzyć weekendów: {e}", file=sys.stderr)
    if prev_w:
        stand["previous"]["weekends"] = prev_w
        print(f"  weekendy PŚ {args.season - 1}: {prev_w}")
    # punktujący w zeszłym sezonie, którzy zakończyli karierę (do Skokdle) – z rocznikiem i portretem
    old_ret = {r["id"]: r for r in old.get("previous", {}).get("retired", [])} if old.get("season") == args.season else {}
    stand["previous"]["retired"] = retired_scorers(stand["previous"], athletes_path, out, old_ret)
    save(stand, path)
    print("Gotowe.")


# Kod wyjścia, gdy serwer FIS nie odpowiada (503, 403, przekroczony czas) – workflow pomija wtedy
# uruchomienie bez błędu (i bez maila z GitHuba). Prawdziwe błędy w kodzie dalej kończą się błędem.
FIS_DOWN = 75

if __name__ == "__main__":
    try:
        main()
    except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
        print(f"FIS niedostępny: {e}", file=sys.stderr)
        sys.exit(FIS_DOWN)
