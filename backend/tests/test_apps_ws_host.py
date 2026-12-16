"""App WebSocket routes (G1) and the ``host: true`` manifest key (G2).

G1: an app router may declare WebSocket routes. The loader's gates run on the handshake: an
``Origin`` equal to the ``Host`` is required, the caller comes from the session cookie only
(never the machine API key, and a request carrying the key header is refused even with a
cookie), and every refusal closes the handshake with 1008 BEFORE it is accepted.
``ctx.session_live`` lets a long-lived socket end when its session does.

G2: an app whose manifest says ``host: true`` is the Owner's alone: no machine-key access on
any route, every other profile refused at the shell gate and the loader gate, its tile and
its live frames shown to nobody else.

Run: cd backend && uv run pytest -q tests/test_apps_ws_host.py
"""
from __future__ import annotations

import pytest
from _sample_ws_app import SESSION_ENDED, mount_sample_ws_apps, unmount
from fastapi.routing import APIRoute, APIWebSocketRoute
from starlette.websockets import WebSocketDisconnect

from app import accounts, apps_loader, auth, main, policy, route_policy

TOKEN = "apps-ws-host-machine-token-0123456789"   # scrub-ok: throwaway test fixture
ORIGIN = "http://testserver"
PW = "sample-pass-42"                                # scrub-ok: throwaway test fixture
UPIN = "4821"                                       # scrub-ok: throwaway test fixture
LIVE = "/api/apps/{}/live"


@pytest.fixture
def house(world, tmp_path):
    from types import SimpleNamespace

    from agents_world import sibling
    owner = world.create_owner(world.client())
    world.person(owner, "Ann", "admin", password=PW)
    world.person(owner, "Uma", "user", pin=UPIN)
    ids = {p.name: p.id for p in accounts.list_profiles()}

    def signed_in(name, addr, **cred):
        c = sibling(world, owner, addr)
        r = world.login(c, profile_id=ids[name], **cred)
        assert r.status_code == 200, r.text
        return c

    ann = signed_in("Ann", ("203.0.113.71", 50071), password=PW)
    uma = signed_in("Uma", ("203.0.113.72", 50072), pin=UPIN)
    cfg = auth.load()
    cfg.api_token = TOKEN
    cfg.machine_scopes = None                 # every scope, machine:apps included
    cfg.machine_loopback_trust = False
    auth._write(cfg)
    auth._bust_cache()
    apps = mount_sample_ws_apps(tmp_path / "sample-apps")
    yield SimpleNamespace(world=world, owner=owner, ann=ann, uma=uma, ids=ids, apps=apps)
    unmount()


def _machine(world, addr=None, *, bearer=False):
    c = world.client(addr or world.LOOPBACK, origin=False)
    c.headers.update({"Authorization": f"Bearer {TOKEN}"} if bearer else {"X-API-Key": TOKEN})
    return c


def _loopback_trust(on: bool):
    cfg = auth.load()
    cfg.machine_loopback_trust = on
    auth._write(cfg)
    auth._bust_cache()


def _accepted(client, app_id, **kw):
    """Open the app's socket; it must be accepted and greet."""
    ws = client.websocket_connect(LIVE.format(app_id), **kw)
    sock = ws.__enter__()
    hello = sock.receive_json()
    assert hello["app"] == app_id
    return ws, sock, hello


def _refused_before_accept(client, app_id, **kw):
    """The handshake must be closed with 1008 and never accepted: entering the connection
    raises (an accepted socket would enter and only fail on a later receive)."""
    entered = False
    with pytest.raises(WebSocketDisconnect) as e:
        with client.websocket_connect(LIVE.format(app_id), **kw):
            entered = True
    assert not entered, "the socket was accepted before it was refused"
    assert e.value.code == 1008
    assert not e.value.reason               # nothing but the close code leaks
    return e.value


# --------------------------------------------------------------------------- #
# G1: positive
# --------------------------------------------------------------------------- #

def test_owner_socket_echoes_with_a_matching_origin(house):
    ws, sock, hello = _accepted(house.owner, "live-tools")
    try:
        sock.send_text("hi")
        assert sock.receive_text() == "echo:hi"
    finally:
        ws.__exit__(None, None, None)


def test_a_non_owner_profile_with_the_permission_gets_the_socket(house):
    ws, sock, hello = _accepted(house.ann, "live-tools")
    try:
        assert hello["profile_id"] == house.ids["Ann"]
        sock.send_text("x")
        assert sock.receive_text() == "echo:x"
    finally:
        ws.__exit__(None, None, None)
    ws, sock, hello = _accepted(house.uma, "live-chat")
    ws.__exit__(None, None, None)


def test_session_live_turns_false_after_sign_out_and_the_loop_closes(house):
    ws, sock, _ = _accepted(house.ann, "live-tools")
    try:
        sock.send_text("one")
        assert sock.receive_text() == "echo:one"
        assert house.ann.post("/api/auth/lock").status_code == 200       # sign this device out
        sock.send_text("two")
        with pytest.raises(WebSocketDisconnect) as e:
            sock.receive_text()
        assert e.value.code == SESSION_ENDED
    finally:
        ws.__exit__(None, None, None)


def test_session_live_turns_false_when_the_session_is_revoked(house):
    ws, sock, _ = _accepted(house.uma, "live-chat")
    try:
        auth.revoke_profile(house.ids["Uma"])
        sock.send_text("x")
        with pytest.raises(WebSocketDisconnect) as e:
            sock.receive_text()
        assert e.value.code == SESSION_ENDED
    finally:
        ws.__exit__(None, None, None)


def test_session_live_turns_false_when_the_app_is_switched_off(house):
    from app import config, tools
    ws, sock, _ = _accepted(house.owner, "live-tools")
    try:
        (config.DATA_DIR / "tools.yaml").write_text(
            "tools:\n  - {id: live-tools, kind: app, enabled: false}\n")
        tools._reset_state()
        sock.send_text("x")
        with pytest.raises(WebSocketDisconnect) as e:
            sock.receive_text()
        assert e.value.code == SESSION_ENDED
    finally:
        ws.__exit__(None, None, None)
        (config.DATA_DIR / "tools.yaml").unlink(missing_ok=True)
        tools._reset_state()


# --------------------------------------------------------------------------- #
# G1: negative (each refusal is a 1008 close before accept)
# --------------------------------------------------------------------------- #

def test_ws_no_cookie_is_refused(house):
    stranger = house.world.client(("203.0.113.80", 50080))
    _refused_before_accept(stranger, "live-chat")


def test_ws_never_lands_on_the_lock_target_default_profile(house):
    """Cookie only: an unsigned device that HTTP treats as the default profile (which holds
    the app's permission) still gets no socket."""
    house.world.person(house.owner, "Shared", "user")
    cfg = auth.load()
    cfg.lock_target = "default_profile"
    cfg.default_profile = next(p.id for p in accounts.list_profiles() if p.name == "Shared")
    auth._write(cfg)
    auth._bust_cache()
    stranger = house.world.client(("203.0.113.81", 50081))
    assert stranger.get("/api/apps/live-chat/items").status_code == 200     # HTTP: the default profile
    _refused_before_accept(stranger, "live-chat")


@pytest.mark.parametrize("bearer", [False, True])
@pytest.mark.parametrize("trust", [False, True])
def test_ws_machine_api_key_only_is_refused(house, bearer, trust):
    _loopback_trust(trust)
    m = _machine(house.world, bearer=bearer)
    _refused_before_accept(m, "live-tools", headers={"origin": ORIGIN})
    _refused_before_accept(m, "live-tools")


@pytest.mark.parametrize("header", [{"X-API-Key": TOKEN}, {"Authorization": f"Bearer {TOKEN}"},
                                    {"X-API-Key": "wrong"}])
def test_ws_machine_api_key_plus_a_valid_cookie_is_refused(house, header):
    _refused_before_accept(house.owner, "live-tools", headers=header)
    # control: the same cookie without the header is accepted
    ws, _, _ = _accepted(house.owner, "live-tools")
    ws.__exit__(None, None, None)


@pytest.mark.parametrize("origin", ["http://evil.example", "null", "http://testserver:9999",
                                    "https://evil.example"])
def test_ws_wrong_origin_is_refused(house, origin):
    _refused_before_accept(house.owner, "live-tools", headers={"origin": origin})


def test_ws_missing_origin_is_refused(house):
    house.owner.headers.pop("Origin", None)
    try:
        _refused_before_accept(house.owner, "live-tools")
    finally:
        house.owner.headers.update({"Origin": ORIGIN})


def test_ws_profile_without_the_app_permission_is_refused(house):
    _refused_before_accept(house.uma, "live-tools")          # a User lacks use_tools


def test_ws_disabled_app_is_refused(house):
    from app import config, tools
    (config.DATA_DIR / "tools.yaml").write_text(
        "tools:\n  - {id: live-tools, kind: app, enabled: false}\n")
    tools._reset_state()
    try:
        _refused_before_accept(house.owner, "live-tools")
    finally:
        (config.DATA_DIR / "tools.yaml").unlink(missing_ok=True)
        tools._reset_state()


def test_ws_held_session_is_refused(house):
    assert house.ann.post("/api/auth/lock").status_code == 200
    _refused_before_accept(house.ann, "live-tools")


# --------------------------------------------------------------------------- #
# G1: the route table
# --------------------------------------------------------------------------- #

def _undeclared_ws():
    from test_route_table import _undeclared_ws_routes
    return _undeclared_ws_routes()


def test_a_gated_app_ws_route_counts_as_declared(house):
    ws_routes = [r for r in house.apps["live-tools"].routes if isinstance(r, APIWebSocketRoute)]
    assert ws_routes and all(route_policy.ws_route_requirement(r) is not None for r in ws_routes)
    assert _undeclared_ws() == []


def test_an_app_ws_route_without_the_loader_gates_fails_the_route_table(house):
    async def rogue(ws):                                     # pragma: no cover - never called
        await ws.close()

    # 1. mounted under an app's prefix by other means than the loader
    main.app.add_api_websocket_route("/api/apps/live-tools/rogue", rogue)
    try:
        assert "/api/apps/live-tools/rogue" in _undeclared_ws()
    finally:
        main.app.router.routes[:] = [r for r in main.app.router.routes
                                     if getattr(r, "path", "") != "/api/apps/live-tools/rogue"]
    # 2. owned by a mounted app but with its gates stripped
    la = house.apps["live-tools"]
    bare = APIWebSocketRoute("/api/apps/live-tools/bare", rogue)
    la.routes.append(bare)
    main.app.router.routes.append(bare)
    try:
        assert "/api/apps/live-tools/bare" in _undeclared_ws()
    finally:
        la.routes.remove(bare)
        main.app.router.routes.remove(bare)
    assert _undeclared_ws() == []


# --------------------------------------------------------------------------- #
# G2: host: true
# --------------------------------------------------------------------------- #

def test_manifest_host_defaults_false_and_must_be_a_bool(tmp_path):
    d = tmp_path / "x"
    d.mkdir()
    assert apps_loader.parse_manifest({"id": "x"}, d, "repo").host is False
    assert apps_loader.parse_manifest({"id": "x", "host": True}, d, "repo").host is True
    for bad in ("yes", 1, None, "true"):
        with pytest.raises(apps_loader.ManifestError) as e:
            apps_loader.parse_manifest({"id": "x", "host": bad}, d, "repo")
        assert e.value.field == "host"


def test_host_app_requirement_has_no_machine_surface(house):
    for path in ("/api/apps/live-host/items", "/api/apps/live-host/live", "/apps/live-host/"):
        req = apps_loader.requirement_for("GET", path)
        assert req.host is True and req.machine == (), path
    assert apps_loader.requirement_for("GET", "/api/apps/live-tools/items").machine  # unchanged


def test_host_app_owner_gets_http_static_and_socket(house):
    assert house.owner.get("/api/apps/live-host/items").status_code == 200
    assert house.owner.post("/api/apps/live-host/act").json() == {"ok": True}
    assert house.owner.get("/api/apps/live-host/plain").status_code == 200
    assert house.owner.get("/apps/live-host/").status_code == 200
    ws, sock, _ = _accepted(house.owner, "live-host")
    try:
        sock.send_text("o")
        assert sock.receive_text() == "echo:o"
    finally:
        ws.__exit__(None, None, None)


@pytest.mark.parametrize("who", ["ann", "uma"])
def test_host_app_refuses_a_non_owner_profile_over_http(house, who):
    c = getattr(house, who)
    for method, path in (("GET", "/api/apps/live-host/items"), ("POST", "/api/apps/live-host/act"),
                         ("GET", "/api/apps/live-host/plain"), ("GET", "/apps/live-host/"),
                         ("GET", "/api/apps/live-host/nope")):
        r = c.request(method, path)
        assert r.status_code == 403, (who, path, r.status_code, r.text)


@pytest.mark.parametrize("who", ["ann", "uma"])
def test_host_app_refuses_a_non_owner_profile_over_ws(house, who):
    _refused_before_accept(getattr(house, who), "live-host")


def test_host_app_loader_gate_refuses_a_second_admin_even_without_the_shell_gate(house):
    """Layer 2 alone: the loader's gate and ctx.require_* refuse a second Admin on a host app
    (as if the shell's middleware had not run)."""
    from types import SimpleNamespace
    ann = policy.profile_principal(accounts.get_profile(house.ids["Ann"]))
    conn = SimpleNamespace(scope={"type": "http"},
                           url=SimpleNamespace(path="/api/apps/live-host/items"),
                           state=SimpleNamespace(policy=policy.Policy(ann), machine=False))
    gate = apps_loader._gate_for("live-host")
    for check in (gate, apps_loader.require_access, apps_loader.require_operator):
        with pytest.raises(apps_loader.AppForbidden):
            check(conn)
    machine = SimpleNamespace(scope={"type": "http"},
                              url=SimpleNamespace(path="/api/apps/live-host/items"),
                              state=SimpleNamespace(policy=policy.Policy(
                                  policy.machine_principal("api_token")), machine=True))
    for check in (gate, apps_loader.require_access):
        with pytest.raises(apps_loader.AppForbidden):
            check(machine)


@pytest.mark.parametrize("bearer", [False, True])
@pytest.mark.parametrize("trust", [False, True])
@pytest.mark.parametrize("browserish", [False, True])
def test_machine_key_is_refused_on_every_http_route_of_a_host_app(house, bearer, trust, browserish):
    _loopback_trust(trust)
    m = _machine(house.world, bearer=bearer)
    if browserish:
        m.headers.update({"Sec-Fetch-Site": "same-origin", "Origin": ORIGIN})
    # control: the key is valid, and holds machine:apps, on an ordinary app
    assert m.get("/api/apps/live-tools/items").status_code == 200 or browserish
    routes = [(meth, r.path) for r in house.apps["live-host"].routes if isinstance(r, APIRoute)
              for meth in sorted(r.methods - {"HEAD", "OPTIONS"})]
    assert routes
    for meth, path in [*routes, ("GET", "/apps/live-host/"), ("GET", "/apps/live-host/index.html")]:
        r = m.request(meth, path)
        assert r.status_code in (401, 403), (meth, path, r.status_code, r.text)
        assert "items" not in r.text and "<h1>" not in r.text, (meth, path)


def test_host_app_is_listed_only_to_the_owner(house, monkeypatch):
    def ids(c, path="/api/tools"):
        return {t["id"] for t in c.get(path).json()["tools"]}
    assert "live-host" in ids(house.owner)
    assert "live-tools" in ids(house.ann)
    assert "live-host" not in ids(house.ann)
    assert "live-host" not in ids(house.uma)
    assert "live-host" in ids(house.owner, "/api/plugins")
    assert "live-host" not in ids(house.ann, "/api/plugins")
    # the manifests list reads the app folders; here the sample apps are the installed ones
    monkeypatch.setattr(apps_loader, "discover", lambda *a, **k: [la.manifest for la in apps_loader.loaded()])

    def manifest_ids(c):
        return {r["manifest"]["id"] for r in c.get("/api/plugins/manifests").json()["manifests"]}
    assert "live-host" in manifest_ids(house.owner)
    assert "live-tools" in manifest_ids(house.ann)
    assert "live-host" not in manifest_ids(house.ann)
    m = _machine(house.world)
    r = m.get("/api/tools")
    if r.status_code == 200:
        assert "live-host" not in {t["id"] for t in r.json()["tools"]}
    else:
        assert r.status_code in (401, 403)
    assert house.ann.get("/api/tools/live-host/status").status_code == 403
    assert house.owner.get("/api/tools/live-host/status").status_code == 200


def test_a_second_admin_cannot_switch_a_host_app(house):
    r = house.ann.put("/api/tools", json={"tools": [{"id": "live-host", "kind": "app", "enabled": False}]})
    assert r.status_code == 403 and r.json()["error"]["code"] == "host_owner_only"
    # a save that leaves the host app out keeps its row as stored
    r = house.ann.put("/api/tools", json={"tools": []})
    assert r.status_code == 200
    assert "live-host" not in {t["id"] for t in r.json()["tools"]}
    assert apps_loader.enabled("live-host")


def test_a_second_admin_cannot_set_a_host_apps_env_values(house):
    """What a host app receives as ``ctx.env`` (a command, an address, a path) is the Owner's
    alone, like the app itself: a second Admin with manage_settings may not set or reset it."""
    from app import tool_manifests
    tool_manifests.app_env(house.apps["live-host"].manifest)        # registers tools.live-host.*
    key = "tools.live-host.live_host_target"
    for body in ({"set": {key: "/usr/bin/true"}}, {"reset": [key]}):
        r = house.ann.patch("/api/settings", json=body)
        assert r.status_code == 403 and r.json()["error"]["code"] == "host_owner_only", r.text
    r = house.owner.patch("/api/settings", json={"set": {key: "/usr/bin/true"}})
    assert r.status_code == 200, r.text


def test_host_app_frames_reach_only_the_owner(house):
    frame = {"type": "app:live-host:update", "n": 1}
    owner = policy.profile_principal(accounts.get_protected_admin())
    ann = policy.profile_principal(accounts.get_profile(house.ids["Ann"]))
    assert main.scope_frame_for_principal(frame, owner) == frame
    assert main.scope_frame_for_principal(frame, ann) is None
    assert main.scope_frame_for_principal(frame, policy.machine_principal("api_token")) is None
    plain = {"type": "app:live-tools:update"}
    assert main.scope_frame_for_principal(plain, ann) == plain       # unchanged for other apps


CRED_HEADERS = [{"X-API-Key": TOKEN}, {"Authorization": f"Bearer {TOKEN}"}]


@pytest.mark.parametrize("header", CRED_HEADERS, ids=["x-api-key", "bearer"])
def test_host_app_refuses_owner_cookie_plus_machine_credential_on_every_surface(house, header):
    """A machine credential header beside a valid Owner cookie: the static page, every API
    route and the socket of a host app all refuse; without the header the Owner gets in."""
    surfaces = [("GET", "/apps/live-host/"), ("GET", "/apps/live-host/index.html")]
    surfaces += [(meth, r.path) for r in house.apps["live-host"].routes if isinstance(r, APIRoute)
                 for meth in sorted(r.methods - {"HEAD", "OPTIONS"})]
    assert len(surfaces) >= 5
    for meth, path in surfaces:
        r = house.owner.request(meth, path, headers=header)
        assert r.status_code == 403, (meth, path, r.status_code)
        assert "<h1>" not in r.text and "items" not in r.text, (meth, path)
        assert house.owner.request(meth, path).status_code == 200, (meth, path)   # control
    _refused_before_accept(house.owner, "live-host", headers=header)


@pytest.mark.parametrize("header", CRED_HEADERS, ids=["x-api-key", "bearer"])
def test_ordinary_app_with_owner_cookie_plus_credential_header_is_unchanged(house, header):
    """Non-host apps keep the shell's rule: a valid cookie wins over a key header (HTTP)."""
    assert house.owner.get("/api/apps/live-tools/items", headers=header).status_code == 200
    assert house.owner.post("/api/apps/live-tools/act", headers=header).status_code == 200
    assert house.owner.get("/apps/live-tools/", headers=header).status_code == 200
