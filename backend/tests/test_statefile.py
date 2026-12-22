"""A damaged state file is kept, and a failed read is never saved as "there was nothing".

These files are read leniently (damaged = empty) and written whole, so the next save used to
replace a file somebody could have repaired with one holding only the newest change."""
from __future__ import annotations

from pathlib import Path

import pytest

from app import avatar_pool, client_links, config, image_providers, kits, people_api, push, reactions, tools

SUB = {"endpoint": "https://fcm.googleapis.com/fcm/send/x",
       "keys": {"p256dh": "B" * 87, "auth": "A" * 22}}


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "CONFIG_PATH", tmp_path / "config.yaml")
    # Not REACTIONS_PATH: it follows DATA_DIR, and patching it would leave a fixed one behind.
    config._invalidate_bots_cache()
    client_links.reset_cache()
    reactions.invalidate()
    yield tmp_path
    client_links.reset_cache()
    reactions.invalidate()


def _pool():
    avatar_pool.save_state(avatar_pool.load_state("sam"), "sam")


WRITERS = {
    "push-subscriptions.json": lambda: push.subscribe("k", SUB),
    "push-vapid.json": push.vapid_public_key,
    "bot-kits/state.json": lambda: kits.mark_removed("p1", "atlas"),
    "bot-kits/sam.yaml": lambda: kits.save_household("sam", chats=[]),
    "profile-notices.json": lambda: people_api.add_notice("p1", "pin_reset", by="Olive"),
    "client-links.json": lambda: client_links.set_link("c1", notes="n"),
    "reactions.yaml": lambda: reactions.save(reactions.Pack(settings=reactions.Settings(), reactions=[])),
    "avatar-pool-sam.yaml": _pool,
    "tools.yaml": lambda: tools.write_tools([]),
    "image.yaml": lambda: image_providers.save_config({"provider": "openai"}),
}


def _locked(monkeypatch, target: Path):
    real = Path.read_text

    def read_text(self, *a, **k):
        if self == target:
            raise PermissionError(13, "locked by another program")
        return real(self, *a, **k)
    monkeypatch.setattr(Path, "read_text", read_text)


@pytest.mark.parametrize("name", WRITERS)
def test_a_damaged_file_is_kept_beside_the_new_one(data, name):
    path = data / name
    path.parent.mkdir(exist_ok=True)
    path.write_text('{"half": [1, 2', encoding="utf-8")
    WRITERS[name]()
    kept = list(path.parent.glob(f"{path.name}.damaged-*"))
    assert [k.read_text(encoding="utf-8") for k in kept] == ['{"half": [1, 2']
    WRITERS[name]()                                    # sound again: no more copies
    assert len(list(path.parent.glob(f"{path.name}.damaged-*"))) == 1


@pytest.mark.parametrize("name", ["push-subscriptions.json", "push-vapid.json", "bot-kits/state.json",
                                  "profile-notices.json", "client-links.json"])
def test_a_locked_file_is_not_replaced(data, monkeypatch, name):
    path = data / name
    WRITERS[name]()
    before = path.read_bytes()
    client_links.reset_cache()
    with monkeypatch.context() as m:
        _locked(m, path)
        with pytest.raises(PermissionError):
            WRITERS[name]()
    assert path.read_bytes() == before


def test_one_failed_read_of_the_push_key_does_not_silence_every_phone(data, monkeypatch):
    key = push.vapid_public_key()
    push.subscribe("k", SUB)
    with monkeypatch.context() as m:
        _locked(m, data / "push-vapid.json")
        with pytest.raises(PermissionError):
            push.vapid_public_key()
    assert push.vapid_public_key() == key and push.is_subscribed("k")


def test_the_local_viewer_does_not_forget_what_it_refuses(world):
    owner = world.create_owner()
    path = config.DATA_DIR / "local-viewer.yaml"
    path.write_text("roots: []\ndeny: [~/taxes\n", encoding="utf-8")
    r = owner.put("/api/local/config", json={"roots": []})
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "viewer_config_damaged"
    assert "taxes" in path.read_text(encoding="utf-8")
