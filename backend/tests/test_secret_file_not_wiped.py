"""The credential file (``agents/secrets.json``) is never replaced by one that lost its keys.

``FileSecretProvider`` read a file it could not open or parse as "no secrets", and the next
``set`` wrote that back with one key in it: every other API key, the backup passphrase and the
OIDC client secret were gone, and nothing said so. Two stores also share the one file
(``secret_store`` and the agents' ``default_provider``), so their writes take turns."""
from __future__ import annotations

import json
import threading
from pathlib import Path

import pytest

from app.agents.secrets import FileSecretProvider


def _provider(tmp_path) -> FileSecretProvider:
    p = FileSecretProvider(tmp_path / "agents" / "secrets.json")
    p.set("connection.one", "value-number-one")
    p.set("system.backup_passphrase", "value-number-two")
    return p


def test_a_failed_read_refuses_the_write_and_keeps_every_key(tmp_path, monkeypatch):
    p = _provider(tmp_path)
    before = p.path.read_bytes()
    real = Path.read_bytes

    def busy(self, *a, **kw):
        if self == p.path:
            raise PermissionError(13, "in use by another program")
        return real(self, *a, **kw)

    with monkeypatch.context() as m:
        m.setattr(Path, "read_bytes", busy)
        m.setattr(Path, "read_text", busy)
        assert p.get("connection.one") is None              # reading stays lenient
        with pytest.raises(OSError):
            p.set("connection.three", "value-number-three")
        with pytest.raises(OSError):
            p.delete("connection.one")
    assert p.path.read_bytes() == before
    assert p.get("connection.one") == "value-number-one"


@pytest.mark.parametrize("nth", [1, 2, 3])
def test_no_single_failed_read_costs_a_key(tmp_path, monkeypatch, nth):
    """Whichever read of the write fails, alone: refused or done, never written from nothing."""
    p = _provider(tmp_path)
    calls = [0]

    def flaky(real):
        def read(self, *a, **kw):
            if self == p.path:
                calls[0] += 1
                if calls[0] == nth:
                    raise OSError(24, "Too many open files")
            return real(self, *a, **kw)
        return read

    with monkeypatch.context() as m:
        m.setattr(Path, "open", flaky(Path.open))
        m.setattr(Path, "read_bytes", flaky(Path.read_bytes))
        m.setattr(Path, "read_text", flaky(Path.read_text))
        try:
            p.set("connection.three", "value-number-three")
        except OSError:
            pass
    stored = json.loads(p.path.read_text(encoding="utf-8"))
    assert {"connection.one", "system.backup_passphrase"} <= set(stored)


def test_a_damaged_file_is_kept_beside_the_new_one(tmp_path):
    p = _provider(tmp_path)
    broken = p.path.read_text(encoding="utf-8")[:-5]
    p.path.write_text(broken, encoding="utf-8")
    p.set("connection.three", "value-number-three")
    assert p.get("connection.three") == "value-number-three"
    kept = list(p.path.parent.glob("secrets.json.damaged-*"))
    assert len(kept) == 1 and kept[0].read_text(encoding="utf-8") == broken


def test_two_stores_on_one_file_do_not_lose_each_others_keys(tmp_path):
    path = tmp_path / "agents" / "secrets.json"
    a, b = FileSecretProvider(path), FileSecretProvider(path)
    errors: list[BaseException] = []

    def write(p, who):
        try:
            for i in range(25):
                p.set(f"{who}.{i}", f"value-{who}-{i}")
        except BaseException as e:
            errors.append(e)

    threads = [threading.Thread(target=write, args=(p, w)) for p, w in ((a, "a"), (b, "b"))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    assert len(json.loads(path.read_text(encoding="utf-8"))) == 50
