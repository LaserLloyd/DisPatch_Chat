"""A small synthetic app package for tests that need a real, mounted app with a legacy
prefix, a hidden agent bot and a thread hook (the shape of a personal tracker app).

    from _sample_app import sample_app  (a pytest fixture: import it at the top, with the other imports)

The fixture writes the package to a tmp dir, mounts it into ``main.app`` the way the loader
mounts any app, and unloads it afterwards, so no other test module sees its routes.
"""
from __future__ import annotations

import textwrap

import pytest
import yaml

from app import apps_loader, main

APP_ID = "sample-tracker"
LEGACY = "/api/sample-tracker"
BASE = f"/api/apps/{APP_ID}"

MANIFEST = {
    "id": APP_ID, "title": "Sample Tracker", "icon": "clipboard", "order": 50,
    "permission": "manage_agents",
    "api": {"legacy_prefix": LEGACY},
    "bot": {"id": APP_ID, "name": "Sample Tracker", "agent": "helper", "visible": False},
    "thread_hook": True,
}

BACKEND = '''
from fastapi import APIRouter, Request

router = APIRouter()


def build(ctx):
    @router.get("")
    def items(request: Request):
        ctx.require_access(request)
        return {"items": []}

    @router.get("/months")
    def months(request: Request):
        ctx.require_access(request)
        return {"months": []}

    @router.post("/find")
    def find(request: Request):
        ctx.require_access(request)
        return {"ok": True}

    @router.post("/{item_id}/vote")
    def vote(item_id: str, request: Request):
        ctx.require_access(request)
        return {"item_id": item_id}

    @router.post("/settings")
    def settings(request: Request):
        ctx.require_operator(request)
        return {"ok": True}
    return router
'''


@pytest.fixture
def sample_app(tmp_path_factory):
    root = tmp_path_factory.mktemp("sample-apps")
    d = root / APP_ID
    (d / "static").mkdir(parents=True)
    (d / "app.yaml").write_text(yaml.safe_dump(MANIFEST, sort_keys=False))
    (d / "backend.py").write_text(textwrap.dedent(BACKEND))
    (d / "static" / "index.html").write_text("<h1>sample</h1>")
    (d / "static" / "board.js").write_text("export const x = 1;")
    (d / "static" / "thread.js").write_text("export function mount(){return {unmount(){}}}")
    apps_loader.unload(main.app, APP_ID)
    loaded = apps_loader.load_all(main.app, repo_dir=root, hooks=main.APP_HOOKS)
    la = apps_loader.get(APP_ID)
    assert la is not None and la.mounted, [(x.manifest.id, x.error) for x in loaded]
    yield la
    apps_loader.unload(main.app, APP_ID)
