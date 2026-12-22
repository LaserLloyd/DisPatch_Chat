"""A damaged state file is kept, and a failed read is never saved as "there was nothing".

These files are read leniently (damaged = empty) and written whole, so the next save used to
replace a file somebody could have repaired with one holding only the newest change."""
from __future__ import annotations

from pathlib import Path

import pytest

from app import (
    avatar_pool,
    client_links,
    config,
    image_providers,
    kits,
    localview,
    people_api,
    push,
    reactions,
    statefile,
    tools,
)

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


LOADERS = {
    "tools.yaml": (tools.load_tools, "tools: []\nlivetools: {enabled: false}\n",
                   lambda: tools.write_tools(tools.load_tools())),
    "avatar-pool-sam.yaml": (lambda: avatar_pool.load_state("sam"), "config: {}\nowed: 7\n", _pool),
    "reactions.yaml": (reactions.load, "settings: {}\nreactions: []\nkept: 1\n",
                       lambda: reactions.save(reactions.load())),
    "image.yaml": (image_providers.load_config, "provider: openai\napi_key: k-1\n",
                   lambda: image_providers.save_config(image_providers.load_config())),
}


@pytest.mark.parametrize("name", LOADERS)
def test_what_one_failed_read_answered_is_neither_kept_nor_saved(data, monkeypatch, name):
    """The write's own check finds a file that is readable again; what is being written was
    built while it was not. And a failed read is not remembered as the file's content."""
    load, body, save = LOADERS[name]
    path = data / name
    path.write_text(body, encoding="utf-8")
    good = load()
    for reset in (reactions.invalidate, avatar_pool._state_cache.clear, lambda: setattr(tools, "_cache", None)):
        reset()
    real = Path.read_text
    with monkeypatch.context() as m:
        _locked(m, path)
        load()
        m.setattr(Path, "read_text", real)
        with pytest.raises(OSError, match="nothing was changed"):
            statefile.keep_damaged(path)               # what every save starts with
    assert path.read_text(encoding="utf-8") == body
    assert load() == good                              # the next look reads the file
    save()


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


def test_a_viewer_file_that_could_not_be_read_keeps_its_refused_folders(world, monkeypatch):
    owner = world.create_owner()
    path = config.DATA_DIR / "local-viewer.yaml"
    path.write_text("roots: []\ndeny: [~/taxes]\n", encoding="utf-8")
    with monkeypatch.context() as m:
        _locked(m, path)
        assert localview.load().deny == []
        assert owner.put("/api/local/config", json={"roots": []}).status_code == 409
    assert owner.put("/api/local/config", json={"roots": []}).status_code == 200
    assert "taxes" in path.read_text(encoding="utf-8")
