"""Small synthetic app packages with a WebSocket route, for the app-socket and ``host: true``
tests (tests/test_apps_ws_host.py).

Each package has three HTTP routes (one per ``ctx`` gate style) and one WebSocket echo
route whose loop re-checks the caller with ``ctx.session_live`` before every echo and closes
with 4001 once it answers None. ``mount_sample_ws_apps`` writes the packages to a tmp dir and
mounts them into ``main.app`` the way the loader mounts any app; ``unmount`` removes them.
"""
from __future__ import annotations

import textwrap
from pathlib import Path

import yaml

from app import apps_loader, main

#: id -> (manifest permission, host flag)
APPS = {
    "live-tools": ("use_tools", False),     # Admins hold use_tools, a User does not
    "live-chat": ("use_chat", False),       # every User holds use_chat
    "live-host": ("use_tools", True),       # host: true -> the Owner only
}
SESSION_ENDED = 4001

BACKEND = '''
from fastapi import APIRouter, Depends, Request, WebSocket, WebSocketDisconnect

router = APIRouter()


def build(ctx):
    @router.get("/items")
    def items(request: Request):
        ctx.require_access(request)
        return {"app": ctx.app_id, "items": []}

    @router.post("/act", dependencies=[Depends(ctx.require_operator)])
    def act():
        return {"ok": True}

    @router.get("/plain")
    def plain():
        return {"plain": True}

    @router.websocket("/live")
    async def live(ws: WebSocket):
        await ws.accept()
        who = ws.state.policy.principal
        await ws.send_json({"app": ctx.app_id, "profile_id": who.profile_id})
        try:
            while True:
                text = await ws.receive_text()
                if ctx.session_live(ws) is None:
                    await ws.close(code=4001)
                    return
                await ws.send_text("echo:" + text)
        except WebSocketDisconnect:
            return

    return router
'''


def write_app(root: Path, app_id: str, permission: str, host: bool) -> Path:
    d = root / app_id
    (d / "static").mkdir(parents=True, exist_ok=True)
    manifest = {"id": app_id, "title": app_id.title(), "icon": "chart", "permission": permission}
    if host:
        manifest["host"] = True
        # A value the Owner-only app receives as ctx.env (Settings key tools.<id>.live_host_target).
        manifest["env"] = ["LIVE_HOST_TARGET"]
    (d / "app.yaml").write_text(yaml.safe_dump(manifest, sort_keys=False))
    (d / "backend.py").write_text(textwrap.dedent(BACKEND))
    (d / "static" / "index.html").write_text("<h1>sample</h1>")
    return d


def mount_sample_ws_apps(root: Path) -> dict:
    for app_id, (perm, host) in APPS.items():
        apps_loader.unload(main.app, app_id)
        write_app(root, app_id, perm, host)
    loaded = apps_loader.load_all(main.app, repo_dir=root, hooks=main.APP_HOOKS)
    out = {}
    for app_id in APPS:
        la = apps_loader.get(app_id)
        assert la is not None and la.mounted, [(x.manifest.id, x.error) for x in loaded]
        out[app_id] = la
    main._route_index._cache.clear()
    return out


def unmount() -> None:
    for app_id in APPS:
        apps_loader.unload(main.app, app_id)
    main._route_index._cache.clear()
