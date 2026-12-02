"""Personal terms for the leak guards in the tests, read from the git-ignored
``scripts/scrub-rules.local.txt`` with the parser ``scripts/scrub_check.py`` uses.

The tracked tests keep only generic patterns (e-mail addresses, home paths). A maintainer's
own names live in the local rules file, which is never committed: publishing the list of words
that must never be published is its own small leak. Without that file (CI, a fresh clone) the
personal part of a guard is skipped, and the test says so.
"""
from __future__ import annotations

import importlib.util
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RULES = ROOT / "scripts" / "scrub-rules.local.txt"


def local_patterns() -> list[re.Pattern]:
    """The local rules as compiled patterns (case-insensitive); [] when the file is absent."""
    if not RULES.is_file():
        return []
    spec = importlib.util.spec_from_file_location("_scrub_check_for_tests", ROOT / "scripts" / "scrub_check.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return [rx for rx, _why in mod.load_local_rules(RULES)]


def first_hit(patterns: list[re.Pattern], text: str) -> str | None:
    """The first piece of ``text`` any pattern matches, or None."""
    for rx in patterns:
        m = rx.search(text)
        if m:
            return m.group(0)
    return None
