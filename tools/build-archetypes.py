#!/usr/bin/env python3
"""
Builds archetypes.json for the tracker's Card Connections feature.

archetypes.json maps each card (by passcode / id) to its game archetype codes ("setcodes"), plus a
code -> archetype name table, plus the list of known cards that have no archetype. This is the same data the game itself uses, so it knows about
sub-archetypes (Elemental HERO is also HERO) and cards that belong to more than one archetype,
neither of which YGOPRODeck's single `archetype` field can express.

Source: community game database used by EDOPro (NOT published by Konami):
  https://github.com/ProjectIgnis/BabelCDB          (card setcodes)
  https://github.com/ProjectIgnis/Distribution      (config/strings.conf: archetype names)

Usage (needs git + python3, no other packages):
  python3 tools/build-archetypes.py            # writes ./archetypes.json
Run it again whenever new sets release, then bump the version (see CLAUDE.md) and push.
"""
import glob, json, os, re, shutil, sqlite3, subprocess, sys, tempfile, urllib.request
from datetime import datetime, timezone

STRINGS_URL = "https://raw.githubusercontent.com/ProjectIgnis/Distribution/master/config/strings.conf"
CDB_REPO = "https://github.com/ProjectIgnis/BabelCDB"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "archetypes.json")

def main():
    tmp = tempfile.mkdtemp(prefix="babelcdb_")
    try:
        subprocess.run(["git", "clone", "-q", "--depth", "1", CDB_REPO, tmp], check=True)
        commit = subprocess.run(["git", "-C", tmp, "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
        # Official TCG/OCG cards only: skip Rush Duel, Skill cards, unofficial/custom, Goat-format list
        files = [f for f in sorted(glob.glob(os.path.join(tmp, "*.cdb")))
                 if not re.search(r"rush|skill|unofficial|goat", os.path.basename(f))]
        cards, none = {}, set()
        for f in files:
            con = sqlite3.connect(f)
            for cid, sc in con.execute("select id, setcode from datas"):
                codes = [(sc >> (16 * k)) & 0xFFFF for k in range(4)]
                codes = [c for c in codes if c]
                if codes:
                    cards.setdefault(cid, codes)
                else:
                    none.add(cid)
            con.close()
        none -= set(cards)   # a card is "known, no archetype" only if no file gave it a setcode
        req = urllib.request.Request(STRINGS_URL, headers={"User-Agent": "ygo-tracker-build"})
        text = urllib.request.urlopen(req, timeout=60).read().decode("utf8")
        sets = {}
        for line in text.splitlines():
            if line.startswith("!setname "):
                parts = line.split(" ", 2)
                if len(parts) == 3:
                    sets[int(parts[1], 16)] = parts[2].split("\t")[0].strip()
        used = {c for codes in cards.values() for c in codes}
        # keep names for every code that is used, plus its parent family code (code & 0xfff)
        keep = set(used) | {c & 0xFFF for c in used}
        out = {
            "v": 1,
            "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "source": "ProjectIgnis/BabelCDB@%s + ProjectIgnis/Distribution strings.conf (community game data, not Konami)" % commit,
            "sets": {str(c): sets[c] for c in sorted(keep) if c in sets},
            "cards": {str(cid): codes for cid, codes in sorted(cards.items())},
            # Cards the game database knows that belong to NO archetype. Cards in neither "cards" nor "none"
            # are too new for the database, so the app falls back to YGOPRODeck's archetype tag for those.
            "none": sorted(none),
        }
        with open(OUT, "w", encoding="utf8") as fh:
            json.dump(out, fh, separators=(",", ":"), ensure_ascii=False)
        print("wrote %s: %d archetype cards, %d no-archetype cards, %d archetype names, %.0f KB" % (os.path.normpath(OUT), len(cards), len(none), len(out["sets"]), os.path.getsize(OUT) / 1024))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

if __name__ == "__main__":
    sys.exit(main())
