"""``python -m app keys``: every key by name, never by value."""
from __future__ import annotations

import json

import pytest
from test_cli_accounts import data, make_owner, run  # pytest fixtures

from app import auth, connections, secret_store

KEY = "test-key-value-abcd9876"


@pytest.fixture
def conn(data, monkeypatch):
    monkeypatch.setattr(connections, "check_target", lambda url, **kw: url)
    make_owner()
    return connections.create(type="openai", name="Family AI", api_key=KEY)


def test_list_names_every_key_and_shows_no_value(conn, run):
    code, out, err = run("keys", "list")
    assert code == 0 and KEY not in out + err
    for name in ("machine", f"connection.{conn.id}", "agent.anthropic", "image", "oidc.client_secret",
                 "setting.system.backup_passphrase", "setting.tools.search_brave_key"):
        assert name in out, name
    row = next(ln for ln in out.splitlines() if ln.startswith(f"connection.{conn.id}"))
    assert "Family AI" in row and "ends in 9876" in row and "secrets.json" in row
    code, out, _ = run("keys", "list", "--json")
    rows = {r["name"]: r for r in json.loads(out)}
    assert rows["machine"]["set"] is False and rows[f"connection.{conn.id}"]["ends_in"] == "9876"
    assert KEY not in out


def test_set_replaces_a_key_read_from_stdin(conn, run):
    code, out, err = run("keys", "set", f"connection.{conn.id}", "--password-stdin", stdin="another-key-1234567\n")
    assert code == 0, err
    assert "another-key-1234567" not in out + err
    assert connections.credential(connections.get(conn.id)) == "another-key-1234567"
    code, _, err = run("keys", "set", "setting.tools.search_brave_key", "--password-stdin", stdin="brave-key-1234567\n")
    assert code == 0, err
    assert secret_store.get("setting.tools.search_brave_key") == "brave-key-1234567"


def test_a_value_on_the_command_line_is_refused_and_not_echoed(conn, run):
    code, out, err = run("keys", "set", f"connection.{conn.id}", "leaked-on-argv-123")
    assert code == 2 and "leaked-on-argv-123" not in out + err


def test_remove_asks_first_and_really_removes(conn, run):
    name = f"connection.{conn.id}"
    code, _, err = run("keys", "remove", name)
    assert code == 1 and "--yes" in err
    code, out, _ = run("keys", "remove", name, "--yes")
    assert code == 0 and "Removed" in out
    assert connections.credential(connections.get(conn.id)) == ""


def test_keys_that_belong_elsewhere_say_where(conn, run, monkeypatch):
    assert "token rotate" in run("keys", "set", "machine", "--password-stdin", stdin="x\n")[2]
    assert "Settings" in run("keys", "remove", "image", "--yes")[2]
    code, _, err = run("keys", "set", "nonsense", "--password-stdin", stdin="x\n")
    assert code == 1 and "machine" in err                      # it lists the names
    monkeypatch.setenv("ANTHROPIC_API_KEY", "env-key-1234567890")
    code, out, _ = run("keys", "list")
    assert "from ANTHROPIC_API_KEY" in out and "env-key-1234567890" not in out
    assert "ANTHROPIC_API_KEY" in run("keys", "set", "agent.anthropic", "--password-stdin", stdin="x\n")[2]


def test_test_says_whether_the_key_works(conn, run, monkeypatch):
    async def fake(c, **kw):
        return {"ok": False, "message": "The server refused the key.", "fix": "Paste a new one."}
    monkeypatch.setattr(connections, "test_and_record", fake)
    code, out, _ = run("keys", "test", f"connection.{conn.id}")
    assert code == 1 and "refused the key. Paste a new one." in out
    assert run("keys", "test", "machine")[0] == 1


def test_token_rotate_can_keep_the_old_key(data, run):
    make_owner()
    _, out, _ = run("token", "rotate")
    k1 = out.strip()
    code, out, err = run("token", "rotate", "--keep-old-hours", "2")
    assert code == 0 and "another 2 hour(s)" in err
    assert auth.verify_api_token(k1) and auth.verify_api_token(out.strip())
