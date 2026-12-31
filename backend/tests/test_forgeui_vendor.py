"""The copy of ThemeForge (frontend/static/ui-theme/) is whole, unedited and what forgeui.json asks for.

ThemeForge's refresh command writes the copy, ``forgeui.lock.json`` and ``scripts/themeforge/check.py``
(docs/UI.md). The check needs only this repository, so it runs here as it does in CI. The other
tests are about DisPatch's side: its overlay, its themes, and the picker settings in ``index.html``.
"""

from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "forgeui.json"


def _manifest() -> dict:
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def _dest() -> Path:
    return ROOT / _manifest()["dest"]


def test_the_copy_is_whole_and_unedited() -> None:
    spec = importlib.util.spec_from_file_location("themeforge_check", ROOT / "scripts/themeforge/check.py")
    assert spec and spec.loader
    check = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(check)
    assert check.problems(ROOT) == []


def test_vendored_copy_is_the_version_the_manifest_accepts() -> None:
    stamp = (_dest() / "VERSION").read_text(encoding="utf-8").split()
    assert stamp[0] in {"CoreForge", "ThemeForge"}, stamp
    want = _manifest()["version"]
    assert stamp[1] == want or stamp[1].startswith(want + "."), (stamp, want)
    assert re.fullmatch(r"\d+\.\d+\.\d+", stamp[1]), stamp


def test_overlays_are_app_owned_files_not_appended_into_the_bundle() -> None:
    listed = json.loads((_dest() / "files.json").read_text(encoding="utf-8"))["files"]
    extra = _manifest()["extra_files"]
    assert extra, "DisPatch keeps its legacy token aliases in an overlay"
    assert not set(extra) & set(listed), "an overlay needs its own name"


def test_settings_name_themes_the_bundle_has() -> None:
    settings = _manifest()["settings"]
    registry = json.loads((_dest() / "themes.json").read_text(encoding="utf-8"))["themes"]
    known = {t["slug"] for t in registry}
    assert set(settings["themes"]) <= known
    assert settings["default"] == "auto" or settings["default"] in settings["themes"]
    # The accessibility themes (ForgeUI 1.2 onward) are offered.
    assert {"slate", "high-contrast", "high-contrast-light"} <= set(settings["themes"])


def test_index_html_picker_settings_come_from_the_manifest() -> None:
    """index.html's ui-theme.js data-* attributes are the runtime copy of settings."""
    html = (ROOT / "frontend" / "static" / "index.html").read_text(encoding="utf-8")
    html = re.sub(r"<!--.*?-->", "", html, flags=re.S)
    tag = re.search(r'<script\b[^>]*\bsrc="/static/ui-theme/ui-theme\.js"[^>]*>', html)
    assert tag, "index.html has no <script src=/static/ui-theme/ui-theme.js>"

    def attr(name: str) -> str:
        m = re.search(rf'\b{name}="([^"]*)"', tag.group(0))
        assert m, f"ui-theme.js tag lacks {name}"
        return m.group(1)

    settings = _manifest()["settings"]
    assert attr("data-themes").split(",") == settings["themes"]
    assert attr("data-default") == settings["default"]
    assert attr("data-storage-key") == settings["storage_key"]
