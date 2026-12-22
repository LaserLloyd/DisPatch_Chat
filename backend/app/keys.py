"""Every key DisPatch holds, in one list: what it is for, whether it is set, where it is kept.

The keys themselves stay where they were: a connection's key, the backup passphrase and each
``secret`` setting in the secret store (:mod:`app.secret_store`), the Claude Agent key in the
agents' store, the picture provider's key in ``image.yaml``, the machine API key in
``security.yaml``. This module only names them and passes a change on to the code that owns
each, so a key has one writer. A value never leaves it: :meth:`KeyRow.public` carries at most
the last four characters, as the DeepSeek box in Settings does.

Used by ``python -m app keys`` (app/cli.py); docs/keys.md is the page for people.
"""

from __future__ import annotations

import asyncio
import os
from dataclasses import dataclass
from pathlib import Path

from . import auth, config, connections, image_providers, oidc, secret_store, settings_schema, settings_store
from .agents.secrets import SECRET_ANTHROPIC_API_KEY, SecretError, default_provider

MACHINE = "machine"
IMAGE = "image"


class KeyProblem(Exception):
    """A refused or failed change; the message is safe to show."""


@dataclass(frozen=True)
class KeyRow:
    name: str
    purpose: str
    kind: str                       # connection | setting | agent | oidc | image | machine
    ref: str = ""                   # the connection id or the setting key
    is_set: bool = False
    hint: str = ""                  # the last four characters of a long key, else ""
    env: str = ""                   # the environment variable it comes from, if one sets it
    kept_in: str = ""
    last_test: str = ""

    @property
    def testable(self) -> bool:
        return self.kind == "connection"

    def status(self) -> str:
        if self.env:
            return f"from {self.env}" if self.is_set else f"{self.env} is empty"
        return ("set" + (f" (ends in {self.hint})" if self.hint else "")) if self.is_set else "not set"

    def public(self) -> dict:
        return {"name": self.name, "purpose": self.purpose, "set": self.is_set, "ends_in": self.hint,
                "env": self.env, "kept_in": self.kept_in, "last_test": self.last_test,
                "testable": self.testable}


def _hint(value: str | None) -> str:
    v = (value or "").strip()
    return v[-4:] if len(v) >= 12 else ""         # a short one would be given away


def _store_name() -> str:
    """Where the secret store writes, in words."""
    first = secret_store.provider().providers[0].name
    return "the system keyring" if first == "keyring" else str(Path("agents") / "secrets.json")


def _connection_rows() -> list[KeyRow]:
    out = []
    for c in connections.list_all():
        value = connections.credential(c)
        t = c.last_test or {}
        tested = "" if not t else ("worked" if t.get("ok") else "failed")
        env = connections.env_of(c)
        out.append(KeyRow(f"connection.{c.id}", f"{c.name} ({c.ctype.label})", "connection", c.id,
                          bool(value), "" if env else _hint(value), env,
                          "the environment" if env else _store_name(), tested))
    return out


def _setting_rows() -> list[KeyRow]:
    out = []
    for d in settings_schema.all_defs():
        if not d.secret:
            continue
        env = settings_store.env_pinned(d.key) or ""
        r = settings_store.resolve(d.key)
        value = None if env else secret_store.get(f"setting.{d.key}")
        out.append(KeyRow(f"setting.{d.key}", d.label, "setting", d.key, bool(r.secret_set), _hint(value), env,
                          "the environment" if env else _store_name()))
    return out


def inventory() -> list[KeyRow]:
    """Every key, set or not. The machine key first, then the ones for other services."""
    cfg = auth.load()
    rows = [KeyRow(MACHINE, "DisPatch's own API key, for scripts and agents (X-API-Key)", "machine", "",
                   bool(cfg.api_token), _hint(cfg.api_token), "", auth.SECURITY_PATH.name)]
    rows += _connection_rows()
    env = SECRET_ANTHROPIC_API_KEY if os.environ.get(SECRET_ANTHROPIC_API_KEY) else ""
    value = _agent_store().get(SECRET_ANTHROPIC_API_KEY)
    rows.append(KeyRow("agent.anthropic", "Claude Agent (Anthropic Console API key)", "agent", "", bool(value),
                       "" if env else _hint(value), env, "the environment" if env else _agent_store_name()))
    img = image_providers.load_config()
    env = str(img.get("api_key_env") or "")
    value = os.environ.get(env, "").strip() if env else str(img.get("api_key") or "")
    rows.append(KeyRow(IMAGE, "Image generation (the default picture provider)", "image", "", bool(value),
                       "" if env else _hint(value), env,
                       "the environment" if env else image_providers.config_path().name))
    rows += _setting_rows()
    value = oidc.client_secret()
    rows.append(KeyRow("oidc.client_secret", "Outside sign-in (OpenID Connect client secret)", "oidc", "",
                       bool(value), _hint(value), "", _store_name()))
    return rows


def _agent_store():
    return default_provider(Path(config.DATA_DIR))


def _agent_store_name() -> str:
    first = _agent_store().providers[-1].name
    return "the system keyring" if first == "keyring" else str(Path("agents") / "secrets.json")


def find(name: str) -> KeyRow:
    rows = inventory()
    for r in rows:
        if r.name == name:
            return r
    raise KeyProblem(f"There is no key named {name!r}. The names are: {', '.join(r.name for r in rows)}")


def settable(name: str) -> KeyRow:
    """The row, when this module may change it."""
    r = find(name)
    if r.kind == "machine":
        raise KeyProblem("DisPatch makes this key itself: python -m app token rotate")
    if r.kind == "image":
        raise KeyProblem("Change this one in Settings, AI & Connections, Image generation "
                         "(it belongs to the provider chosen there).")
    if r.env and r.kind != "connection":
        raise KeyProblem(f"The environment variable {r.env} sets this key; change it there and restart DisPatch.")
    return r


def set_key(row: KeyRow, value: str) -> None:
    try:
        if row.kind == "connection":
            connections.update(row.ref, {"api_key": value})
        elif row.kind == "setting":
            res = settings_store.set_many({row.ref: value}, actor="command line")
            if res.errors:
                raise KeyProblem("; ".join(res.errors.values()))
        elif row.kind == "agent":
            _agent_store().providers[-1].set(SECRET_ANTHROPIC_API_KEY, value)
        else:
            oidc.set_client_secret(value)
    except connections.ConnectionError_ as e:
        raise KeyProblem(str(e)) from e
    except (SecretError, OSError) as e:
        raise KeyProblem(f"The key could not be saved ({e}); nothing was changed.") from e


def remove_key(row: KeyRow) -> None:
    try:
        if row.kind == "connection":
            connections.update(row.ref, {"clear_key": True})
        elif row.kind == "setting":
            res = settings_store.set_many({}, reset=[row.ref], actor="command line")
            if res.errors:
                raise KeyProblem("; ".join(res.errors.values()))
        elif row.kind == "agent":
            _agent_store().providers[-1].delete(SECRET_ANTHROPIC_API_KEY)
        else:
            oidc.set_client_secret(None)
    except connections.ConnectionError_ as e:
        raise KeyProblem(str(e)) from e
    except (SecretError, OSError) as e:
        raise KeyProblem(f"The key could not be removed ({e}).") from e
    if find(row.name).is_set:
        raise KeyProblem("The key is still stored; it could not be removed.")


def test_key(row: KeyRow) -> tuple[bool, str]:
    """(worked, a sentence). A connection only: it asks the server for its model list."""
    if not row.testable:
        raise KeyProblem("Only a connection's key can be tested here; the others have a Test button in Settings "
                         "or show a notice where they are used.")
    c = connections.get(row.ref)
    if c is None:
        raise KeyProblem("That connection was removed.")
    res = asyncio.run(connections.test_and_record(c))
    text = " ".join(x for x in (res.get("message"), res.get("fix")) if x) or "No answer."
    return bool(res.get("ok")), f"{c.name}: {text}"
