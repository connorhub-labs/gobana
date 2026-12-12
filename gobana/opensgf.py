"""Opening a .sgf file with Gobana on a computer (gobana-reports#36): `gobana open <file>` keeps the file once in
~/.gobana/open under a random id and opens the app window at /#open-sgf=<id>; the page fetches it (POST
/api/open-sgf, same origin only) into Study's review, which deletes it. TypeScript: ts/packages/desktop/src/opensgf.ts."""
import json
import os
import pathlib
import re
import secrets
import time

MAX_SGF = 2_000_000
_ID = re.compile(r"^[0-9a-f]{24}$")


def stash_sgf(home, file):
    """Keep this file for the page; returns its id. Raises ValueError if it isn't a game record or is too big."""
    p = pathlib.Path(file)
    if p.stat().st_size > MAX_SGF:
        raise ValueError("that file is too big for a game record")
    text = p.read_text(encoding="utf-8", errors="replace")
    if not re.search(r"\(\s*;", text):
        raise ValueError("that isn't an SGF game record")
    d = pathlib.Path(home) / "open"
    d.mkdir(parents=True, exist_ok=True)
    for f in d.iterdir():                       # (ones never fetched, after a day: gone)
        try:
            if time.time() - f.stat().st_mtime > 86400:
                f.unlink()
        except OSError:
            pass
    oid = secrets.token_hex(12)
    out = d / (oid + ".json")
    out.write_text(json.dumps({"name": p.name, "text": text}), encoding="utf-8")
    try:
        os.chmod(out, 0o600)
    except OSError:
        pass
    return oid


def take_sgf(home, oid):
    """The file kept under this id, once ({name, text}); None if there's none."""
    if not isinstance(oid, str) or not _ID.match(oid):
        return None
    p = pathlib.Path(home) / "open" / (oid + ".json")
    try:
        v = json.loads(p.read_text(encoding="utf-8"))
        p.unlink()
    except (OSError, ValueError):
        return None
    if not isinstance(v, dict) or not isinstance(v.get("text"), str):
        return None
    return {"name": str(v.get("name") or "game.sgf"), "text": v["text"]}
