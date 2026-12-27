"""Route-level tests for the Emails (/api/mail/*) and Clients (/api/practice/*)
tabs — FastAPI TestClient with the upstream MailForge/practice services
mocked (no real MailForge/practice process is touched). Run: cd backend &&
uv run pytest.
"""
from __future__ import annotations

import asyncio
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app import auth, client_links, config, mailforge_bridge, main, practice_bridge
from app.database import Database


@pytest.fixture
def route_client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "CONFIG_PATH", tmp_path / "config.yaml")
    monkeypatch.setattr(config, "MEDIA_DIR", tmp_path / "media")
    monkeypatch.setattr(config, "FILES_DIR", tmp_path / "files")
    monkeypatch.setattr(config, "LOG_DIR", tmp_path / "logs")
    monkeypatch.setattr(config, "BACKUP_DIR", tmp_path / "backups")
    monkeypatch.setattr(main, "MEDIA_DIR", tmp_path / "media")
    monkeypatch.setattr(main, "FILES_DIR", tmp_path / "files")
    monkeypatch.setattr(auth, "SECURITY_PATH", tmp_path / "security.yaml")
    monkeypatch.setattr(auth, "RECOVERY_PATH", tmp_path / "RECOVERY-CODE.txt")
    auth._sessions.clear()
    auth._cache = None
    auth._fail_count = 0
    auth._fail_until = 0.0

    temp_db = Database(tmp_path / "chats.db")
    monkeypatch.setattr(main, "db", temp_db)
    monkeypatch.setattr(main, "SETTINGS", replace(
        config.SETTINGS, mail_enabled=True, practice_enabled=True,
        mail_data_dir=tmp_path / "mailforge-data",
        practice_pin_file=tmp_path / "practice-pin",
    ))
    practice_bridge.reset_session()
    client_links.reset_cache()

    with TestClient(main.app) as client:
        yield client

    asyncio.run(temp_db.close())


def _unlock(client: TestClient, pin: str = "1234") -> None:
    auth.set_pin(pin)
    r = client.post("/api/auth/unlock", json={"pin": pin})
    assert r.status_code == 200, r.text


# --------------------------------------------------------------------------- #
# Signed-out gating — the load-bearing requirement for both tabs.
# --------------------------------------------------------------------------- #


def test_mail_status_403_no_pin(route_client):
    r = route_client.get("/api/mail/status")
    assert r.status_code == 403


def test_mail_status_403_locked(route_client):
    auth.set_pin("1234")
    r = route_client.get("/api/mail/status")
    assert r.status_code in (401, 403)


def test_practice_proxy_403_no_pin(route_client):
    r = route_client.get("/api/practice/board")
    assert r.status_code == 403


def test_practice_proxy_403_locked(route_client):
    auth.set_pin("1234")
    r = route_client.get("/api/practice/board")
    assert r.status_code in (401, 403)


def test_mail_and_practice_404_when_disabled(route_client, monkeypatch):
    monkeypatch.setattr(main, "SETTINGS", replace(main.SETTINGS, mail_enabled=False, practice_enabled=False))
    _unlock(route_client)
    assert route_client.get("/api/mail/status").status_code == 404
    assert route_client.get("/api/practice/board").status_code == 404


def test_signed_out_blocked_prefixes_cover_mail_and_practice():
    assert main._signed_out_blocked("GET", "/api/mail/status") is True
    assert main._signed_out_blocked("GET", "/api/practice/board") is True
    assert main._signed_out_blocked("POST", "/api/practice/clients/c1/actions/build") is True
    # The DisPatch-local "site links" overlay is a sibling feature under a
    # sibling path, not literally /api/practice/* — it must be covered by the
    # SAME belt-and-braces prefix, or a signed-out session could read/write it
    # (the route's own use_tools:practice requirement is the second layer).
    assert main._signed_out_blocked("GET", "/api/practice-links/c1") is True
    assert main._signed_out_blocked("PUT", "/api/practice-links/c1") is True


# --------------------------------------------------------------------------- #
# Emails tab: /api/mail/status
# --------------------------------------------------------------------------- #


def test_mail_status_not_installed(route_client):
    _unlock(route_client)
    r = route_client.get("/api/mail/status")
    assert r.status_code == 200
    body = r.json()
    assert body["installed"] is False
    assert body["reachable"] is False
    assert body["launch_url"] is None


def test_mail_status_installed_and_reachable(route_client, monkeypatch):
    _unlock(route_client)
    data_dir = main.SETTINGS.mail_data_dir
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "ui_port").write_text("54321")
    (data_dir / "ui_launcher_key").write_text("SECRETKEY123")

    async def fake_reachable(settings):
        return True

    monkeypatch.setattr(mailforge_bridge, "reachable", fake_reachable)

    # A browser on the host (addressed DisPatch by a loopback name).
    r = route_client.get("/api/mail/status", headers={"Host": "127.0.0.1:8765"})
    assert r.status_code == 200
    body = r.json()
    assert body["installed"] is True
    assert body["reachable"] is True
    assert body["launch_url"] == "http://127.0.0.1:54321/launch?k=SECRETKEY123"
    assert body["remote_launch_url"] is None
    assert body["host_only"] is False


def test_mailforge_bridge_private_key_path(route_client, monkeypatch):
    """MailForge 0.9 keeps its launcher key in <data>/private/ (a folder a deployment
    can hide from other local processes). The Emails tab reads it there; a file at
    the old path is never preferred over it (it could be stale or planted), and an
    older MailForge with only the old path still works."""
    _unlock(route_client)
    data_dir = main.SETTINGS.mail_data_dir
    (data_dir / "private").mkdir(parents=True)
    (data_dir / "private" / "ui_port").write_text("54321")
    (data_dir / "ui_port").write_text("40404")  # planted: would send the key to another listener
    (data_dir / "private" / "ui_launcher_key").write_text("NEWKEY456")
    (data_dir / "ui_launcher_key").write_text("OLDKEY123")

    async def fake_reachable(settings):
        return True

    monkeypatch.setattr(mailforge_bridge, "reachable", fake_reachable)
    body = route_client.get("/api/mail/status", headers={"Host": "127.0.0.1:8765"}).json()
    assert body["installed"] is True
    assert body["launch_url"] == "http://127.0.0.1:54321/launch?k=NEWKEY456"

    (data_dir / "ui_launcher_key").unlink()
    (data_dir / "ui_port").unlink()
    assert config._mail_default("auto", data_dir) is True
    assert mailforge_bridge.installed(main.SETTINGS) is True

    # The layout decides, not each file: the key in private/ and no private/ui_port
    # (MailForge pinned by MAILFORGE_UI_PORT writes none) never takes a port planted at the
    # old path, which would send the key to someone else's listener.
    (data_dir / "private" / "ui_port").unlink()
    (data_dir / "ui_port").write_text("40404")
    assert mailforge_bridge.read_port(main.SETTINGS) is None
    assert mailforge_bridge.installed(main.SETTINGS) is False
    assert config._mail_default("auto", data_dir) is False
    body = route_client.get("/api/mail/status", headers={"Host": "127.0.0.1:8765"}).json()
    assert "40404" not in str(body) and not body.get("launch_url")

    # An older MailForge (no private/ folder at all) still works from the old path.
    (data_dir / "private" / "ui_launcher_key").unlink()
    (data_dir / "private").rmdir()
    (data_dir / "ui_launcher_key").write_text("OLDKEY123")
    (data_dir / "ui_port").write_text("54321")
    body = route_client.get("/api/mail/status", headers={"Host": "127.0.0.1:8765"}).json()
    assert body["launch_url"] == "http://127.0.0.1:54321/launch?k=OLDKEY123"


def test_mail_status_installed_but_unreachable_never_returns_launch_url(route_client, monkeypatch):
    """A launch URL for a dead service is worse than none — the pane must not
    hand the browser a key it can't use."""
    _unlock(route_client)
    data_dir = main.SETTINGS.mail_data_dir
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "ui_port").write_text("54321")
    (data_dir / "ui_launcher_key").write_text("SECRETKEY123")

    async def fake_unreachable(settings):
        return False

    monkeypatch.setattr(mailforge_bridge, "reachable", fake_unreachable)

    r = route_client.get("/api/mail/status")
    body = r.json()
    assert body["reachable"] is False
    assert body["launch_url"] is None


def test_mail_launcher_key_not_in_health_or_auth_status(route_client):
    """The one place the key intentionally appears is /api/mail/status's own
    launch_url field (once unlocked, once the service is actually up) — it
    must never leak into any OTHER response, including generic health/status
    surfaces available before unlock."""
    data_dir = main.SETTINGS.mail_data_dir
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "ui_port").write_text("54321")
    (data_dir / "ui_launcher_key").write_text("SECRETKEY123")

    for path in ("/api/health", "/api/auth/status"):
        r = route_client.get(path)
        assert "SECRETKEY123" not in r.text


# --------------------------------------------------------------------------- #
# Clients tab: /api/practice/* proxy
# --------------------------------------------------------------------------- #


class FakeUpstream:
    """Stands in for httpx against the clients service: proxy() is monkeypatched
    directly rather than mocking sockets, since practice_bridge.proxy() is
    the one seam main.py calls through."""

    def __init__(self, status_code=200, content=b'{"ok": true}', content_type="application/json"):
        self.status_code = status_code
        self.content = content
        self.content_type = content_type
        self.calls = []

    async def __call__(self, settings, method, path, *, query="", body=None, content_type=None):
        self.calls.append((method, path, query, body, content_type))
        return practice_bridge.ProxyResponse(self.status_code, self.content, self.content_type)


def test_practice_proxy_forwards_to_practice_api(route_client, monkeypatch):
    _unlock(route_client)
    fake = FakeUpstream(content=b'{"clients": []}')
    monkeypatch.setattr(practice_bridge, "proxy", fake)

    r = route_client.get("/api/practice/board")
    assert r.status_code == 200
    assert r.json() == {"clients": []}
    assert fake.calls[0][0] == "GET"
    assert fake.calls[0][1] == "board"


def test_practice_proxy_post_body_passthrough(route_client, monkeypatch):
    _unlock(route_client)
    fake = FakeUpstream(content=b'{"job_id": "j1"}')
    monkeypatch.setattr(practice_bridge, "proxy", fake)

    r = route_client.post("/api/practice/clients/c1/actions/build", json={"confirm": True})
    assert r.status_code == 200
    assert r.json() == {"job_id": "j1"}
    method, path, query, body, content_type = fake.calls[0]
    assert method == "POST"
    assert path == "clients/c1/actions/build"
    assert body is not None
    assert b"confirm" in body


def test_practice_proxy_rejects_bad_path(route_client, monkeypatch):
    _unlock(route_client)
    fake = FakeUpstream()
    monkeypatch.setattr(practice_bridge, "proxy", fake)
    # Characters outside the allowlist (spaces, angle brackets) — the id/path
    # regex, not filesystem traversal, is the thing under test here: this
    # proxy never touches a filesystem path, only an upstream JSON API route.
    r = route_client.get("/api/practice/board%20%3Cscript%3E")
    assert r.status_code == 400
    assert fake.calls == []


@pytest.mark.parametrize("path", ["%2e%2e/admin", "clients/%2e%2e/%2e%2e/admin", "clients/.%2e/x"])
def test_practice_proxy_never_leaves_the_api_prefix(route_client, monkeypatch, path):
    """The HTTP client folds ".." away, so such a path reached pages outside the box's /api/
    with the server-held sign-in."""
    _unlock(route_client)
    fake = FakeUpstream()
    monkeypatch.setattr(practice_bridge, "proxy", fake)
    assert route_client.get(f"/api/practice/{path}").status_code in (400, 404)
    assert fake.calls == []


def test_a_proxied_page_cannot_run_in_dispatchs_origin(route_client, monkeypatch):
    """The box also serves files its clients uploaded. One of them opened as a page here would
    act as the signed-in Owner."""
    _unlock(route_client)
    monkeypatch.setattr(practice_bridge, "proxy", FakeUpstream(
        content=b"<script>fetch('/api/people')</script>", content_type="text/html"))
    r = route_client.get("/api/practice/clients/c1/files/notes.html")
    csp = r.headers["content-security-policy"]
    assert "sandbox" in csp and "allow-same-origin" not in csp and "default-src 'none'" in csp
    assert r.headers["x-content-type-options"] == "nosniff"


def test_practice_proxy_upstream_down_is_502(route_client, monkeypatch):
    _unlock(route_client)

    async def raising(*a, **kw):
        raise practice_bridge.UpstreamError("connection refused")

    monkeypatch.setattr(practice_bridge, "proxy", raising)
    r = route_client.get("/api/practice/board")
    assert r.status_code == 502


# --------------------------------------------------------------------------- #
# practice_bridge unit tests: PIN read, session cookie caching, no PIN leak.
# --------------------------------------------------------------------------- #


def test_practice_bridge_read_pin_missing_file(tmp_path, monkeypatch):
    settings = replace(config.SETTINGS, practice_pin_file=tmp_path / "no-such-pin")
    assert practice_bridge._read_pin(settings) is None


def test_practice_bridge_read_pin_present(tmp_path):
    pin_file = tmp_path / "gui-pin"
    pin_file.write_text("293380\n")
    settings = replace(config.SETTINGS, practice_pin_file=pin_file)
    assert practice_bridge._read_pin(settings) == "293380"


def test_mailforge_bridge_launch_url_none_without_runtime_files(tmp_path):
    settings = replace(config.SETTINGS, mail_data_dir=tmp_path / "mf")
    assert mailforge_bridge.launch_url(settings) is None
    assert mailforge_bridge.installed(settings) is False


def _mail_up(monkeypatch):
    data_dir = main.SETTINGS.mail_data_dir
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "ui_port").write_text("54321")
    (data_dir / "ui_launcher_key").write_text("SECRETKEY123")

    async def fake_reachable(settings):
        return True

    monkeypatch.setattr(mailforge_bridge, "reachable", fake_reachable)


@pytest.mark.parametrize("host", ["phone-front.tail.example", "192.0.2.37:8765", "[2001:db8::1]:8765"])
def test_mail_status_off_host_gets_no_loopback_key(route_client, monkeypatch, host):
    """MailForge binds loopback and refuses any other Host: a phone (the tailnet
    front door, a LAN IP) can never use the loopback launch URL, so it is not
    handed the key — it gets host_only and the pane says why."""
    _unlock(route_client)
    _mail_up(monkeypatch)
    body = route_client.get("/api/mail/status", headers={"Host": host}).json()
    assert body["reachable"] is True
    assert body["launch_url"] is None
    assert body["remote_launch_url"] is None
    assert body["host_only"] is True


@pytest.mark.parametrize("host", ["localhost:8765", "127.0.0.1", "[::1]:8765"])
def test_mail_status_loopback_names_are_the_host(route_client, monkeypatch, host):
    _unlock(route_client)
    _mail_up(monkeypatch)
    body = route_client.get("/api/mail/status", headers={"Host": host}).json()
    assert body["launch_url"] == "http://127.0.0.1:54321/launch?k=SECRETKEY123"


def test_mail_status_off_host_uses_the_remote_address(route_client, monkeypatch):
    _unlock(route_client)
    _mail_up(monkeypatch)
    monkeypatch.setattr(main, "SETTINGS", replace(
        main.SETTINGS, mail_remote_url="https://host.tailnet.example:8454/"))
    body = route_client.get("/api/mail/status", headers={"Host": "host.tailnet.example"}).json()
    assert body["launch_url"] is None
    assert body["remote_launch_url"] == "https://host.tailnet.example:8454/launch?k=SECRETKEY123"
    assert body["host_only"] is False
    # ...and the host itself still gets the loopback one, never the remote.
    body = route_client.get("/api/mail/status", headers={"Host": "127.0.0.1:8765"}).json()
    assert body["launch_url"].startswith("http://127.0.0.1:54321/")
    assert body["remote_launch_url"] is None


# --------------------------------------------------------------------------- #
# Clients tab: /api/practice-links/* — the DisPatch-local site-links overlay.
# Never proxied to the clients service (see client_links.py); same gate as the
# rest of the Clients tab (_require_practice).
# --------------------------------------------------------------------------- #


def test_practice_links_403_no_pin(route_client):
    assert route_client.get("/api/practice-links/c1").status_code == 403
    assert route_client.put("/api/practice-links/c1", json={}).status_code == 403


def test_practice_links_403_locked(route_client):
    auth.set_pin("1234")
    assert route_client.get("/api/practice-links/c1").status_code in (401, 403)
    assert route_client.put("/api/practice-links/c1", json={}).status_code in (401, 403)


def test_practice_links_404_when_disabled(route_client, monkeypatch):
    monkeypatch.setattr(main, "SETTINGS", replace(main.SETTINGS, practice_enabled=False))
    _unlock(route_client)
    assert route_client.get("/api/practice-links/c1").status_code == 404


def test_practice_links_get_empty_by_default(route_client):
    _unlock(route_client)
    r = route_client.get("/api/practice-links/c1")
    assert r.status_code == 200
    assert r.json() == {"live_url": None, "repo": None, "notes": None, "updated_at": None}


def test_practice_links_put_and_get_roundtrip(route_client):
    _unlock(route_client)
    r = route_client.put("/api/practice-links/c1", json={
        "live_url": "https://example.com",
        "repo": "~/Projects/example-site",
        "notes": "LAN preview on :8790 until deploy.",
    })
    assert r.status_code == 200
    body = r.json()
    assert body["live_url"] == "https://example.com"
    assert body["repo"] == "~/Projects/example-site"
    assert body["notes"] == "LAN preview on :8790 until deploy."
    assert body["updated_at"]   # stamped

    r2 = route_client.get("/api/practice-links/c1")
    assert r2.json() == body

    # A second, unrelated client id must not see the first one's links.
    r3 = route_client.get("/api/practice-links/c2")
    assert r3.json()["live_url"] is None


def test_practice_links_put_rejects_non_http_url(route_client):
    _unlock(route_client)
    r = route_client.put("/api/practice-links/c1", json={"live_url": "javascript:alert(1)"})
    assert r.status_code == 400
    # The rejected write must not have landed.
    assert route_client.get("/api/practice-links/c1").json()["live_url"] is None


def test_practice_links_put_blank_clears_existing(route_client):
    _unlock(route_client)
    route_client.put("/api/practice-links/c1", json={"live_url": "https://example.com"})
    r = route_client.put("/api/practice-links/c1", json={"live_url": "", "repo": "", "notes": ""})
    assert r.status_code == 200
    assert r.json() == {"live_url": None, "repo": None, "notes": None, "updated_at": None}


def test_practice_links_bad_client_id_400(route_client):
    _unlock(route_client)
    # A character outside the id allowlist (still one path segment, so it
    # reaches the handler rather than 404ing on route shape) — same style of
    # check as test_practice_proxy_rejects_bad_path above.
    r = route_client.get("/api/practice-links/c1%3Bdrop")
    assert r.status_code == 400


# --------------------------------------------------------------------------- #
# client_links unit tests: storage + validation, no HTTP involved.
# --------------------------------------------------------------------------- #


def test_client_links_get_default_shape(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    client_links.reset_cache()
    assert client_links.get("nope") == {
        "live_url": None, "repo": None, "notes": None, "updated_at": None,
    }


def test_client_links_set_and_persist_to_disk(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    client_links.reset_cache()
    client_links.set_link("c1", live_url="https://example.com", repo=None, notes="hi")

    # Drop the in-process cache and read back from disk — proves this is a
    # real durable file, not just an in-memory dict.
    client_links.reset_cache()
    row = client_links.get("c1")
    assert row["live_url"] == "https://example.com"
    assert row["notes"] == "hi"
    assert (tmp_path / client_links.FILE_NAME).exists()


def test_client_links_rejects_javascript_scheme(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    client_links.reset_cache()
    with pytest.raises(client_links.InvalidLink):
        client_links.set_link("c1", live_url="javascript:alert(1)")


def test_client_links_repo_field_is_never_url_validated(tmp_path, monkeypatch):
    """A `repo` is as often a local path (`~/Projects/example-site`) as a
    URL on this box — it must be accepted verbatim, never checked for a
    scheme the way live_url is."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    client_links.reset_cache()
    row = client_links.set_link("c1", repo="~/Projects/example-site")
    assert row["repo"] == "~/Projects/example-site"


def test_client_links_failed_write_leaves_cache_matching_disk(tmp_path, monkeypatch):
    """A save that cannot reach disk must not linger in memory: the cache used
    to be mutated before _write ran, so a failed write served a value the next
    restart silently lost."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    client_links.reset_cache()
    client_links.set_link("c1", live_url="https://old.example.com")

    def boom(_data):
        raise OSError("disk full")

    monkeypatch.setattr(client_links, "_write", boom)
    with pytest.raises(OSError):
        client_links.set_link("c1", live_url="https://new.example.com")
    with pytest.raises(OSError):
        client_links.set_link("c2", live_url="https://other.example.com")
    assert client_links.get("c1")["live_url"] == "https://old.example.com"
    assert client_links.get("c2")["live_url"] is None
