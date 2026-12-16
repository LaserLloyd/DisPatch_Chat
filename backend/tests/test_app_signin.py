"""Sign-in on an app's own address (the portal) and launch tickets (the handoff).

The session cookie is host-only and SameSite=Strict, so a browser signed in under one
address has no session under another. ``app_signin`` gives a refused page navigation a
sign-in page on the same origin that remembers the page, and lets a signed-in tab hand its
profile to another address of the same install with a single-use ticket.

What must hold (each is a way this could turn into a hole):

* the return target is a path under an app or tool prefix on this origin, nothing else;
* a ticket is 256 random bits, kept hashed, spent on first presentation, dead after 60 s,
  and good only for the profile, the page and the exact origin it was minted for;
* only a live, unlocked session that could open the page gets one, and only towards an
  origin that is EXACTLY this install (no look-alike name, no other port, no downgrade to
  plain http);
* a ticket never turns a browser that is someone else's into the ticket's profile, and a
  browser nobody vouched for is asked first ("Continue as <name>?");
* redeeming goes through the credential throttle and mints a session the way every
  sign-in does.

Run: cd backend && uv run pytest -q tests/test_app_signin.py
"""
from __future__ import annotations

import textwrap
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
import yaml

from app import accounts, app_signin, apps_loader, auth, auth_attempts, policy, route_policy, tools

HTML = {"Accept": "text/html,application/xhtml+xml", "Sec-Fetch-Dest": "document"}
HERE = "http://testserver"
#: Another address of the same install: an exact "Other addresses for DisPatch" entry.
OTHER_HOST = "chatbox.example.ts.net"
OTHER = f"https://{OTHER_HOST}"
EVIL = "https://evil.example"

BACKEND = '''
from fastapi import APIRouter

router = APIRouter()


def build(ctx):
    @router.get("/ping")
    def ping():
        return {"pong": True}
    return router
'''


def _write_app(root: Path, app_id: str, manifest: dict | None = None) -> None:
    d = root / app_id
    (d / "static").mkdir(parents=True, exist_ok=True)
    m = {"id": app_id, "title": app_id.title(), "icon": "chart"}
    m.update(manifest or {})
    (d / "app.yaml").write_text(yaml.safe_dump(m, sort_keys=False))
    (d / "backend.py").write_text(textwrap.dedent(BACKEND))
    (d / "static" / "index.html").write_text("<h1>app index</h1>")
    (d / "static" / "app.js").write_text("export const x = 1;")


@pytest.fixture(scope="module")
def _two_apps(tmp_path_factory):
    """``board`` and ``ops``, mounted once for this module. (Every ``include_router`` nests
    the application's lifespan one level deeper and nothing un-nests it, so mounting two
    apps per test, over a hundred tests, pushed later start-ups in the same session past the
    recursion limit.)"""
    from app import main
    repo = tmp_path_factory.mktemp("signin-apps")
    _write_app(repo, "board", {"permission": "use_chat"})
    _write_app(repo, "ops")
    loaded = [la.manifest.id for la in apps_loader.load_all(main.app, repo_dir=repo, hooks=main.APP_HOOKS)]
    assert set(loaded) >= {"board", "ops"}
    yield
    for app_id in loaded:
        apps_loader.unload(main.app, app_id)


@pytest.fixture
def site(world, _two_apps, monkeypatch):
    """An install with an Owner, a User with a PIN, and two apps: ``board`` (every profile
    that may chat) and ``ops`` (use_tools: Admins only). This machine also answers to OTHER_HOST."""
    monkeypatch.setattr(policy, "_hostnames", lambda: {"chatbox"})
    monkeypatch.setattr(policy, "_interface_addresses", lambda: {"203.0.113.44", "127.0.0.1", "::1"})
    for name in ("DISPATCH_HOST_CHECK", "DISPATCH_PUBLIC_URL", "DISPATCH_CALLBACK_BASE",
                 "DISPATCH_TRUSTED_PROXIES", "LOCAL_CHAT_PUBLIC_URL", "LOCAL_CHAT_CALLBACK_BASE",
                 "LOCAL_CHAT_HOST_CHECK", "LOCAL_CHAT_ALLOWED_HOSTS"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("DISPATCH_ALLOWED_HOSTS", OTHER_HOST)
    # The machine facts are cached across tests: re-read them as this fixture defines them.
    policy.reset_host_check_state()
    policy.refresh_host_facts()
    app_signin.reset_for_tests()
    auth_attempts.reset_for_tests()
    tools._reset_state()
    owner = world.create_owner()
    user = world.person(owner, "Robin", "user", pin="4321")
    world.owner, world.user = owner, user
    yield world
    tools._reset_state()
    app_signin.reset_for_tests()
    policy.reset_host_check_state()


def _at(origin: str) -> dict:
    """Headers of a browser talking to ``origin`` (its Host, and the Origin its own page sends)."""
    return {"Host": urlsplit(origin).netloc, "Origin": origin, "Sec-Fetch-Site": "same-origin"}


def _fresh(world, addr=("203.0.113.9", 51000)):
    """A browser with no cookies at all (a private window)."""
    return world.client(addr, origin=False)


def _mint(client, url: str, **kw):
    return client.post("/api/auth/handoff", json={"url": url}, **kw)


def _redeem(client, ticket: str, nxt: str, origin: str = OTHER, *, confirmed: bool = True):
    """Present a ticket on ``origin``. ``confirmed`` = the person pressed "Continue as ..."
    (what a browser nobody vouched for must do; see the confirm tests)."""
    body = {"ticket": ticket, "next": nxt, **({"confirmed": True} if confirmed else {})}
    return client.post("/api/auth/handoff/redeem", json=body, headers=_at(origin))


# --------------------------------------------------------------------------- #
# The return target
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("raw, want", [
    ("/apps/board/", "/apps/board/"),
    ("/apps/board/index.html", "/apps/board/index.html"),
    ("/apps/board/?view=2&x=a%20b", "/apps/board/?view=2&x=a+b"),
    ("/tools/report/", "/tools/report/"),
    ("/tools/report/sub/page.html", "/tools/report/sub/page.html"),
    ("/apps/board/?dp_profile=abc&view=2", "/apps/board/?view=2"),      # the hint is not part of it
    ("/apps/board/#frag", "/apps/board/"),
])
def test_safe_next_keeps_an_app_or_tool_page(raw, want):
    assert app_signin.safe_next(raw) == want


@pytest.mark.parametrize("raw", [
    "", None, 7, "/", "/settings", "/api/auth/me", "/apps", "/apps/", "/apps/board", "/static/js/main.js",
    "//evil.example/apps/board/", "/\\evil.example/apps/board/", "\\\\evil.example/apps/board/",
    "https://evil.example/apps/board/", "http:/apps/board/", "javascript:alert(1)//apps/board/",
    "/apps/board/../../api/auth/me", "/apps/board/..", "/apps/../apps/board/", "/apps/board//x",
    "/apps/BOARD/", "/apps/bo ard/", "/apps/board/\r\nSet-Cookie: x=1", "/apps/board/\x00",
    "/%2Fevil.example/apps/board/", "/%5Cevil.example/apps/board/", "%2F%2Fevil.example/apps/board/",
    "/apps/board/%2E%2E/%2E%2E/api/auth/me", "/apps/board/%252E%252E/x", "/apps/board/%5C%5Cevil",
    "/apps/board/%0d%0aSet-Cookie:x", "/apps%2Fboard/", " /apps/board/", "/apps/board/" + "a" * 2000,
    "evil.example/apps/board/", "/apps/board/?x=\\evil", "/tools/",
])
def test_safe_next_refuses_everything_else(raw):
    assert app_signin.safe_next(raw) is None


def test_norm_origin_is_one_spelling_and_refuses_non_origins():
    n = app_signin.norm_origin
    assert n("HTTPS://Chatbox.Example.:443") == "https://chatbox.example"
    assert n("http://127.0.0.1:8765/") == "http://127.0.0.1:8765"
    assert n("http://[::1]:80") == "http://[::1]"
    for bad in ("", None, "chatbox", "ftp://chatbox", "https://u:p@chatbox", "https://chatbox/path",
                "https://chatbox?x=1", "https://", "null", "https://chatbox:notaport"):
        assert n(bad) is None, bad


# --------------------------------------------------------------------------- #
# The portal: a refused page navigation
# --------------------------------------------------------------------------- #


def test_a_refused_page_navigation_goes_to_the_portal_with_the_page_as_return_target(site):
    c = _fresh(site)
    r = c.get("/apps/ops/?view=2", headers=HTML, follow_redirects=False)
    assert r.status_code == 303 and r.headers["cache-control"] == "no-store"
    loc = urlsplit(r.headers["location"])
    q = parse_qs(loc.query)
    assert loc.path == "/auth/portal" and not loc.netloc and not loc.scheme      # same origin, always
    assert q["next"] == ["/apps/ops/?view=2"] and q["code"][0] in ("signin_required", "permission_denied")

    page = c.get(r.headers["location"], headers=HTML)
    assert page.status_code == 200 and page.headers["content-type"].startswith("text/html")
    assert 'data-next="/apps/ops/?view=2"' in page.text and 'id="portal-tiles"' in page.text
    assert "/static/js/portal-page.js" in page.text and "<script>" not in page.text
    csp = page.headers["content-security-policy"]
    # Framable only by this origin (inside DisPatch's pane the script shows a note, no sign-in).
    assert "script-src 'self'" in csp and "frame-ancestors 'self'" in csp and "unsafe-inline" not in csp
    landing = c.get("/auth/handoff?next=/apps/ops/", headers=HTML)
    assert "frame-ancestors 'none'" in landing.headers["content-security-policy"]
    assert page.headers["cache-control"] == "no-store" and page.headers["referrer-policy"] == "no-referrer"


def test_the_profile_hint_preselects_and_is_never_part_of_the_return_target(site):
    c = _fresh(site)
    r = c.get(f"/apps/board/?dp_profile={site.user['id']}", headers=HTML, follow_redirects=False)
    q = parse_qs(urlsplit(r.headers["location"]).query)
    assert q["next"] == ["/apps/board/"] and q["profile"] == [site.user["id"]]
    page = c.get(r.headers["location"], headers=HTML)
    assert f'data-profile="{site.user["id"]}"' in page.text
    # A hint is text for a tile picker, printed escaped; markup in it is dropped whole.
    bad = c.get('/auth/portal?next=/apps/board/&profile="><script>alert(1)</script>', headers=HTML)
    assert bad.status_code == 200 and "alert(1)" not in bad.text and 'data-profile=""' in bad.text


def test_a_script_an_asset_and_a_framed_page_keep_their_old_answers(site):
    c = _fresh(site)
    j = c.get("/apps/ops/", headers={"Accept": "application/json"}, follow_redirects=False)
    assert j.status_code in (401, 403) and j.json()["error"]["code"]
    a = c.get("/apps/ops/app.js", headers=HTML, follow_redirects=False)
    assert a.status_code in (401, 403) and a.headers["content-type"].startswith("application/json")
    framed = c.get("/apps/ops/", headers={**HTML, "Sec-Fetch-Dest": "iframe"}, follow_redirects=False)
    assert framed.status_code in (401, 403) and "Open DisPatch" in framed.text   # the note, not a sign-in
    api = c.get("/api/apps/ops/ping", headers=HTML, follow_redirects=False)
    assert api.status_code in (401, 403) and api.headers["content-type"].startswith("application/json")


def test_a_host_only_refusal_reaches_the_portal_as_a_profile_question():
    from starlette.requests import Request
    req = Request({"type": "http", "method": "GET", "path": "/apps/board/", "query_string": b"",
                   "headers": [(b"accept", b"text/html")], "server": ("testserver", 80), "scheme": "http"})
    r = app_signin.portal_redirect(req, "host_owner_only")
    assert r is not None and "code=permission_denied" in r.headers["location"]
    post = Request({"type": "http", "method": "POST", "path": "/apps/board/", "query_string": b"",
                    "headers": [(b"accept", b"text/html")]})
    assert app_signin.portal_redirect(post, "permission_denied") is None      # never for a non-GET


def test_a_signed_in_profile_that_may_not_open_the_page_gets_the_portal_too(site):
    """The route's own refusal (the manifest permission), not only the gate's."""
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    ok = c.get("/apps/board/", headers=HTML, follow_redirects=False)
    assert ok.status_code == 200 and "app index" in ok.text
    r = c.get("/apps/ops/", headers=HTML, follow_redirects=False)
    assert r.status_code == 303
    q = parse_qs(urlsplit(r.headers["location"]).query)
    assert q["next"] == ["/apps/ops/"] and q["code"] == ["permission_denied"]


@pytest.mark.parametrize("attack", [
    "//evil.example/", "/\\evil.example/", "https://evil.example/apps/board/", "/%2F%2Fevil.example/",
    "/apps/board/../../", "/apps/board/%2e%2e/%2e%2e/", "javascript:alert(1)", "/settings",
    "/apps/board/%0d%0aLocation:%20https://evil.example",
])
def test_the_portal_never_prints_an_open_redirect_as_its_return_target(site, attack):
    c = _fresh(site)
    for path in ("/auth/portal", "/auth/handoff"):
        r = c.get(path, params={"next": attack}, headers=HTML)
        assert r.status_code == 200
        assert "evil.example" not in r.text and "javascript:" not in r.text
        want = 'data-next="/"' if path == "/auth/portal" else 'data-next=""'
        assert want in r.text, r.text[:300]


def test_signing_in_on_the_portal_is_the_existing_sign_in_and_reaches_the_page(site):
    """The portal has no credential route of its own: it posts to /api/auth/login, and the
    session that sets is what opens the page."""
    c = _fresh(site)
    assert c.get("/apps/board/", headers=HTML, follow_redirects=False).status_code == 303
    wrong = c.post("/api/auth/login", json={"profile_id": site.user["id"], "pin": "0000"}, headers=_at(HERE))
    assert wrong.status_code == 401
    assert c.get("/apps/board/", headers=HTML, follow_redirects=False).status_code == 303
    good = c.post("/api/auth/login", json={"profile_id": site.user["id"], "pin": "4321"}, headers=_at(HERE))
    assert good.status_code == 200
    cookie = good.headers["set-cookie"].lower()
    assert "samesite=strict" in cookie and "httponly" in cookie and "domain=" not in cookie
    page = c.get("/apps/board/", headers=HTML, follow_redirects=False)
    assert page.status_code == 200 and "app index" in page.text


# --------------------------------------------------------------------------- #
# Launch tickets: minting
# --------------------------------------------------------------------------- #


def test_a_live_session_gets_a_ticket_for_a_page_at_another_address_of_this_install(site):
    r = _mint(site.owner, f"{OTHER}/apps/ops/?view=2")
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["next"] == "/apps/ops/?view=2" and b["origin"] == OTHER and b["expires_in"] == 60
    assert len(b["ticket"]) >= 43                                # 32 random bytes, url-safe
    land = urlsplit(b["handoff_url"])
    assert f"{land.scheme}://{land.netloc}" == OTHER and land.path == "/auth/handoff"
    assert parse_qs(land.query)["next"] == ["/apps/ops/?view=2"]
    assert b["ticket"] not in b["handoff_url"]                   # the ticket goes in the fragment, client side
    # Kept hashed: the ticket itself is nowhere in the store.
    assert b["ticket"] not in app_signin._tickets and app_signin._hash(b["ticket"]) in app_signin._tickets
    assert r.headers["cache-control"] == "no-store"


def test_no_ticket_without_a_live_profile_session(site):
    nobody = _fresh(site)
    r = nobody.post("/api/auth/handoff", json={"url": f"{OTHER}/apps/board/"}, headers=_at(HERE))
    assert r.status_code in (401, 403) and "ticket" not in r.json()


def test_a_locked_session_gets_no_ticket(site):
    """Locked, held and idle-locked are one state to the gate: the session is nobody."""
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    assert _mint(c, f"{OTHER}/apps/board/", headers=_at(HERE)).status_code == 200
    assert c.post("/api/auth/lock", headers=_at(HERE)).status_code == 200
    r = _mint(c, f"{OTHER}/apps/board/", headers=_at(HERE))
    assert r.status_code in (401, 403) and "ticket" not in r.json()


def test_an_idle_locked_session_gets_no_ticket(site, monkeypatch):
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    tok = c.cookies.get(policy.SESSION_COOKIE)
    sess = auth.get_session(tok)
    sess.last_seen -= auth.idle_timeout_seconds(sess) + 5           # idle past its window
    r = _mint(c, f"{OTHER}/apps/board/", headers=_at(HERE))
    assert r.status_code in (401, 403) and "ticket" not in r.json()
    assert auth.get_held(tok) is not None                            # held, as the gate holds it


def test_no_ticket_for_a_page_the_session_may_not_open(site):
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    r = _mint(c, f"{OTHER}/apps/ops/", headers=_at(HERE))
    assert r.status_code == 403 and r.json()["error"]["code"] == "permission_denied"
    assert r.json()["profile_id"] == site.user["id"]                 # the launcher's hint for the portal
    assert _mint(c, f"{OTHER}/apps/nosuchapp/", headers=_at(HERE)).status_code == 403


@pytest.mark.parametrize("url, reason", [
    (f"{EVIL}/apps/board/", "origin_unknown"),                       # not an address of this install
    (f"{OTHER}/settings", "not_a_page"),
    (f"{OTHER}/", "not_a_page"),
    (f"{OTHER}/apps/board/../../api/auth/me", "not_a_page"),
    (f"{OTHER}//evil.example/apps/board/", "not_a_page"),
    ("/apps/board/", "not_a_page"),                                   # no origin at all
    ("javascript:alert(1)", "not_a_page"),
    (f"{HERE}/apps/board/", "same_origin"),                           # the cookie already goes there
])
def test_no_ticket_for_another_site_a_non_page_or_this_same_origin(site, url, reason):
    r = _mint(site.owner, url)
    assert r.status_code in (400, 403), r.text
    assert r.json()["error"]["code"] == "handoff_refused" and r.json()["reason"] == reason
    assert "ticket" not in r.json() and not app_signin._tickets
    assert "profile_id" not in r.json()            # an address that is not ours is never told who is here


@pytest.mark.parametrize("url", [
    "https://chatbox.other.example.ts.net/apps/board/",     # our hostname in SOMEBODY ELSE'S tailnet
    f"{OTHER}:8443/apps/board/",                             # our name, another port: another program
    "http://localhost:1/apps/board/", "http://127.0.0.1:9999/apps/board/",
    "https://localhost/apps/board/",                         # loopback is plain http on our own port
    "https://203.0.113.45/apps/board/",                      # not an address of this machine
    "https://sub.fam.example/apps/board/",                   # under a *.suffix entry: a pattern vouches for nothing
    "https://chatbox.local.evil.example/apps/board/",
])
def test_no_ticket_for_a_look_alike_of_this_install(site, monkeypatch, url):
    """The Host allow-list judges an INCOMING name loosely on purpose; where a ticket may be
    SENT is exact. Each of these passes ``policy.host_allowed`` or resembles a name that does."""
    monkeypatch.setenv("DISPATCH_ALLOWED_HOSTS", f"{OTHER_HOST},*.fam.example")
    policy._rules_cache.update(key=None, rules=None)
    r = _mint(site.owner, url)
    assert r.status_code == 403 and r.json()["reason"] == "origin_unknown", (url, r.text)
    assert "ticket" not in r.json() and "profile_id" not in r.json() and not app_signin._tickets


def test_this_machines_exact_names_get_tickets(site):
    # Loopback and our own names over plain http, on the port this server listens on
    # (the test server's is 80), asked for by a session that is itself on plain http.
    for url in ("http://localhost/apps/board/", "http://127.0.0.1/apps/board/",
                "http://chatbox/apps/board/", "http://203.0.113.44/apps/board/",
                "https://chatbox/apps/board/", f"{OTHER}/apps/board/"):
        assert _mint(site.owner, url).status_code == 200, url


def test_a_ticket_never_moves_a_session_from_tls_to_a_plain_http_name(site):
    """Signed in over https (through the proxy), a plain-http LAN name is not a place to
    send a credential: whoever answers to that name on the LAN would read it."""
    # (through the proxy, from a browser on the DisPatch computer itself)
    tls = {"Host": OTHER_HOST, "Origin": OTHER, "Sec-Fetch-Site": "same-origin",
           "X-Forwarded-Proto": "https", "X-Forwarded-For": "203.0.113.44"}
    r = site.owner.post("/api/auth/handoff", json={"url": "http://chatbox/apps/board/"}, headers=tls)
    assert r.status_code == 403 and r.json()["reason"] == "origin_unknown", r.text
    # The browser's own word is enough: a proxy that does not say X-Forwarded-Proto changes nothing.
    bare = {"Host": OTHER_HOST, "Origin": OTHER, "Sec-Fetch-Site": "same-origin"}
    r = site.owner.post("/api/auth/handoff", json={"url": "http://203.0.113.44/apps/board/"}, headers=bare)
    assert r.status_code == 403 and r.json()["reason"] == "origin_unknown", r.text
    # ...while loopback (this machine itself) and an https name stay fine.
    assert site.owner.post("/api/auth/handoff", json={"url": "http://localhost/apps/board/"},
                           headers=tls).status_code == 200
    assert site.owner.post("/api/auth/handoff", json={"url": "https://chatbox/apps/board/"},
                           headers=tls).status_code == 200


def test_localhost_is_this_install_only_for_a_browser_on_this_computer(site):
    """On a phone, ``localhost`` is the phone: a ticket sent there would be read by whatever
    listens on the phone, and could then be presented to us under the name localhost."""
    phone = _fresh(site, ("203.0.113.60", 51030))
    assert site.login(phone, profile_id=site.user["id"], pin="4321").status_code == 200
    for url in ("http://localhost/apps/board/", "http://127.0.0.1/apps/board/"):
        r = _mint(phone, url, headers=_at(HERE))
        assert r.status_code == 403 and r.json()["reason"] == "origin_unknown", url
    # The same through our proxy (loopback peer, the phone's address forwarded).
    via_proxy = site.client(origin=False)                      # a loopback peer
    assert site.login(via_proxy, profile_id=site.user["id"], pin="4321").status_code == 200
    fwd = {**_at(HERE), "X-Forwarded-For": "203.0.113.60"}
    assert _mint(via_proxy, "http://localhost/apps/board/", headers=fwd).json()["reason"] == "origin_unknown"
    # A browser on this computer: directly, or through the proxy from one of our own addresses.
    assert _mint(via_proxy, "http://localhost/apps/board/", headers=_at(HERE)).status_code == 200
    own = {**_at(HERE), "X-Forwarded-For": "203.0.113.44"}
    assert _mint(via_proxy, "http://localhost/apps/board/", headers=own).status_code == 200


def test_a_localhost_ticket_is_not_redeemable_from_another_device(site):
    t = _mint(site.owner, "http://localhost/apps/board/").json()["ticket"]
    remote = _fresh(site, ("203.0.113.61", 51031))
    r = remote.post("/api/auth/handoff/redeem", json={"ticket": t, "next": "/apps/board/", "confirmed": True},
                    headers={"Host": "localhost", "Origin": "http://localhost", "Sec-Fetch-Site": "same-origin"})
    assert r.status_code == 401 and "set-cookie" not in r.headers
    t = _mint(site.owner, "http://localhost/apps/board/").json()["ticket"]
    local = site.client(origin=False)                          # the DisPatch computer's own browser
    r = local.post("/api/auth/handoff/redeem", json={"ticket": t, "next": "/apps/board/", "confirmed": True},
                   headers={"Host": "localhost", "Origin": "http://localhost", "Sec-Fetch-Site": "same-origin"})
    assert r.status_code == 200 and "lc_session=" in r.headers["set-cookie"]


def test_an_address_where_the_same_profile_is_signed_in_is_known_to_that_profile_only(site):
    """A session cookie is host-only: one seen at an address proves somebody signed in
    THERE, to THIS install. That vouches for the address, for that profile."""
    named = "http://dispatch.other-name.example"
    url = f"{named}/apps/board/"
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200   # on testserver
    assert _mint(c, url, headers=_at(HERE)).json()["reason"] == "origin_unknown"
    there = _fresh(site, ("203.0.113.30", 51010))
    r = there.post("/api/auth/login", json={"profile_id": site.user["id"], "pin": "4321"}, headers=_at(named))
    assert r.status_code == 200
    assert there.get("/api/auth/me", headers={"Host": "dispatch.other-name.example"}).json()["signed_in"]
    assert _mint(c, url, headers=_at(HERE)).status_code == 200            # the same profile: known now
    assert _mint(site.owner, url).json()["reason"] == "origin_unknown"    # the Owner never signed in there


def test_a_url_tool_an_admin_pointed_at_a_dispatch_page_makes_its_origin_known(site, monkeypatch):
    """The tool's configured url / remote_url is the other way an origin is known: one of
    this machine's own names on another port (DisPatch behind a second Serve port)."""
    from app import config
    second_port = f"{OTHER}:8443"
    assert _mint(site.owner, f"{second_port}/apps/board/").json()["reason"] == "origin_unknown"
    (config.DATA_DIR / "tools.yaml").write_text(yaml.safe_dump({"tools": [
        {"id": "board-tab", "title": "Board", "kind": "url", "open": "window",
         "url": "http://127.0.0.1:8765/apps/board/", "remote_url": f"{second_port}/apps/board/"},
        {"id": "elsewhere", "title": "Elsewhere", "kind": "url", "url": "https://panel.elsewhere.example/status/"},
    ]}))
    tools._reset_state()
    r = _mint(site.owner, f"{second_port}/apps/board/")
    assert r.status_code == 200, r.json()
    # A URL tool that is NOT a DisPatch page vouches for nothing: that server is someone else's.
    r = _mint(site.owner, "https://panel.elsewhere.example/apps/board/")
    assert r.status_code == 403 and r.json()["reason"] == "origin_unknown"


def test_a_url_tool_pointed_at_another_server_never_receives_a_ticket(site):
    """A URL tool is an Admin's to write; the names this install answers to are the Owner's.
    A tool whose address LOOKS like a DisPatch page on a host that is not one of this
    machine's names (a second Admin's own server, or another DisPatch) must not make that
    host a place the Owner's ticket goes: whoever serves it reads the ticket from the URL
    fragment and redeems it for an Owner session with forged Host and Origin headers."""
    from app import config
    for foreign in ("https://dispatch.other-name.example", EVIL, "https://evil.example:8443"):
        (config.DATA_DIR / "tools.yaml").write_text(yaml.safe_dump({"tools": [
            {"id": "board-tab", "title": "Board", "kind": "url", "open": "window",
             "url": f"{foreign}/apps/board/", "remote_url": f"{foreign}/tools/board-tab/"},
        ]}))
        tools._reset_state()
        r = _mint(site.owner, f"{foreign}/apps/board/")
        assert r.status_code == 403 and r.json()["reason"] == "origin_unknown", foreign


def test_a_url_tool_on_our_name_over_plain_http_is_no_downgrade_from_tls(site):
    """The URL-tool origin keeps the no-downgrade rule: a tab on https never sends its ticket
    to a plain-http address, even one of our own names on a port an Admin wrote down."""
    from app import config
    plain = f"http://{OTHER_HOST}:8080"
    (config.DATA_DIR / "tools.yaml").write_text(yaml.safe_dump({"tools": [
        {"id": "board-tab", "title": "Board", "kind": "url", "open": "window",
         "url": f"{plain}/apps/board/"},
    ]}))
    tools._reset_state()
    bare = {"Host": OTHER_HOST, "Origin": OTHER, "Sec-Fetch-Site": "same-origin"}   # a tab on https
    r = site.owner.post("/api/auth/handoff", json={"url": f"{plain}/apps/board/"}, headers=bare)
    assert r.status_code == 403 and r.json()["reason"] == "origin_unknown", r.text
    # ...while a tab on plain http may go there: no downgrade is involved.
    assert _mint(site.owner, f"{plain}/apps/board/").status_code == 200


def test_one_profile_can_only_push_out_its_own_tickets(site):
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    mine = _mint(site.owner, f"{OTHER}/apps/board/").json()["ticket"]
    theirs = [_mint(c, f"{OTHER}/apps/board/", headers=_at(HERE)).json()["ticket"] for _ in range(12)]
    held = [t for t in theirs if app_signin._hash(t) in app_signin._tickets]
    assert len(held) == app_signin._MAX_PER_PROFILE and held == theirs[-len(held):]   # its own oldest went
    assert app_signin._hash(mine) in app_signin._tickets                               # the Owner's did not


def test_minting_is_rate_limited_per_session(site, monkeypatch):
    monkeypatch.setattr(app_signin, "MINT_LIMIT", 3)
    for _ in range(3):
        assert _mint(site.owner, f"{OTHER}/apps/board/").status_code == 200
    r = _mint(site.owner, f"{OTHER}/apps/board/")
    assert r.status_code == 429 and r.headers.get("retry-after")


def test_the_mint_route_refuses_another_origins_page(site):
    """CSRF: the cookie is ambient authority, so the gate's Origin check covers the mint."""
    r = site.owner.post("/api/auth/handoff", json={"url": f"{OTHER}/apps/board/"},
                        headers={"Origin": EVIL, "Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "csrf_origin"


# --------------------------------------------------------------------------- #
# Launch tickets: redeeming
# --------------------------------------------------------------------------- #


def _ticket(site, client=None, page="/apps/board/", origin=OTHER):
    r = _mint(client or site.owner, f"{origin}{page}")
    assert r.status_code == 200, r.text
    return r.json()["ticket"]


def test_redeeming_signs_this_browser_in_on_that_origin_as_the_minting_profile(site):
    t = _ticket(site, page="/apps/ops/")
    tab = _fresh(site)
    assert tab.get("/apps/ops/", headers={**HTML, "Host": OTHER_HOST}, follow_redirects=False).status_code == 303
    r = _redeem(tab, t, "/apps/ops/")
    assert r.status_code == 200, r.text
    assert r.json()["next"] == "/apps/ops/" and r.json()["profile"]["id"]
    cookie = r.headers["set-cookie"].lower()
    assert "lc_session=" in cookie and "samesite=strict" in cookie and "httponly" in cookie
    assert "domain=" not in cookie and "max-age" not in cookie        # host-only; not a remembered session
    page = tab.get("/apps/ops/", headers={**HTML, "Host": OTHER_HOST}, follow_redirects=False)
    assert page.status_code == 200 and "app index" in page.text
    me = tab.get("/api/auth/me", headers={"Host": OTHER_HOST}).json()
    assert me["signed_in"] and me["protected"] is True
    # ...and it is written down as a sign-in by handoff.
    kinds = [(a["kind"], a.get("detail")) for a in accounts.recent_activity(limit=20)]
    assert ("login", "handoff") in kinds and ("handoff_ticket", "app:ops") in kinds


def test_a_browser_nobody_vouched_for_is_asked_first(site):
    """A ticket is a link somebody could pass on. Opened in a browser that is not known as
    that profile's, it signs nobody in until the person says yes, and the question names
    the TICKET's profile (never anything the link claims)."""
    t = _ticket(site, page="/apps/ops/")
    tab = _fresh(site)
    ask = _redeem(tab, t, "/apps/ops/", confirmed=False)
    assert ask.status_code == 200 and "set-cookie" not in ask.headers
    b = ask.json()
    assert b["ok"] is False and b["confirm"] is True and b["next"] == "/apps/ops/"
    assert b["profile"]["name"] == "Olive"
    assert tab.get("/apps/ops/", headers={**HTML, "Host": OTHER_HOST}, follow_redirects=False).status_code == 303
    assert app_signin._hash(t) in app_signin._tickets              # asking did not spend it
    yes = _redeem(tab, t, "/apps/ops/", confirmed=True)
    assert yes.status_code == 200 and yes.json()["ok"] is True and "lc_session=" in yes.headers["set-cookie"]
    assert _redeem(_fresh(site, ("203.0.113.40", 51020)), t, "/apps/ops/").status_code == 401   # and now it is spent


def test_a_ticket_never_takes_over_a_browser_signed_in_as_someone_else(site):
    """Login CSRF: a household member mints a ticket for THEIR profile and gets the Owner to
    open the link. The Owner's browser on that address stays the Owner's."""
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    t = _ticket(site, client=c)                                    # Robin's ticket, for OTHER
    victim = _fresh(site, ("203.0.113.41", 51021))
    r = victim.post("/api/auth/login", headers=_at(OTHER), json={"name": "Olive", "pin": "2468"})
    assert r.status_code == 200
    before = victim.cookies.get(policy.SESSION_COOKIE)
    for confirmed in (False, True):
        out = _redeem(victim, t, "/apps/board/", confirmed=confirmed)
        assert out.status_code == 401 and "set-cookie" not in out.headers, out.text
    assert victim.cookies.get(policy.SESSION_COOKIE) == before and auth.get_session(before) is not None
    me = victim.get("/api/auth/me", headers={"Host": OTHER_HOST}).json()
    assert me["name"] == "Olive" and me["protected"] is True
    assert app_signin._hash(t) not in app_signin._tickets          # the attempt spent the ticket


def test_a_locked_browser_of_someone_else_is_not_taken_over_either(site):
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    t = _ticket(site, client=c)
    victim = _fresh(site, ("203.0.113.42", 51022))
    assert victim.post("/api/auth/login", headers=_at(OTHER), json={"name": "Olive", "pin": "2468"}).status_code == 200
    assert victim.post("/api/auth/lock", headers=_at(OTHER)).status_code == 200
    held = victim.cookies.get(policy.SESSION_COOKIE)
    out = _redeem(victim, t, "/apps/board/", confirmed=True)
    assert out.status_code == 401 and "set-cookie" not in out.headers
    assert auth.get_held(held) is not None                           # the Owner's lock is still theirs to resume


def test_a_browser_already_signed_in_as_that_profile_keeps_its_session(site):
    """Nothing is minted and nothing replaced: a remembered session there stays remembered,
    and a launch does not use up one of the profile's session slots."""
    site.owner.post("/api/auth/remember-config", json={"days": 30})
    tab = _fresh(site)
    r = tab.post("/api/auth/login", headers=_at(OTHER),
                 json={"profile_id": site.user["id"], "pin": "4321", "remember": True})
    assert r.status_code == 200 and r.json()["remembered"] is True
    kept = tab.cookies.get(policy.SESSION_COOKIE)
    c = _fresh(site, ("203.0.113.43", 51023))
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200   # not remembered
    sessions = len(auth._sessions)
    out = _redeem(tab, _ticket(site, client=c), "/apps/board/", confirmed=False)
    assert out.status_code == 200 and out.json() == {"ok": True, "already": True, "next": "/apps/board/",
                                                     "profile": out.json()["profile"]}
    assert "set-cookie" not in out.headers and len(auth._sessions) == sessions
    assert tab.cookies.get(policy.SESSION_COOKIE) == kept and auth.get_session(kept).persistent


def test_a_browser_holding_that_profiles_locked_session_needs_no_question(site):
    """It signed in here as that profile with the credential; the ticket comes from a live
    session of the same profile. The locked session is replaced by the new one."""
    tab = _fresh(site)
    assert tab.post("/api/auth/login", headers=_at(OTHER),
                    json={"profile_id": site.user["id"], "pin": "4321"}).status_code == 200
    assert tab.post("/api/auth/lock", headers=_at(OTHER)).status_code == 200
    held = tab.cookies.get(policy.SESSION_COOKIE)
    c = _fresh(site, ("203.0.113.44", 51024))
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    out = _redeem(tab, _ticket(site, client=c), "/apps/board/", confirmed=False)
    assert out.status_code == 200 and out.json()["ok"] is True and "lc_session=" in out.headers["set-cookie"]
    assert auth.get_held(held) is None and auth.get_session(held) is None


def test_two_presentations_of_one_ticket_cannot_both_win(site):
    t = _ticket(site)
    assert app_signin._spend(t) is True and app_signin._spend(t) is False
    assert _redeem(_fresh(site), t, "/apps/board/").status_code == 401


def test_a_ticket_works_once(site):
    t = _ticket(site)
    assert _redeem(_fresh(site), t, "/apps/board/").status_code == 200
    again = _redeem(_fresh(site, ("203.0.113.10", 51001)), t, "/apps/board/")
    assert again.status_code == 401 and again.json()["error"]["code"] == "handoff_invalid"
    assert "set-cookie" not in again.headers


def test_a_ticket_dies_after_sixty_seconds(site, monkeypatch):
    t = _ticket(site)
    real = app_signin._now
    monkeypatch.setattr(app_signin, "_now", lambda: real() + app_signin.TICKET_TTL_S + 1)
    r = _redeem(_fresh(site), t, "/apps/board/")
    assert r.status_code == 401 and "set-cookie" not in r.headers


def test_a_ticket_is_good_only_on_the_origin_it_was_minted_for(site):
    for n, origin in enumerate((HERE, "http://" + OTHER_HOST, f"{OTHER}:8443", EVIL)):
        t = _ticket(site)
        # (a new address each time: wrong tickets count against the address they come from)
        r = _redeem(_fresh(site, (f"203.0.113.{100 + n}", 53000)), t, "/apps/board/", origin=origin)
        assert r.status_code in (401, 403) and "set-cookie" not in r.headers, origin
        # ...and the wrong attempt spent it: it does not work on the right origin afterwards.
        assert _redeem(_fresh(site, (f"203.0.113.{120 + n}", 53001)), t, "/apps/board/").status_code == 401


def test_a_ticket_needs_the_origin_header_and_the_matching_host(site):
    t = _ticket(site)
    tab = _fresh(site)
    r = tab.post("/api/auth/handoff/redeem", json={"ticket": t, "next": "/apps/board/"},
                 headers={"Host": OTHER_HOST})                         # no Origin: not a page of that origin
    assert r.status_code == 401 and "set-cookie" not in r.headers
    t = _ticket(site)
    r = tab.post("/api/auth/handoff/redeem", json={"ticket": t, "next": "/apps/board/"},
                 headers={"Host": "testserver", "Origin": OTHER})       # Origin says one thing, Host another
    assert r.status_code in (401, 403) and "set-cookie" not in r.headers


def test_a_ticket_is_good_only_for_its_page(site):
    t = _ticket(site, page="/apps/board/")
    r = _redeem(_fresh(site), t, "/apps/ops/")
    assert r.status_code == 401 and "set-cookie" not in r.headers


def test_a_ticket_carries_its_own_profile_and_nothing_can_name_another(site):
    """The redeem body has no profile field at all; the session is the minting profile's."""
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    t = _ticket(site, client=c)
    tab = _fresh(site, ("203.0.113.11", 51002))
    extra = tab.post("/api/auth/handoff/redeem", headers=_at(OTHER),
                     json={"ticket": t, "next": "/apps/board/", "profile_id": "someone-else"})
    assert extra.status_code == 422 and "set-cookie" not in extra.headers   # unknown field: refused whole
    r = _redeem(tab, t, "/apps/board/")
    assert r.status_code == 200 and r.json()["profile"]["id"] == site.user["id"]
    assert tab.get("/apps/ops/", headers={**HTML, "Host": OTHER_HOST},
                   follow_redirects=False).status_code == 303            # still only a User there


def test_a_ticket_dies_with_the_session_that_asked_for_it(site):
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    t = _ticket(site, client=c)
    assert c.post("/api/auth/lock", headers=_at(HERE)).status_code == 200
    r = _redeem(_fresh(site, ("203.0.113.12", 51003)), t, "/apps/board/")
    assert r.status_code == 401 and "set-cookie" not in r.headers


def test_a_ticket_dies_when_the_profile_changes(site):
    c = _fresh(site)
    assert site.login(c, profile_id=site.user["id"], pin="4321").status_code == 200
    t = _ticket(site, client=c)
    assert site.owner.post(f"/api/people/{site.user['id']}/pin", json={"pin": "9999"}).status_code == 200
    r = _redeem(_fresh(site, ("203.0.113.13", 51004)), t, "/apps/board/")
    assert r.status_code == 401 and "set-cookie" not in r.headers


def test_the_remember_flag_follows_the_minting_session(site):
    site.owner.post("/api/auth/remember-config", json={"days": 30})
    phone = _fresh(site)
    r = phone.post("/api/auth/login", headers=_at(HERE),
                   json={"profile_id": site.user["id"], "pin": "4321", "remember": True})
    assert r.status_code == 200 and r.json()["remembered"] is True
    t = _ticket(site, client=phone)
    out = _redeem(_fresh(site, ("203.0.113.14", 51005)), t, "/apps/board/")
    assert out.status_code == 200 and out.json()["remembered"] is True
    assert "max-age" in out.headers["set-cookie"].lower()


def test_the_session_cap_still_applies(site, monkeypatch):
    def full(*a, **kw):
        raise auth.TooManySessions()
    t = _ticket(site)
    monkeypatch.setattr(auth, "issue_session", full)
    r = _redeem(_fresh(site), t, "/apps/board/")
    assert r.status_code == 429 and r.json()["error"]["code"] == "too_many_sessions"
    assert "set-cookie" not in r.headers


def test_redeeming_is_throttled_like_a_credential(site):
    """Wrong tickets are wrong credentials: the device/address bucket closes, and then even
    a good ticket is refused BEFORE it is looked at."""
    tab = _fresh(site, ("203.0.113.77", 52000))
    codes = [_redeem(tab, "x" * 43, "/apps/board/").status_code for _ in range(12)]
    assert 401 in codes and codes[-1] == 429, codes
    good = _ticket(site)
    r = _redeem(tab, good, "/apps/board/")
    assert r.status_code == 429 and r.headers.get("retry-after") and "set-cookie" not in r.headers
    assert app_signin._hash(good) in app_signin._tickets              # refused unseen: not even spent


def test_being_asked_first_does_not_wipe_the_failure_count(site):
    """The question is neither a right nor a wrong credential. Were it a "success", a ticket
    holder could clear their address's count between PIN guesses, again and again."""
    tab = _fresh(site, ("203.0.113.78", 52001))
    t = _ticket(site)
    codes = [_redeem(tab, "y" * 43, "/apps/board/").status_code for _ in range(3)]
    assert codes == [401, 401, 401]
    assert _redeem(tab, t, "/apps/board/", confirmed=False).json()["confirm"] is True
    later = [_redeem(tab, "y" * 43, "/apps/board/").status_code for _ in range(4)]
    assert 429 in later, later                                   # the three failures still counted


def test_redeem_refuses_another_origins_page(site):
    """The gate's CSRF rule covers the redeem too: Origin must be the Host."""
    t = _ticket(site)
    r = _fresh(site).post("/api/auth/handoff/redeem", json={"ticket": t, "next": "/apps/board/"},
                          headers={"Host": OTHER_HOST, "Origin": EVIL, "Sec-Fetch-Site": "cross-site"})
    assert r.status_code in (401, 403) and "set-cookie" not in r.headers


# --------------------------------------------------------------------------- #
# The routes are declared
# --------------------------------------------------------------------------- #


def test_the_new_routes_are_in_the_route_table():
    d = route_policy.declared()
    assert d[("GET", "/auth/portal")].public and d[("GET", "/auth/handoff")].public
    assert d[("POST", "/api/auth/handoff/redeem")].public
    mint = d[("POST", "/api/auth/handoff")]
    assert mint.permission == "use_chat" and not mint.public and not mint.machine   # a profile, never a machine
    registered = {(m, r.path) for r in app_signin.router.routes for m in r.methods}
    for key in (("GET", "/auth/portal"), ("GET", "/auth/handoff"), ("POST", "/api/auth/handoff"),
                ("POST", "/api/auth/handoff/redeem")):
        assert key in registered and key in d
