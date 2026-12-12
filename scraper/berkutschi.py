"""Zapasowe źródło wyników: Berkutschi (berkutschi.com), gdy FIS blokuje bota.

- konkursy indywidualne PŚ / MŚ: strona wyników Berkutschi (miejsce, odległości, nota),
- kwalifikacje: dane relacji live Berkutschi (live.berkutschi.com) – mają numer codex FIS,
  więc łączą się z konkursami z naszego kalendarza. Kanał live jest używany ponownie co weekend,
  dlatego kwalifikacje trzeba złapać w ciągu ~2 dni od skoków.

Kalendarz i lista zawodników zostają z FIS (data/calendar.json, data/athletes.json).
Zapisane wyniki mają "source": "berkutschi" – gdy FIS znów odpowie, fis.py nadpisze je swoimi.
Gdy nie brakuje żadnych wyników, skrypt nie wysyła ani jednego zapytania.

    python scraper/berkutschi.py [--out data]
"""
import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import unicodedata
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))
from fis import UA, hill_type, name_key, record_breakers, save  # noqa: E402

SITE = "https://berkutschi.com"
LIVE = "https://live.berkutschi.com"
MONTHS = {m: i + 1 for i, m in enumerate("JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split())}


def get(url, as_json=False):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json" if as_json else "text/html"})
    with urllib.request.urlopen(req, timeout=60) as r:
        body = r.read().decode("utf-8", errors="replace")
    return json.loads(body) if as_json else body


def plain(s):
    """Bez ogonków, małe litery, tylko litery – do porównywania nazw miejscowości."""
    s = unicodedata.normalize("NFKD", html.unescape(s)).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z]+", "", s)


def tokens(name):
    n = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().upper()
    return frozenset(re.findall(r"[A-Z]+", n))


class Matcher:
    """Berkutschi podaje „Nazwisko, Imię” bez numeru FIS – dopasowujemy po nazwisku i kraju."""

    def __init__(self, athletes):
        self.athletes = athletes
        self.by_key = {name_key(a["name"], a["nation"]): a for a in athletes}
        self.by_tokens = {}
        for a in athletes:
            self.by_tokens.setdefault((tokens(a["name"]), a["nation"]), []).append(a)
        self.added = []

    def find(self, name, nation, gender, add=True):
        last, _, first = name.partition(",")
        a = self.by_key.get(name_key(f"{last} {first}", nation))
        if not a:
            cands = [x for x in self.by_tokens.get((tokens(name), nation), []) if x["gender"] == gender]
            a = cands[0] if len(cands) == 1 else None
        if a or not add:
            return a
        # nowy zawodnik (nie ma go w bazie z FIS) – tymczasowy identyfikator
        full = f"{last.strip().upper()} {first.strip()}".strip()
        aid = "bk-" + re.sub(r"[^a-z]+", "-", unicodedata.normalize("NFKD", full).encode("ascii", "ignore").decode().lower()).strip("-")
        a = {"id": aid, "name": full, "nation": nation, "gender": gender, "born": None,
             "wc": 0, "wcRank": None, "coc": 0, "gp": 0}
        self.athletes.append(a)
        self.by_key[name_key(full, nation)] = a
        self.by_tokens.setdefault((tokens(full), nation), []).append(a)
        self.added.append(a)
        print(f"  ! nie znaleziono w bazie: {name} {nation} -> {aid}")
        return a


# ------------------------------------------------------------------ konkursy (strona wyników)

def results_list(season):
    """Wiersze listy wyników sezonu: data, miejscowość, kategorie, płeć, drużynowy, id strony."""
    h = get(f"{SITE}/pl/front/results?season={season - 1}%2F{season % 100:02d}")
    out = []
    for row in re.findall(r"<tr>.*?</tr>", h, re.S):
        d = re.search(r'table-date">(\d\d)\.(\d\d)\.(\d{4})<', row)
        place = re.search(r'table-venue[^>]*>.*?<span>([^<]+)</span>', row, re.S)
        rid = re.search(r'/front/results/(\d+)"', row)
        if not (d and place and rid):
            continue
        labels = [html.unescape(x).strip() for x in re.findall(r'class="label sort-label[^"]*"[^>]*>(?:<i[^>]*></i>)?\s*([^<]+)<', row)]
        gender = "M" if "Panowie" in labels else "W" if "Panie" in labels else None
        out.append({"date": f"{d.group(3)}-{d.group(2)}-{d.group(1)}", "place": plain(place.group(1)),
                    "labels": labels, "gender": gender, "team": any("Dru" in x or "Mixed" in x for x in labels),
                    "id": rid.group(1)})
    return out


def parse_result_page(h):
    rows = []
    for row in re.findall(r"<tr>.*?</tr>", h, re.S):
        tds = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        name = re.search(r"/front/stats_personal/[^\"]+\">([^<]+)</a>", row)
        nation = re.search(r'nation-code">(\w+)<', row)
        if len(tds) < 7 or not name or not nation:
            continue
        cell = [re.sub(r"<[^>]+>", "", t).strip() for t in tds]
        num = lambda s: float(s) if re.match(r"^\d+(\.\d+)?$", s) else None  # noqa: E731
        rows.append({"name": html.unescape(name.group(1)).strip(), "nation": nation.group(1),
                     "rank": int(cell[0]) if cell[0].isdigit() else None,
                     "jumps": [j for j in (num(cell[4]), num(cell[5])) if j is not None],
                     "total": num(cell[6])})
    return rows


# ------------------------------------------------------------------ kwalifikacje (relacja live)

def live_channels():
    """Numery kanałów relacji live z programów najbliższych zawodów (PŚ panów i pań)."""
    events = set()
    for sort in ("worldcup_men_full", "worldcup_ladies_full"):
        events.update(re.findall(r"/front/events/(\d+)/", get(f"{SITE}/pl/front/calendars?sort={sort}")))
    chans = set()
    for e in sorted(events):
        chans.update(re.findall(r"live\.berkutschi\.com/react/skijumping/(\d+)", get(f"{SITE}/pl/front/events/{e}/program")))
    return sorted(chans, key=int)


def quali_done(data):
    """Kwalifikacje zakończone: komunikat „completed”/„official” albo relacja jest już w dalszej serii."""
    states = data.get("available_states") or []
    if "q" in states and states.index("q") < len(states) - 1:
        return True
    return any(re.search(r"completed|official", m.get("text", ""), re.I) for m in data.get("messages") or [])


# ------------------------------------------------------------------ listy startowe (relacja live)
# Kanał relacji live ma numer codexu FIS konkursu (kwalifikacje 0016 -> /events/16.json).
# Lista startowa pojawia się w nim, gdy rusza trening / kwalifikacje / 1. seria.
SL_RANK = {"Start List Training": 0, "Start List Qualification": 1, "Start List 1st Round": 1}


def update_startlists(cal, matcher, today):
    """Dopisuje listy startowe do konkursów z najbliższych 3 dni. Zwraca, czy coś się zmieniło."""
    changed = False
    soon = (today + dt.timedelta(days=2)).isoformat()
    for ev in cal["events"]:
        for race in ev["races"]:
            if race["cancelled"] or not race.get("codex") or not (today.isoformat() <= race["date"] <= soon):
                continue
            best = "Start List Qualification" if race["category"] == "QUA" else "Start List 1st Round"
            have = (race.get("startlist") or {}).get("kind")
            if have == best:
                continue
            try:
                d = (get(f"{LIVE}/events/{int(race['codex'])}.json", as_json=True) or {}).get("data") or {}
            except Exception as e:  # noqa: BLE001
                print(f"  lista startowa {race['date']} {ev['place']} {race['category']} {race['gender']}: {e}")
                continue
            sl = d.get("startlist") or {}
            jumpers = sl.get("jumpers") or []
            # tylko 1. seria (2. seria to już tylko 30 najlepszych); trening tylko przed kwalifikacjami
            if not jumpers or str(sl.get("runno", "1")) != "1":
                continue
            kind = "Start List Training" if d.get("status") == "t" and race["category"] == "QUA" else best
            if have and SL_RANK.get(have, -1) >= SL_RANK[kind]:
                continue
            rows = []
            for j in jumpers:  # w kolejności startu, jak w relacji (i w PDF FIS)
                nation = (j.get("nat") or "").upper()
                a = matcher.find(f"{j.get('lastname', '')}, {j.get('firstname', '')}", nation, race["gender"], add=False)
                rows.append({"id": a["id"] if a else None,
                             "name": a["name"] if a else f"{j.get('lastname', '')} {j.get('firstname', '')}".strip(),
                             "nation": nation})
            race["startlist"] = {"kind": kind, "list": rows}
            ids = set((ev.get("startlist") or {}).get(race["gender"], [])) | {r["id"] for r in rows if r["id"]}
            ev["startlist"] = {**(ev.get("startlist") or {}), race["gender"]: sorted(ids)}
            unknown = [f"{r['name']} ({r['nation']})" for r in rows if not r["id"]]
            print(f"  lista startowa {race['date']} {ev['place']} {race['category']} {race['gender']}: {len(rows)} ({kind})"
                  + (f", spoza bazy: {', '.join(unknown)}" if unknown else ""))
            changed = True
    return changed


# ------------------------------------------------------------------ wspólne

def parse_record_date(s):
    m = re.match(r"(\d{1,2}) ([A-Z]{3}) (\d{4})", s or "")
    return dt.date(int(m.group(3)), MONTHS[m.group(2)], int(m.group(1))).isoformat() if m and m.group(2) in MONTHS else None


def hill_record(place, race, hilldata, saved):
    """Rekord skoczni przed konkursem: z hilldata (FIS) i z wcześniejszych wyników tego sezonu na tej skoczni."""
    rec = (hilldata.get(f"{place}|{hill_type(race['discipline'])}") or {})
    r = rec.get("records", {}).get(race["gender"])
    best = {"distance": r["dist"], "holders": [{"date": parse_record_date(r.get("date")), "name": r.get("name", "")}],
            "hs": rec.get("hs")} if r else None
    for other in saved:
        if other["date"] >= race["date"]:
            continue
        for x in other["results"]:
            for j in x["jumps"]:
                if not best or j > best["distance"]:
                    best = {"distance": j, "holders": [{"date": other["date"], "name": x["name"]}], "hs": rec.get("hs")}
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data")
    args = ap.parse_args()
    out = args.out
    today = dt.date.today()

    cal_path = os.path.join(out, "calendar.json")
    ath_path = os.path.join(out, "athletes.json")
    with open(cal_path, encoding="utf-8") as f:
        cal = json.load(f)
    with open(ath_path, encoding="utf-8") as f:
        adata = json.load(f)
    hd_path = os.path.join(out, "hilldata.json")
    hilldata = json.load(open(hd_path, encoding="utf-8")) if os.path.exists(hd_path) else {}

    def load(race):
        p = os.path.join(out, "results", f"{race['id']}.json")
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                return json.load(f)
        return None

    # czego brakuje: konkursy z ostatniego tygodnia i kwalifikacje z ostatnich 2 dni bez wyników
    # (albo z niepełnymi wynikami z Berkutschi)
    pending = []
    for ev in cal["events"]:
        for race in ev["races"]:
            if race["cancelled"] or race.get("team") or race["date"] > today.isoformat():
                continue
            age = (today - dt.date.fromisoformat(race["date"])).days
            if age > (2 if race["category"] == "QUA" else 7):
                continue
            old = load(race)
            if old and (old.get("source") != "berkutschi" or old.get("final")):
                continue
            pending.append((ev, race))
    matcher = Matcher(adata["athletes"])
    print("Berkutschi: listy startowe...")
    sl_changed = update_startlists(cal, matcher, today)
    if not pending:
        print("Berkutschi: brak brakujących wyników")
        if sl_changed:
            save(cal, cal_path)
        return
    print("Berkutschi: brakuje " + ", ".join(f"{r['date']} {e['place']} {r['category']} {r['gender']}" for e, r in pending))

    saved_by_hill = {}  # wcześniejsze wyniki na tej samej skoczni – do rekordu
    for ev in cal["events"]:
        for race in ev["races"]:
            res = load(race)
            if res and race["category"] != "QUA":
                saved_by_hill.setdefault((ev["place"], hill_type(race["discipline"]), race["gender"]), []).append(res)

    def store(ev, race, rows, ok_msg):
        results = []
        for r in rows:
            a = matcher.find(r["name"], r["nation"], race["gender"])
            results.append({"id": a["id"], "name": a["name"], "nation": a["nation"], "rank": r["rank"],
                            "jumps": r["jumps"], "total": r["total"]})
        results.sort(key=lambda x: (x["rank"] is None, x["rank"] or 0))
        days_ago = (today - dt.date.fromisoformat(race["date"])).days
        data = {"raceId": race["id"], "date": race["date"], "final": days_ago >= 2, "source": "berkutschi",
                "fetched": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")}
        if race["category"] != "QUA":
            rec = hill_record(ev["place"], race, hilldata,
                              saved_by_hill.get((ev["place"], hill_type(race["discipline"]), race["gender"]), []))
            data["hillRecord"] = rec
            data["recordBreakers"] = record_breakers(results, rec, race["date"]) if rec else []
        else:
            data["hillRecord"] = None
            data["recordBreakers"] = []
        data["results"] = results
        old = load(race)
        # bez zmian w wynikach nie nadpisujemy pliku (inaczej co 15 min commit z samym znacznikiem czasu)
        if old and old.get("results") == results and old.get("final") == data["final"]:
            race["hasResults"] = True
            print(f"  {race['date']} {ev['place']} {race['category']} {race['gender']}: bez zmian")
            return
        save(data, os.path.join(out, "results", f"{race['id']}.json"))
        race["hasResults"] = True
        print(f"  {race['date']} {ev['place']} {race['category']} {race['gender']}: {len(results)} zawodników ({ok_msg})")

    # konkursy
    comps = [(e, r) for e, r in pending if r["category"] != "QUA"]
    if comps:
        listing = results_list(cal["season"])
        for ev, race in comps:
            want = "WC" if race["category"] == "WC" else None
            hits = [x for x in listing if x["date"] == race["date"] and x["gender"] == race["gender"] and not x["team"]
                    and (x["place"].startswith(plain(ev["place"])) or plain(ev["place"]).startswith(x["place"]))
                    and ((want in x["labels"]) if want else ("WC" not in x["labels"]))]
            if len(hits) != 1:
                print(f"  {race['date']} {ev['place']} {race['gender']}: brak wyników na Berkutschi ({len(hits)} pasujących)")
                continue
            rows = parse_result_page(get(f"{SITE}/pl/front/results/{hits[0]['id']}"))
            ranked = [r for r in rows if r["rank"]]
            if not ranked or not all(r["jumps"] or r["total"] for r in ranked):
                print(f"  {race['date']} {ev['place']} {race['gender']}: wyniki jeszcze niepełne")
                continue
            store(ev, race, rows, f"strona {hits[0]['id']}")

    # kwalifikacje
    qualis = [(e, r) for e, r in pending if r["category"] == "QUA"]
    if qualis:
        by_codex = {}
        for ev, race in qualis:
            if race.get("codex"):
                by_codex[(int(race["codex"]), race["gender"])] = (ev, race)
            else:
                print(f"  {race['date']} {ev['place']} kwalifikacje {race['gender']}: brak codexu FIS – pomijam")
        # kanały z programów weekendu + kanał o numerze codexu kwalifikacji (bywa niepodpięty do programu
        # i bez opisu zawodów – np. kwalifikacje panów w Titisee-Neustadt 12.12.2026)
        chans = live_channels() if by_codex else []
        chans += [str(c) for c, _ in by_codex if str(c) not in chans]
        for ch in chans:
            if not by_codex:
                break
            d = get(f"{LIVE}/events/{ch}.json", as_json=True)
            info = d.get("event") or {}
            data = d.get("data") or {}
            rinfo = data.get("raceinfo") or {}
            gender = {"men": "M", "ladies": "W"}.get(info.get("gender")) or rinfo.get("gender")
            codes = [int(c) for c in re.findall(r"\d+", str(info.get("fiscodex", "")))]
            if not codes and rinfo.get("discipline") == "Q" and ch.isdigit():
                codes = [int(ch)]
            hit = next(((c, by_codex[(c, gender)]) for c in codes if (c, gender) in by_codex), None)
            if not hit:
                continue
            ev, race = hit[1]
            q = get(f"{LIVE}/events/{ch}/results.json?round=q", as_json=True) if "q" in (data.get("available_states") or []) else []
            q = q if isinstance(q, list) else []
            # koniec: komunikat relacji, dzień po kwalifikacjach albo komplet wyników z listy startowej
            bibs = {str(j.get("bib")) for j in (data.get("startlist") or {}).get("jumpers") or []}
            full = bool(bibs) and bibs <= {str(r.get("bib")) for r in q}
            if not (quali_done(data) or (q and race["date"] < today.isoformat()) or full):
                print(f"  {race['date']} {ev['place']} kwalifikacje {race['gender']}: jeszcze trwają")
                continue
            rows = [{"name": r["name"], "nation": (r.get("nation") or "").upper(),
                     "rank": None if r.get("dq") or r.get("dns") else r.get("final_rank"),
                     "jumps": [r["length1"]] if r.get("length1") else [], "total": r.get("total")}
                    for r in q if not r.get("dns")]
            if rows:
                store(ev, race, rows, f"live {ch}, codex {hit[0]}")
                del by_codex[(hit[0], gender)]

    # pliki zbiorcze jak w fis.py
    cal["updated"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
    save(cal, cal_path)
    bundle = {}
    for ev in cal["events"]:
        for race in ev["races"]:
            res = load(race) if race.get("hasResults") else None
            if res:
                bundle[race["id"]] = res
    with open(os.path.join(out, "results.json"), "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, separators=(",", ":"))
    if matcher.added:
        save(adata, ath_path)
        print(f"  dopisano {len(matcher.added)} nowych zawodników")


if __name__ == "__main__":
    main()
