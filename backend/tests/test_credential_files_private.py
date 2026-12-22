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
