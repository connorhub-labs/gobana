"""Play the computer (gobana-reports#52): the parts the TypeScript version shares, as the reference its tests check
(ts/packages/core/src/katago.ts, test/katago.test.ts, fixtures/katago.json from ts/tools/make_fixtures.py).

KataGo (https://github.com/lightvector/KataGo, MIT licensed) runs on the device and is spoken to over GTP. The
TypeScript version runs it (computers: a child process; Android: inside the app); this version only keeps the shared
rules: the strengths and the config each one gets, the networks and where the engine program comes from, the usual
handicap points, counting the final position, and reading GTP answers. The Python server itself doesn't offer the
computer player (the page only shows it when the core lists "computer" in its status).
"""
import re

from tygem_ai import Board, parse_vertex

KATAGO_VERSION = "1.18.1"
RELEASES = "https://github.com/connorhub-labs/gobana/releases"

NETWORKS = {
    "main": {"name": "kata1-b10c128-s1141046784-d204142634.txt.gz",
             "url": "https://media.katagotraining.org/uploaded/networks/models/kata1/kata1-b10c128-s1141046784-d204142634.txt.gz",
             "sha256": "3d8a24697ba25fe4da39af4c2b6bd405907b0ad8295322f5a550fa2d8fe4a2f4", "size": 14466254},
    "human": {"name": "b18c384nbt-humanv0.bin.gz",
              "url": "https://media.katagotraining.org/uploaded/networks/models_extra/b18c384nbt-humanv0.bin.gz",
              "sha256": "637746e44f0efe00ad1245a50aa9bbf0716efe364c43965ead97bd6835d84ab5", "size": 99066230},
}

# weakest first: human = KataGo's humanSLProfile (a person of that rank); visits = KataGo's own search
LEVELS = [
    {"id": "20k", "human": "rank_20k", "rank": "20k"},
    {"id": "15k", "human": "rank_15k", "rank": "15k"},
    {"id": "10k", "human": "rank_10k", "rank": "10k"},
    {"id": "5k", "human": "rank_5k", "rank": "5k"},
    {"id": "1d", "human": "rank_1d", "rank": "1d"},
    {"id": "strong", "visits": 16, "rank": ""},
    {"id": "max", "visits": 400, "rank": ""},
]


def level_of(lid):
    return next((lv for lv in LEVELS if lv["id"] == lid), LEVELS[1])


def needs(lid):
    return ["main", "human"] if level_of(lid).get("human") else ["main"]


def engine_target(os, arch):
    if os == "win32" and arch in ("x64", "arm64"):
        return "windows-x64"
    if os == "darwin" and arch in ("arm64", "x64"):
        return "macos-universal"
    if os == "linux" and arch == "x64":
        return "linux-x64"
    if os == "linux" and arch == "arm64":
        return "linux-arm64"
    return None


def program_urls(target, version, base=None):
    """version: Gobana's (the release it comes from); the name carries KataGo's, so a new KataGo is downloaded again."""
    name = f"katago-{KATAGO_VERSION}-{target}.tar.gz"
    bases = [base.rstrip("/")] if base else [f"{RELEASES}/download/v{version}", f"{RELEASES}/latest/download"]
    return {"name": name, "urls": [f"{b}/{name}" for b in bases], "sums": [f"{b}/katago-SHA256SUMS" for b in bases]}


def sum_for(sums, name):
    for line in re.split(r"\r?\n", sums):
        m = re.match(r"^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$", line.strip())
        if m and m.group(2) == name:
            return m.group(1).lower()
    return None


def engine_config(lid, kind, threads):
    lv = level_of(lid)
    try:
        t = int(float(threads))
    except (TypeError, ValueError):
        t = 1
    t = max(1, min(4, t or 1))
    lines = [("logToStderr", "false"), ("logAllGTPCommunication", "false"), ("logSearchInfo", "false"),
             ("logSearchInfoForChosenMove", "false"), ("rules", "japanese"), ("allowResignation", "true"),
             ("ponderingEnabled", "false"), ("lagBuffer", "1.0"), ("searchFactorAfterOnePass", "0.50"),
             ("searchFactorAfterTwoPass", "0.25"), ("nnMutexPoolSizePowerOfTwo", 14)]
    if lv.get("human"):
        lines += [("numSearchThreads", 1), ("maxVisits", 20 if kind == "mobile" else 40), ("nnCacheSizePowerOfTwo", 17),
                  ("resignThreshold", "-0.99"), ("resignConsecTurns", 20), ("resignMinScoreDifference", 40),
                  ("resignMinMovesPerBoardArea", "0.4"), ("humanSLProfile", lv["human"]), ("humanSLChosenMoveProp", "1.0"),
                  ("humanSLChosenMoveIgnorePass", "true"), ("humanSLChosenMovePiklLambda", 100000000),
                  ("chosenMoveTemperatureEarly", "0.85"), ("chosenMoveTemperature", "0.70"),
                  ("chosenMoveTemperatureHalflife", 80), ("chosenMoveTemperatureOnlyBelowProb", "0.01"),
                  ("ignorePreRootHistory", "false")]
    else:
        mx = lv["id"] == "max"
        lines += [("numSearchThreads", t if mx else min(t, 2)), ("maxVisits", 150 if mx and kind == "mobile" else lv.get("visits", 16)),
                  ("nnCacheSizePowerOfTwo", 18), ("resignThreshold", "-0.95"), ("resignConsecTurns", 6)]
        if mx:
            lines.append(("maxTime", 10))
    return "\n".join(f"{k} = {v}" for k, v in lines) + "\n"


def handicap_points(n, h):
    try:
        h = int(h)
    except (TypeError, ValueError):
        h = 0
    if h < 2 or n < 7 or n % 2 == 0:
        return []
    h = min(h, 9 if n >= 9 else 4)
    d = 3 if n >= 13 else 2
    lo, hi, mid = d, n - 1 - d, (n - 1) // 2
    corners = [[lo, hi], [hi, lo], [lo, lo], [hi, hi]]
    sides = [[lo, mid], [hi, mid], [mid, lo], [mid, hi]]
    out = corners[:min(h, 4)]
    if h in (5, 7, 9):
        out += sides[:h - 5] + [[mid, mid]]
    elif h >= 6:
        out += sides[:h - 4]
    return [list(p) for p in out]


def count_board(board, dead, komi, rules, handicap):
    if rules != "chinese":
        s = board.score(dead, komi)
        return {k: s[k] for k in ("black", "white", "black_terr", "white_terr", "black_pris", "white_pris")}
    t = Board(board.n)
    t.b = [row[:] for row in board.b]
    for x, y in dead:
        if t.b[y][x]:
            t.b[y][x] = 0
    s = t.score([], 0)
    bs = sum(row.count(1) for row in t.b)
    ws = sum(row.count(2) for row in t.b)
    hc = handicap if handicap > 1 else 0
    return {"black": bs + s["black_terr"], "white": ws + s["white_terr"] + komi + hc,
            "black_terr": s["black_terr"], "white_terr": s["white_terr"], "black_stones": bs, "white_stones": ws}


def gtp_answer(lines):
    text = "\n".join(lines).strip()
    if text.startswith("?"):
        raise ValueError(re.sub(r"^\?\d*\s*", "", text) or "error")
    return re.sub(r"^=\d*\s?", "", text)


def parse_vertices(text, n):
    out = []
    for v in re.split(r"\s+", text):
        if not v:
            continue
        try:
            p = parse_vertex(v, n)
        except (ValueError, IndexError):
            continue
        if p and 0 <= p[0] < n and 0 <= p[1] < n:
            out.append(list(p))
    return out
