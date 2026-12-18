#!/usr/bin/env python3
"""stamp_versions.py — the ONE cache-bust knob for the static TCC (TD-118 / TD-103).

WHY: shared scripts (shared/fl-*.js) + the shell scripts (app.js / agents.js) are included by the
shell (index.html) AND by every LIVE drill-in tile (layers/*/artifact/index.html), each with its
own `?v=` query. Those `?v=` values DRIFTED (e.g. tiles loaded fl-api.js?v=20260626e while the shell
loaded ?v=20260630a) — so a drill-in tile could run a STALE fl-api against a fresh shell, silently
corrupting behavior and, during a bug-bash, corrupting the signal.

sw.js does NOT precache the shared scripts and matches its cache by full URL *including* the query,
so the `?v=` is the real HTTP-cache buster for them; the SW CACHE_NAME busts the precached shell +
tile HTML. This script sets BOTH to a single VERSION so the whole app busts in lockstep.

USAGE
    python scripts/stamp_versions.py <VERSION>        # stamp everything to <VERSION>
    python scripts/stamp_versions.py --check <VERSION> # report drift; exit 1 if any include != VERSION
    python scripts/stamp_versions.py --check           # report the set of versions in use (no target)
    python scripts/stamp_versions.py --check --strict  # CI gate (W1-08): exit 1 unless ONE version is
                                                       # used by every include AND by sw.js CACHE_NAME
    (any form also takes --root DIR, to point at another checkout; the tests use it)

`--check` with no target only REPORTS (exit 0 even on drift), which is why CI uses --strict: it needs
no version typed in, and fails on more than one version, on an include with no ?v= at all, on a
CACHE_NAME that names a different version than the includes, and on finding nothing to check.

Run it whenever ANY shared/shell script changes, then commit. Keeps every includer + sw.js aligned.
Exit: 0 ok · 1 drift found (--check) · 2 usage error.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Versioned includes we stamp: any shared/*.js plus the two shell scripts. (fl-tile-settings.js and
# fl-scope-select.js currently ship with NO ?v= — stamping brings them under the one knob too.)
_INCLUDE_RE = re.compile(
    r'(?P<pre>src=")(?P<path>[^"]*?)(?P<name>shared/[\w-]+\.js|app\.js|agents\.js)(?P<ver>\?v=[\w.\-]+)?(?P<post>")'
)
# W5-INT (W5-12 follow-up): a drill-in page's OWN script that already carries a ?v= token, in the same folder as
# the page (`./people.js?v=` on the Employees page, `roadmap.js?v=` on Learn). Only an include that already has a
# token is stamped: a bare page-own script (navigator.js) stays bare, and the shared/shell includes above keep
# their own pattern. Read only in layers/*/artifact/*.html and account/index.html (W6-INT review RX-5: the Account
# page's own account.js and account-data.js move with the one stamp instead of being bumped by hand).
_LOCAL_RE = re.compile(
    r'(?P<pre>src=")(?P<path>(?:\./)?)(?P<name>(?!(?:app|agents)\.js")[\w-]+\.js)(?P<ver>\?v=[\w.\-]+)(?P<post>")'
)
_CACHE_RE = re.compile(r"(const CACHE_NAME = ')[^']*(';)")
_VERSION_RE = re.compile(r"^[\w.\-]+$")


def _includers() -> list[Path]:
    # account/index.html (W3-11) loads ../shared/fl-auth.js; its own account.js?v= and account-data.js?v= are
    # page-own scripts, stamped through _LOCAL_RE (see _has_local_includes).
    files = [ROOT / "index.html", ROOT / "onboarding" / "index.html", ROOT / "account" / "index.html"]
    # every drill-in page, not only index.html: W5-12's layers/rent-roll/artifact/import.html loads shared scripts too
    files += sorted(ROOT.glob("layers/*/artifact/*.html"))
    return [f for f in files if f.exists()]


def _is_layer_page(f: Path) -> bool:
    try:
        parts = f.relative_to(ROOT).parts
    except ValueError:
        return False
    return len(parts) == 4 and parts[0] == "layers" and parts[2] == "artifact"


def _has_local_includes(f: Path) -> bool:
    """Pages whose own same-folder ?v= scripts are stamped: every drill-in page, and the Account page."""
    return _is_layer_page(f) or f.resolve() == (ROOT / "account" / "index.html").resolve()


def _local_name(f: Path, name: str) -> str:
    """The key a page-own script is reported under: its path from the root, e.g. layers/employees/artifact/people.js."""
    return "/".join(f.parent.relative_to(ROOT).parts + (name,))


def _versions_in_use() -> dict[str, set[str]]:
    """Map each versioned include name -> the set of ?v= values seen across all includers."""
    seen: dict[str, set[str]] = {}
    for f in _includers():
        txt = f.read_text(encoding="utf-8")
        for m in _INCLUDE_RE.finditer(txt):
            ver = (m.group("ver") or "").replace("?v=", "") or "(none)"
            seen.setdefault(m.group("name"), set()).add(ver)
        if _has_local_includes(f):
            for m in _LOCAL_RE.finditer(txt):
                seen.setdefault(_local_name(f, m.group("name")), set()).add(m.group("ver").replace("?v=", ""))
    return seen


def stamp(version: str) -> int:
    changed = 0
    for f in _includers():
        txt = f.read_text(encoding="utf-8")
        new = _INCLUDE_RE.sub(
            lambda m: f'{m.group("pre")}{m.group("path")}{m.group("name")}?v={version}{m.group("post")}',
            txt,
        )
        if _has_local_includes(f):
            new = _LOCAL_RE.sub(
                lambda m: f'{m.group("pre")}{m.group("path")}{m.group("name")}?v={version}{m.group("post")}',
                new,
            )
        if new != txt:
            f.write_text(new, encoding="utf-8", newline="")
            changed += 1
    sw = ROOT / "sw.js"
    swtxt = sw.read_text(encoding="utf-8")
    swnew = _CACHE_RE.sub(rf"\1tcc-tilehome-live-{version}\2", swtxt)
    if swnew != swtxt:
        sw.write_text(swnew, encoding="utf-8", newline="")
    print(f"stamped {changed} includer(s) + sw.js CACHE_NAME -> version {version}")
    return 0


def check(target: str | None) -> int:
    seen = _versions_in_use()
    drift = False
    for name in sorted(seen):
        vers = sorted(seen[name])
        flag = ""
        if len(vers) > 1:
            flag, drift = "  <-- DRIFT (multiple versions)", True
        elif target and vers != [target]:
            flag, drift = f"  <-- != target {target}", True
        print(f"  {name:32s} {', '.join(vers)}{flag}")
    if target and not drift:
        print(f"OK — every versioned include is at {target}")
    return 1 if (drift and target is not None) else 0


def _cache_version() -> str | None:
    """The version sw.js CACHE_NAME carries (`tcc-tilehome-live-<VERSION>`), or None."""
    sw = ROOT / "sw.js"
    if not sw.exists():
        return None
    m = re.search(r"const CACHE_NAME = 'tcc-tilehome-live-([\w.\-]+)';", sw.read_text(encoding="utf-8"))
    return m.group(1) if m else None


def strict_check() -> int:
    """W1-08 CI gate: ONE version everywhere, and sw.js CACHE_NAME names that same version."""
    seen = _versions_in_use()
    problems: list[str] = []
    if not _includers() or not seen:
        problems.append("found no versioned includes at all — the scan is broken, not the tree clean")
    every = sorted(set().union(*seen.values())) if seen else []
    for name in sorted(seen):
        if "(none)" in seen[name]:
            problems.append(f"{name} is included with no ?v= somewhere")
    versions = [v for v in every if v != "(none)"]
    if len(versions) > 1:
        for name in sorted(seen):
            print(f"  {name:32s} {', '.join(sorted(seen[name]))}")
        problems.append(f"{len(versions)} versions in use: {', '.join(versions)}")
    cache = _cache_version()
    if cache is None:
        problems.append("sw.js CACHE_NAME is missing or not in the tcc-tilehome-live-<VERSION> form")
    elif len(versions) == 1 and cache != versions[0]:
        problems.append(f"sw.js CACHE_NAME is at {cache} but every include is at {versions[0]}")
    if problems:
        for p in problems:
            print(f"DRIFT: {p}")
        print("Fix: python scripts/stamp_versions.py <VERSION>  (stamps every include and sw.js together)")
        return 1
    print(f"OK — one version everywhere: {versions[0]} ({len(seen)} includes + sw.js CACHE_NAME)")
    return 0


def main() -> int:
    global ROOT
    args = sys.argv[1:]
    if "--root" in args:
        i = args.index("--root")
        if i + 1 >= len(args):
            print("usage: --root DIR", file=sys.stderr)
            return 2
        ROOT = Path(args[i + 1]).resolve()
        del args[i:i + 2]
    if args and args[0] == "--check":
        rest = args[1:]
        if "--strict" in rest:
            rest.remove("--strict")
            if rest:
                print("usage: stamp_versions.py --check --strict  (takes no VERSION)", file=sys.stderr)
                return 2
            return strict_check()
        return check(rest[0] if rest else None)
    if len(args) != 1 or not _VERSION_RE.match(args[0]):
        print("usage: stamp_versions.py <VERSION>  |  --check [VERSION]", file=sys.stderr)
        return 2
    return stamp(args[0])


if __name__ == "__main__":
    sys.exit(main())
