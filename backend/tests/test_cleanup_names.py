"""The clean-up must never take a file that is still in use: names with spaces, brackets, plus
signs or non-Latin letters, and files dropped straight into the File Server folder."""
from __future__ import annotations

import json
from urllib.parse import quote

import pytest
from maint_helpers import age, db, put, run
from profiles_fixtures import scratch

from app import backups, config

NAMES = {
    "space": "my photo.png",
    "brackets": "cat (1).png",
    "square": "scan [2].png",
    "plus": "trip+1.jpg",
    "non_latin": "\u65e5\u672c\u306e\u5199\u771f.png",
}


def _world(s, *contents: str, metadata: str | None = None):
    s.admin()
    s.thread(None, "pack_otter", "pics", messages=[("assistant", c) for c in contents])
    con = db(s)
    if metadata:
        con.execute("UPDATE messages SET metadata=?", (metadata,))
    return con


def _media(s, name: str):
    return age(put(s.root / "media" / name), 30)


def _sweep():
    return run(["sync_media_index", "orphan_sweep"])["orphan_sweep"]


@pytest.mark.parametrize("form", ["[[media:/media/{}|a caption]]", "![a](/media/{})",
                                  '<img src="/media/{}">'])
@pytest.mark.parametrize("kind", sorted(NAMES))
def test_a_shown_picture_is_kept_whatever_its_name(scratch, kind, form):
    name = NAMES[kind]
    _world(scratch, form.format(name) + " " + form.format("plain.png"))
    shown, plain, lost = _media(scratch, name), _media(scratch, "plain.png"), _media(scratch, "lost.png")
    assert _sweep()["rows"] == 1
    assert shown.exists() and plain.exists() and not lost.exists()


@pytest.mark.parametrize("kind", sorted(NAMES))
def test_a_percent_encoded_reference_keeps_the_file(scratch, kind):
    name = NAMES[kind]
    _world(scratch, f"![a](/media/{quote(name, safe='')})")
    shown = _media(scratch, name)
    assert _sweep()["rows"] == 0 and shown.exists()


def test_a_name_escaped_inside_json_metadata_keeps_the_file(scratch):
    name = NAMES["non_latin"]
    _world(scratch, "look", metadata=json.dumps({"attachments": [{"url": f"/media/{name}"}]}))
    shown = _media(scratch, name)
    assert _sweep()["rows"] == 0 and shown.exists()


@pytest.mark.parametrize("text", [
    "see /media/holiday snap.png when you can",          # no closing mark
    "http://chat.example/media/holiday%20snap.png",      # a full address
    "[[media:/media/holiday snap.png",                   # never closed
])
def test_a_name_that_cannot_be_read_with_certainty_keeps_the_file(scratch, text):
    _world(scratch, text)
    shown = _media(scratch, "holiday snap.png")
    assert _sweep()["rows"] == 0 and shown.exists()


@pytest.mark.parametrize("rel", ["reports/2026/chart.png", "dropped-today.png"])
def test_a_dropped_file_is_adopted_not_binned(scratch, rel):
    scratch.admin()
    con = db(scratch)
    dropped = age(put(scratch.root / "files" / rel), 30)
    assert run(["orphan_sweep"])["orphan_sweep"]["rows"] == 0 and dropped.exists()
    assert con.execute("SELECT name, stored_name FROM files").fetchall() == [(dropped.name, rel)]
    run(["orphan_sweep"])                                  # once only
    assert con.execute("SELECT COUNT(*) FROM files").fetchone()[0] == 1


def test_a_dry_run_adopts_nothing(scratch):
    scratch.admin()
    con = db(scratch)
    age(put(scratch.root / "files" / "sub" / "a.txt"), 30)
    run(["orphan_sweep"], dry_run=True)
    assert con.execute("SELECT COUNT(*) FROM files").fetchone()[0] == 0


def test_the_boot_sweep_adopts_sub_folders(scratch, monkeypatch):
    import asyncio

    from app import main
    from app.database import Database
    scratch.admin()
    files = scratch.root / "files"
    put(files / "sub" / "a.txt")
    put(files / "top.txt")
    monkeypatch.setattr(main, "FILES_DIR", files)
    monkeypatch.setattr(main, "MEDIA_DIR", scratch.root / "media")
    monkeypatch.setattr(main, "db", Database(scratch.root / "chats.db"))

    async def go():
        await main.db.connect()
        try:
            await main._sweep_orphan_blobs()
            return {r["stored_name"] for r in await main.db.list_files()}
        finally:
            await main.db.close()

    assert asyncio.run(go()) == {"sub/a.txt", "top.txt"}


def test_the_mirror_is_not_pruned_of_pictures_with_odd_names(scratch):
    names = [f"holiday photo ({i}) \u5199+.png" for i in range(15)]
    _world(scratch, *[f"[[media:/media/{n}|x]]" for n in names])
    src, dst = scratch.root / "media", scratch.root / "backups" / "blobs-mirror" / "media"
    src.mkdir(parents=True, exist_ok=True)
    for n in names:
        put(dst / n)
    assert config.MEDIA_DIR == src
    assert backups.mirror_may_prune(src, dst) is False
