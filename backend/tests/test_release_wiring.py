"""Release wiring: what a deploy carries, and what the app survives without.

2.1.0 review, finding C1: the deploy allowlist globbed backend/app/*.py
non-recursively, so a new subpackage would not have been deployed — and
main.py imported it at module load, which would have taken the whole app
down. These tests pin that every runtime file is on the allowlist. (Since
2.2.0 voice is a separate add-on; tests/test_no_voice_install.py proves the
app without it.)
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def _allow():
    spec = importlib.util.spec_from_file_location(
        "sync_from_live", REPO / "scripts" / "sync_from_live.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.ALLOW


def _covered(rel: str, allow) -> bool:
    p = Path(rel)
    for _src, dst, pattern in allow:
        try:
            sub = p.relative_to(dst)
        except ValueError:
            continue
        if sub.match(pattern) and (len(sub.parts) == 1 or "/" in pattern):
            return True
    return False


def test_every_backend_module_is_on_the_allowlist():
    allow = _allow()
    app_dir = REPO / "backend" / "app"
    missing = [f.relative_to(REPO).as_posix() for f in app_dir.rglob("*.py")
               if "__pycache__" not in f.parts
               and not _covered(f.relative_to(REPO).as_posix(), allow)]
    assert not missing, f"runtime modules a deploy would not carry: {missing}"


def test_voice_rows_left_the_allowlist_with_voice():
    """2.2.0: voice chat is the DisPatch Voice add-on. Its 2.1 files must not be
    on the allowlist — a 2.1 ghost tree left in an install (SPEC §11 step 6b)
    would otherwise sync straight back into the repo — while the shell's new
    extension modules travel like every other js/ module."""
    allow = _allow()
    for rel in ("frontend/static/drive.js", "frontend/static/voice-worklet.js",
                "frontend/static/voice.css", "backend/app/voice/routes.py"):
        assert not _covered(rel, allow), rel
    for name in ("extensions.js", "ext-sdk.js", "voice-absent.js"):
        assert (REPO / "frontend" / "static" / "js" / name).is_file(), name
        assert _covered(f"frontend/static/js/{name}", allow), name
    assert _covered("backend/app/extensions.py", allow)


def test_release_notes_cover_drive_mode():
    """M8: the 2.1.0 notes name what shipped then, including the optional voice stack."""
    changelog = (REPO / "CHANGELOG.md").read_text(encoding="utf-8")
    section = changelog.split("## [2.1.0]", 1)[1].split("\n## [", 1)[0]
    for needle in ("Drive mode", "/ws/voice", "/api/voices", "--group voice",
                   "GPL-3.0", "DISPATCH_VOICE", "docs/voice-drive-mode.md"):
        assert needle in section, needle


def test_release_notes_cover_the_voice_split():
    """2.2.0: the notes and the README say where voice went and how to get it
    back, and keep the operator-facing traps (the empty group, the unit flags)."""
    changelog = (REPO / "CHANGELOG.md").read_text(encoding="utf-8")
    section = changelog.split("## [2.2.0]", 1)[1].split("\n## [", 1)[0]
    for needle in ("DisPatch Voice", "docs/extensions.md", "/api/extensions", "/ext/",
                   "DISPATCH_EXTENSIONS", "--group voice", "--offline", "--ws-max-size 262144",
                   "Voice chat", "dormant"):
        assert needle in section, needle
    readme = (REPO / "docs" / "whats-new.md").read_text(encoding="utf-8")
    whats_new = readme.split("## What's new in 2.2", 1)[1].split("\n## ", 1)[0]
    assert "DisPatch Voice" in whats_new and "docs/extensions.md" in whats_new
    assert "Drive mode" not in whats_new


def test_every_runtime_data_file_is_on_the_allowlist():
    """2.3.6: app/personas.py reads app/personas/*.md at runtime (like the
    first-run guide). A preset the deploy did not carry would simply vanish
    from the Bots tab, so every such file is pinned here."""
    allow = _allow()
    app_dir = REPO / "backend" / "app"
    files = [*app_dir.glob("personas/*.md"), *app_dir.glob("guide/*.md"),
             *app_dir.glob("default_avatars/*.png"),
             *app_dir.glob("starter_packs/*.yaml"),           # 3.0: the starter packs
             *app_dir.glob("starter_packs/pictures/*.png"),    # 4.3: their shipped pictures
             *app_dir.glob("*.yaml")]          # 2.3.7: catalog.yaml
    assert any(f.parent.name == "pictures" for f in files)
    assert any(f.parent.name == "personas" for f in files)
    missing = [f.relative_to(REPO).as_posix() for f in files
               if not _covered(f.relative_to(REPO).as_posix(), allow)]
    assert not missing, f"runtime data a deploy would not carry: {missing}"


def test_the_profiles_stylesheet_and_the_ai_build_templates_ride_the_allowlist():
    """4.0 (Fable amendment 19): frontend/static/profiles.css and backend/app/bot_templates/*.md
    are runtime files no glob covered (CSS and templates are not *.py / js/*.js)."""
    allow = _allow()
    assert (REPO / "frontend" / "static" / "profiles.css").is_file()
    assert _covered("frontend/static/profiles.css", allow)
    assert _covered("backend/app/bot_templates/character.md", allow)
    missing = [f.relative_to(REPO).as_posix()
               for f in (REPO / "backend" / "app").glob("bot_templates/*.md")
               if not _covered(f.relative_to(REPO).as_posix(), allow)]
    assert not missing, missing


def test_the_deploy_tool_carries_the_same_new_rows():
    """An operator's deploy tool (outside this repo) mirrors ALLOW in its APP_PATHS. Point
    ``DISPATCH_DEPLOY_TOOL`` at it (a path or a command on PATH) to check it; skipped
    otherwise (CI)."""
    import ast
    import os
    import shutil

    import pytest

    name = os.environ.get("DISPATCH_DEPLOY_TOOL", "").strip()
    tool = (name if os.path.isfile(name) else shutil.which(name)) if name else None
    if not tool:
        pytest.skip("DISPATCH_DEPLOY_TOOL is not set")
    tree = ast.parse(Path(tool).read_text(encoding="utf-8"))
    rows = None
    for node in tree.body:
        target = node.target if isinstance(node, ast.AnnAssign) else (
            node.targets[0] if isinstance(node, ast.Assign) and node.targets else None)
        if isinstance(target, ast.Name) and target.id == "APP_PATHS" and node.value is not None:
            rows = set(ast.literal_eval(node.value))
    assert rows is not None, "APP_PATHS not found in the deploy tool"
    assert ("frontend/static", "profiles.css") in rows
    assert ("backend/app/bot_templates", "*.md") in rows
    assert ("backend/tests/scale", "*.py") in rows
    assert ("backend/app/starter_packs/pictures", "*.png") in rows


def test_the_scale_benchmark_rides_the_allowlist():
    """4.0 (INT-3a): the opt-in benchmark lives in backend/tests/scale/, a directory the
    non-recursive backend/tests row does not reach."""
    allow = _allow()
    files = sorted((REPO / "backend" / "tests" / "scale").glob("*.py"))
    assert files
    missing = [f.relative_to(REPO).as_posix() for f in files
               if not _covered(f.relative_to(REPO).as_posix(), allow)]
    assert not missing, missing


def test_sync_never_pulls_an_app_the_repo_does_not_ship(tmp_path):
    """An install may hold app packages installed into it separately (private or
    third-party); the live-to-repo sync must not stage them into the public tree."""
    spec = importlib.util.spec_from_file_location(
        "sync_from_live_stage", REPO / "scripts" / "sync_from_live.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    live = tmp_path / "live"
    for app_id in ("imagestudio", "private-extra"):
        d = live / "apps" / app_id
        (d / "static").mkdir(parents=True)
        (d / "app.yaml").write_text(f"id: {app_id}\n")
        (d / "backend.py").write_text("x = 1\n")
        (d / "static" / "index.html").write_text("<p>x</p>")
    staged = mod.stage(live, tmp_path / "staging")
    assert "apps/imagestudio/app.yaml" in staged
    assert not [p for p in staged if p.startswith("apps/private-extra/")]
    assert not (tmp_path / "staging" / "apps" / "private-extra").exists()
