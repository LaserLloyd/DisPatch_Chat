"""Files that hold a credential are private to DisPatch's own account wherever the data folder is.

On Windows ``os.chmod(0o600)`` only toggles the read-only bit. Under the user's own profile the
folder is private anyway; on another drive every account on the computer could read the machine API
key, the PIN's hash and the recovery code."""
from __future__ import annotations

import os
import subprocess

import pytest

from app import auth, config, fsperm, image_providers, push


@pytest.fixture
def shared_folder(world, tmp_path):
    """The data folder as on a second drive: whatever is created in it, everyone may read."""
    if os.name == "nt":
        subprocess.run(["icacls", str(tmp_path), "/grant", "*S-1-1-0:(OI)(CI)R"], check=True,
                       capture_output=True, timeout=30)
        probe = tmp_path / "probe.txt"
        probe.write_text("x", encoding="utf-8")
        assert fsperm.others_can_read(probe) is True, "precondition"
    return tmp_path


def test_every_credential_file_is_private(shared_folder):
    auth.set_pin("2468")                                    # security.yaml, RECOVERY-CODE.txt
    auth.set_remember_days(30)
    auth.issue_session(persistent=True)                     # trusted-devices.yaml
    auth.write_setup_token_file()                           # SETUP-TOKEN.txt
    push._load_vapid()                                      # the push signing key
    image_providers.save_config({"provider": "minimax", "api_key": "test-key-000000001"})
    config._write_default_config()
    names = [auth.SECURITY_PATH, auth.RECOVERY_PATH, auth.TRUSTED_PATH, auth.SETUP_TOKEN_PATH,
             push._path(push.VAPID_FILE), image_providers.config_path(), config.CONFIG_PATH]
    for path in names:
        assert path.exists(), path.name
        assert fsperm.others_can_read(path) is False, f"{path.name} can be read by other accounts"


@pytest.mark.skipif(os.name == "nt", reason="the mode bits are the POSIX side of it")
def test_the_chats_and_their_copies_are_private(tmp_path):
    """Made with the system's default mode, every account that may enter the folder could read
    every chat; so could it the snapshots."""
    import asyncio

    from app.database import Database

    async def go():
        db = Database(tmp_path / "chats.db")
        await db.connect()
        try:
            await db.backup_to(tmp_path / "backups" / "chats-20260101-000000.db")
            return {p.name: oct(p.stat().st_mode & 0o777) for p in tmp_path.rglob("chats*") if p.is_file()}
        finally:
            await db.close()

    old = os.umask(0o022)
    try:
        (tmp_path / "chats.db").touch(0o644)               # as an older version made it
        (tmp_path / "chats.db.pre-notice-migration").touch(0o644)
        found = asyncio.run(go())
    finally:
        os.umask(old)
    assert len(found) >= 4, found                          # the database, its -wal, two copies
    assert set(found.values()) == {"0o600"}, found
