"""Jednorazowo: historyczne konkursy do gry „Konkurs dnia” (zgadnij zawody po top 10).

Źródło: archiwum wyników Berkutschi. Bierze konkursy indywidualne igrzysk, MŚ, MŚ w lotach
i Turnieju Czterech Skoczni (tylko mężczyźni), wybiera 150 najbardziej znanych i zapisuje ich top 10.

    python scraper/history.py [--out data/history.json] [--from 2000]
"""
import argparse
import html
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from berkutschi import SITE, get, parse_result_page  # noqa: E402

KINDS = {"OG": "IO", "WM": "MŚ", "SFWM": "MŚL", "4HT": "TCS"}


def season_list(season, sorts):
    q = "&".join(f"sorts%5B%5D={s}" for s in sorts)
    out, page = [], 1
    while True:
        h = get(f"{SITE}/pl/front/results?season={season - 1}%2F{season % 100:02d}&{q}&page={page}")
        for row in re.findall(r"<tr>.*?</tr>", h, re.S):
            d = re.search(r'table-date">(\d\d)\.(\d\d)\.(\d{4})<', row)
            place = re.search(r'table-venue[^>]*>.*?<span>([^<]+)</span>', row, re.S)
            nat = re.search(r'flag-icon" title="(\w+)"', row)
            hs = re.search(r'class="hs">HS(\d+)<', row)
            rid = re.search(r'/front/results/(\d+)"', row)
            if not (d and place and rid):
                continue
            labels = [html.unescape(x).strip() for x in re.findall(r'class="label sort-label[^"]*"[^>]*>(?:<i[^>]*></i>)?\s*([^<]+)<', row)]
            out.append({"date": f"{d.group(3)}-{d.group(2)}-{d.group(1)}", "place": html.unescape(place.group(1)).strip(),
                        "nation": nat.group(1) if nat else "", "hs": int(hs.group(1)) if hs else None, "labels": labels,
                        "gender": "M" if "Panowie" in labels else "W" if "Panie" in labels else None,
                        "team": any("Dru" in x or "Mixed" in x or "Mikst" in x for x in labels), "id": rid.group(1)})
        if f"page={page + 1}" not in h:
            return out
        page += 1
        time.sleep(0.5)


def hill_kind(hs):
    return "?" if not hs else "mamucia" if hs >= 185 else "duża" if hs >= 110 else "normalna"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/history.json")
    ap.add_argument("--from", dest="first", type=int, default=2000)
    ap.add_argument("--n", type=int, default=150)
    ap.add_argument("--since", default="2000-01-01", help="najstarsza data konkursu")
    args = ap.parse_args()

    allev = []
    for season in range(args.first, 2027):
        rows = [r for r in season_list(season, list(KINDS)) if not r["team"] and r["gender"] == "M" and r["date"] >= args.since]  # tylko panowie
        print(season, len(rows))
        allev += rows
        time.sleep(0.5)

    def kind(r):
        for k in ("OG", "WM", "SFWM", "4HT"):
            if k in r["labels"]:
                return k
        return None

    # popularność: igrzyska > MŚ > finał TCS / MŚ w lotach > reszta TCS; nowsze wyżej
    def score(r):
        k = kind(r)
        base = {"OG": 100, "WM": 80, "SFWM": 60, "4HT": 40}[k]
        if k == "4HT" and r["place"] == "Bischofshofen":
            base = 65
        if k == "4HT" and r["place"] in ("Garmisch-Partenkirchen",):
            base = 45
        year = int(r["date"][:4])
        # starsze niż 1990: tylko igrzyska (Sapporo 1972, Calgary 1988…)
        if year < 1990 and k != "OG":
            base -= 60
        return base + (year - 1990) * 1.2

    pool = sorted((r for r in allev if kind(r)), key=score, reverse=True)
    picked, out = [], []
    for r in pool:
        if len(out) >= args.n:
            break
        res = parse_result_page(get(f"{SITE}/pl/front/results/{r['id']}"))
        top = [x for x in res if x["rank"] and x["rank"] <= 10][:10]
        time.sleep(0.4)
        if len(top) < 10:
            print("  za mało wyników:", r["date"], r["place"], len(top))
            continue
        k = kind(r)
        out.append({"id": r["id"], "date": r["date"], "place": r["place"], "nation": r["nation"], "hs": r["hs"],
                    "hill": hill_kind(r["hs"]), "kind": KINDS[k], "gender": r["gender"],
                    "top": [{"rank": x["rank"], "name": x["name"], "nation": x["nation"], "jumps": x["jumps"], "total": x["total"]} for x in top]})
        print(f"  {r['date']} {r['place']} {KINDS[k]} {r['gender']}: {top[0]['name']}")
    out.sort(key=lambda x: x["date"])
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"source": "berkutschi.com", "competitions": out}, f, ensure_ascii=False, separators=(",", ":"))
    print(len(out), "konkursów ->", args.out)


if __name__ == "__main__":
    main()
