"""Shared pytest fixtures for the backend test suite."""
from __future__ import annotations

import os

import pytest

# Drive mode warms its speech models in a background thread at app start-up.
# Never in the suite: every TestClient start would load ~1 GB of models when
# DISPATCH_SPEECH_MODELS happens to be set. Tests that want it call
# app.voice.routes.prewarm() themselves.
os.environ.setdefault("DISPATCH_VOICE_PREWARM", "0")

# Importing app.main mounts the installed extensions at IMPORT time, before any
# fixture can redirect config.DATA_DIR: the extension host's crash-loop marker
# (<data>/ext/.booting) must never be written by a test run — with the voice
# add-on installed it would land in the real data directory and count a "failed
# start" there. Tests that exercise the marker turn it on themselves.
os.environ.setdefault("DISPATCH_EXT_BOOT_MARKER", "0")

# Connection keys and secret settings go to a 0600 file under the (per-test) data dir, never to a
# developer's real OS keyring (app/secret_store.py).
os.environ.setdefault("DISPATCH_SECRET_STORE", "file")

# A new Atlas copy opens with guide chats, and an update posts a "What's new" chat: both would add
# threads to every profile a test makes. Off for the suite; tests/test_atlas_guides.py turns them on.
os.environ.setdefault("DISPATCH_ATLAS_GUIDES", "0")
os.environ.setdefault("DISPATCH_RELEASE_NOTES", "0")

# Importing app.main also mounts every TRUSTED data-dir app (tools.yaml `kind: app`) at IMPORT time,
# before any fixture can redirect config.DATA_DIR. On a machine with a real install that mounted the
# operator's own add-on apps into every test: their routes failed the route-table
# policy checks and their bots showed up in the roster. Point the import-time DATA_DIR at an empty
# throwaway directory so the suite sees only the repo's own apps; the per-test fixtures below still
# move DATA_DIR to each test's tmp_path. An explicit DISPATCH_DATA_DIR / LOCAL_CHAT_DATA_DIR wins.
if "DISPATCH_DATA_DIR" not in os.environ and "LOCAL_CHAT_DATA_DIR" not in os.environ:
    import atexit
    import shutil
    import tempfile
    _IMPORT_DATA_DIR = tempfile.mkdtemp(prefix="dispatch-test-import-data-")
    atexit.register(shutil.rmtree, _IMPORT_DATA_DIR, ignore_errors=True)
    os.environ["DISPATCH_DATA_DIR"] = _IMPORT_DATA_DIR
else:
    _IMPORT_DATA_DIR = None

from app import config as config_module
from app import llm_api, openclaw

if _IMPORT_DATA_DIR is not None:
    # config.DATA_DIR is bound now. Undo the export so no test or subprocess inherits it, and
    # keep the import-time chats.db REFUSED, as it was when that path was the real install's:
    # a test that forgets its own Database must fail loudly, not share one run-wide file.
    from app import accounts as _accounts_mod
    _accounts_mod.IMPORT_DB_EXPLICIT = False
    os.environ.pop("DISPATCH_DATA_DIR", None)


def _keep_path(path, basetemp) -> bool:
    """May a test keep ``path`` as it is? Only when it is disposable AND not under the
    import-time data dir above: that one is a single directory the whole run shares
    (in /tmp, so ``is_disposable`` alone would say yes), so every import-time path in
    it is still moved to the test's own tmp dir, exactly as a live-dir path is."""
    from pathlib import Path

    from _tmpguard import is_disposable
    if not is_disposable(path, basetemp):
        return False
    if _IMPORT_DATA_DIR is None:
        return True
    try:
        p, root = Path(path).resolve(), Path(_IMPORT_DATA_DIR).resolve()
    except OSError:
        return False
    return not (p == root or root in p.parents)


# --------------------------------------------------------------------------- #
# No test ever opens the real install's database (fail closed, whole session).
#
# 2026-10-23: a test that entered the app's lifespan without its own Database opened
# main.db - built at import from the REAL data directory - and ran schema statements on the
# live chats.db (the per-test guards below redirect config paths, not an object made at
# import). The app now re-derives that path in the lifespan and refuses a live path under
# pytest (accounts.refuse_live_db_under_pytest); this wraps sqlite3.connect for the whole
# session as well, so any other route to that file (a direct sqlite3.connect, aiosqlite,
# a read-only URI) fails before a byte is read or written.
# --------------------------------------------------------------------------- #

def _sqlite_target(database) -> str | None:
    """The file path a sqlite3.connect() argument names (None: memory / not a file)."""
    if isinstance(database, bytes):
        database = database.decode("utf-8", "replace")
    text = os.fspath(database) if not isinstance(database, str) else database
    if not text or text == ":memory:" or text.startswith("file::memory:"):
        return None
    if text.startswith("file:"):
        from urllib.parse import unquote, urlsplit
        parts = urlsplit(text)
        text = unquote(parts.path or parts.netloc)
        if not text or "mode=memory" in (parts.query or ""):
            return None
    return text


@pytest.fixture(autouse=True, scope="session")
def _never_open_the_live_database():
    import sqlite3

    from app import accounts
    real = sqlite3.connect

    def guarded(database, *args, **kwargs):
        target = _sqlite_target(database)
        if target is not None and accounts.is_live_db_path(target):
            raise RuntimeError(
                f"test tried to open {target}: that is the real install's data "
                f"({accounts.LIVE_DATA_DIR} / {accounts.IMPORT_DB_PATH}). Use a scratch directory.")
        return real(database, *args, **kwargs)

    sqlite3.connect = guarded
    try:
        yield guarded
    finally:
        sqlite3.connect = real


@pytest.fixture
def monkeypatch_root(tmp_path):
    """A fresh synthetic OpenClaw agents-dir root, restored after the test.

    test_recovery.py's own tests point `openclaw.OPENCLAW_AGENTS_DIR` at the
    Path this fixture yields; matches the ad-hoc root the file's standalone
    runner used to build by hand.
    """
    root = tmp_path / "agents"
    root.mkdir(parents=True)
    orig = openclaw.OPENCLAW_AGENTS_DIR
    yield root
    openclaw.OPENCLAW_AGENTS_DIR = orig


# --------------------------------------------------------------------------- #
# The roster the tests assert against.
#
# These used to be config.DEFAULT_BOTS, which meant every access-control test
# silently depended on the roster the product happens to SHIP — so changing the
# starter bots (as the open-source build did, from a personal seven-bot roster
# to two generic ones) turned 33 unrelated tests red for no behavioural reason.
#
# The suite needs a specific SHAPE, not specific defaults: several safe bots,
# several non-safe ones, mixed-case ids (the session-key lowercasing bug lives
# there), and exactly one bot with reactions enabled. That shape is declared
# here and written into each test's throwaway config.yaml, so the product is
# free to ship whatever starter roster it likes.
# --------------------------------------------------------------------------- #

TEST_BOTS: list[dict] = [
    # `avatar` is set even though the product now ships none: the Safe-Mode
    # gate allow-lists safe bots' avatar FILENAMES, so a roster without them
    # would make that allowlist empty and the gate untestable.
    {"id": "alpha",   "name": "Alpha",   "avatar": "alpha.svg", "emoji": "✨",
     "order": 0, "safe": True},
    {"id": "beta",    "name": "Beta",    "avatar": "beta.svg",  "emoji": "🔷",
     "order": 1, "safe": True},
    # Deliberately capitalised: ids are lowercased on the agent-session path,
    # and more than one bug has hidden in that mismatch.
    {"id": "Atlas", "name": "Atlas", "avatar": "Atlas.svg", "emoji": "🟢",
     "order": 2, "safe": True, "color": "#a01818"},
    # The only bot with reactions on — several tests assert that exclusivity.
    {"id": "main",    "name": "Nova",    "avatar": "nova.png",  "emoji": "⚡",
     "order": 3, "safe": False, "reactions": True},
    {"id": "Scout",    "name": "Scout",    "avatar": "Scout.svg",  "emoji": "🔧",
     "order": 4, "safe": False},
    {"id": "AI_Sage", "name": "Sage", "avatar": "AI_Sage.svg", "emoji": "🧠",
     "order": 5, "safe": False},
    {"id": "AI_Swift", "name": "Swift",  "avatar": "AI_Swift.svg", "emoji": "⚡",
     "order": 6, "safe": False},
]

SAFE_BOT_IDS = {b["id"] for b in TEST_BOTS if b["safe"]}


@pytest.fixture(autouse=True)
def _test_roster():
    """Give every test the roster above instead of the one the product ships.

    Autouse, and on its OWN MonkeyPatch instance, for two reasons:

    * Autouse means no fixture has to remember to ask for it — the roster is a
      property of the suite, not of individual tests.
    * A private MonkeyPatch because at least one test calls
      `monkeypatch.undo()` mid-body to drop its own patch. `undo()` reverts
      *everything* on that instance, so sharing the test's monkeypatch would
      silently restore the shipped roster half way through and fail the second
      half of the test with a confusing error.

    Patches `DEFAULT_BOTS` rather than writing each test's config.yaml by hand:
    every suite points DATA_DIR at a fresh tmp dir, so `load_bots()` MATERIALISES
    config.yaml from the shipped roster on first use — patching the roster is
    therefore the whole job, and each test still gets a real config.yaml it can
    edit through the Bot Manager routes.

    (It used to be load-bearing for a second reason: `load_bots()` merged
    DEFAULT_BOTS into whatever the file said, so a shipped bot a test never
    asked for reappeared in its roster — and, if flagged safe, in every
    Safe-Mode assertion. That merge is gone; the file is now the whole roster
    once it exists. See test_reactions.py's roster section.)
    """
    from app.config import Bot
    mp = pytest.MonkeyPatch()
    mp.setattr(config_module, "DEFAULT_BOTS", [Bot(**b) for b in TEST_BOTS])
    config_module._invalidate_bots_cache()
    yield
    mp.undo()
    config_module._invalidate_bots_cache()

from app import profiles_service as _ps_for_claim  # noqa: E402  (after the env set-up above)

_real_adopt_agent_bots = _ps_for_claim.adopt_agent_bots
REAL_CLAIM = {"test_copies_engine", "test_access_42", "test_characters_manage", "test_fixbe_42", "test_claim_adopts_agents"}


@pytest.fixture(autouse=True)
def _pools_may_draw():
    """A server that went down in an earlier test told the pools to start no more pictures; in one process that stays."""
    from app import pool_pictures
    pool_pictures.start_tools()


@pytest.fixture(autouse=True)
def _claim_leaves_test_roster_household(request):
    """The 4.0-shaped test roster's agent bots stay household on a claim, so the access suites
    can share them with Members. R1 itself (a claim makes every agent bot the Owner's) is covered
    by tests/test_claim_adopts_agents.py through the ``adopt_on_claim`` fixture. The 4.2 access
    suites (``REAL_CLAIM``) run with the production claim."""
    from app import profiles_service
    if request.module.__name__.split(".")[-1] in REAL_CLAIM:
        yield
        return
    mp = pytest.MonkeyPatch()
    mp.setattr(profiles_service, "adopt_agent_bots", lambda admin_id: [])
    yield
    mp.undo()


@pytest.fixture
def adopt_on_claim(monkeypatch):
    """Undo the autouse stub above: the claim adopts agent bots, as production does."""
    from app import profiles_service
    monkeypatch.setattr(profiles_service, "adopt_agent_bots", _real_adopt_agent_bots)


# --------------------------------------------------------------------------- #
# Making the suite fast enough to actually run
#
# Two things dominated the runtime, both measured, neither of them testing
# anything:
#
#   1. Pillow re-rendered the same eleven 640x640 starter reaction cards on
#      EVERY TestClient startup — 395 calls, 3,740 identical PNGs, 271s of a
#      309s run (88%). config derives REACTIONS_BUILTIN_DIR from the current
#      DATA_DIR, every suite monkeypatches DATA_DIR to a fresh tmp_path, and
#      the app's lifespan seeds the pack into it.
#   2. PBKDF2 at its production 200,000 iterations ran 414 times (19.4s, 44%
#      of what remained). That is the KDF doing its job; a test asserting the
#      job is slow is a test asserting nothing.
#
# Both are fixed here rather than in app code, so what the tests OBSERVE is
# unchanged: the same eleven cards exist, the same reactions.yaml is written,
# hashing and verification stay symmetric.
# --------------------------------------------------------------------------- #

@pytest.fixture(scope="session")
def _starter_cards(tmp_path_factory):
    """Render the starter pack ONCE per session and hand back the directory."""
    from app import config as _config
    from app import reactions as _reactions

    cache = tmp_path_factory.mktemp("starter-cards")
    orig = _config.DATA_DIR
    try:
        _config.DATA_DIR = cache
        _reactions.seed_starter_pack()
        built = _config.REACTIONS_BUILTIN_DIR
        return list(built.glob("*.png")) if built.is_dir() else []
    finally:
        _config.DATA_DIR = orig


@pytest.fixture(autouse=True)
def _reuse_starter_cards(_starter_cards, monkeypatch):
    """Drop the pre-rendered cards into place before any TestClient starts.

    seed_starter_pack() skips a card whose file already exists, so it becomes a
    near no-op that still writes reactions.yaml — the state tests assert on.

    copyfile, NOT a hardlink: a test that overwrites a builtin card in place
    would corrupt the shared cache for every test after it.
    """
    import shutil

    from app import config as _config
    from app import reactions as _reactions

    if not _starter_cards:
        yield
        return

    real_seed = _reactions.seed_starter_pack

    def seed_from_cache(*a, **kw):
        try:
            dest = _config.REACTIONS_BUILTIN_DIR
            dest.mkdir(parents=True, exist_ok=True)
            for src in _starter_cards:
                target = dest / src.name
                if not target.exists():
                    shutil.copyfile(src, target)
        except OSError:
            pass          # fall through: the real seeder still runs below
        return real_seed(*a, **kw)

    monkeypatch.setattr(_reactions, "seed_starter_pack", seed_from_cache)
    yield


@pytest.fixture(autouse=True)
def _w5_stores_start_empty(monkeypatch):
    """Per-test isolation for the 3.0 settings / connections / secret / plugin-approval stores:
    their schema-ready sets and caches are keyed by data directory, and the plugin settings
    registry is process-wide. Backups use a cheap scrypt so a round trip takes milliseconds."""
    from app import backups, connections, secret_store, settings_store, tool_manifests

    def clear():
        settings_store.reset_for_tests()
        connections.reset_for_tests()
        secret_store.reset_for_tests()
        tool_manifests.reset_for_tests()
    clear()
    monkeypatch.setattr(backups, "SCRYPT_N", 2 ** 10)
    yield
    clear()


@pytest.fixture(autouse=True)
def _cheap_kdf(monkeypatch):
    """Drop the PIN KDF to a token cost for tests.

    Both the module constant AND the dataclass field default have to move: the
    default is bound at class-creation time, so patching the constant alone
    changes nothing (measured: zero improvement).

    The SHIPPED default is asserted separately at full strength — see
    test_auth_gate.py::test_shipped_kdf_cost_is_not_weakened.
    """
    from app import auth as _auth

    monkeypatch.setattr(_auth, "PBKDF2_ITERATIONS", 1_000)
    monkeypatch.setattr(_auth.SecurityConfig.__dataclass_fields__["iterations"],
                        "default", 1_000)
    yield

@pytest.fixture(autouse=True)
def _accounts_and_auth_state(tmp_path, tmp_path_factory, monkeypatch):
    """Per-test isolation for the 3.0 account layer.

    * argon2id at a token cost (the shipped cost is asserted in test_accounts.py);
    * security.yaml / RECOVERY-CODE.txt / trusted-devices.yaml follow the test's tmp
      dir unless the test chose its own - they are bound at import time, so without
      this a test that set a PIN wrote the REAL install's security file;
    * the profile cache, the throttle buckets, the setup token and the per-profile
      time counters start empty;
    * ``DISPATCH_ALLOW_OPEN_INSTALL=1``: most of the suite exercises the product with
      no owner created, from a TestClient whose peer is not loopback. That is the 2.x
      "open until a PIN is set" behaviour, which 3.0 keeps only behind this switch
      (test_open_install.py turns it off to test the secure default).
    """
    from _tmpguard import is_disposable

    from app import accounts, auth

    monkeypatch.setenv("DISPATCH_ARGON2_MEMORY_KIB", "8")
    monkeypatch.setenv("DISPATCH_ARGON2_PASSES", "1")
    monkeypatch.setenv("DISPATCH_ALLOW_OPEN_INSTALL", "1")
    # 4.3 (#7): a fresh install starts with machine_loopback_trust false; most of the suite
    # drives on-box machine callers on an install it just claimed (the 2.x-upgrade posture).
    # tests/test_i43_*.py set it back to the shipped False.
    monkeypatch.setattr(auth, "FRESH_INSTALL_LOOPBACK_TRUST", True)
    base = tmp_path / "data"
    base.mkdir(parents=True, exist_ok=True)
    for name, fname in (("SECURITY_PATH", "security.yaml"), ("RECOVERY_PATH", "RECOVERY-CODE.txt"),
                        ("TRUSTED_PATH", "trusted-devices.yaml"),
                        ("SETUP_TOKEN_PATH", "SETUP-TOKEN.txt")):
        if not _keep_path(getattr(auth, name), tmp_path_factory.getbasetemp()):
            monkeypatch.setattr(auth, name, base / fname)
    accounts.reset_for_tests()
    auth._cache = None
    auth._trusted = None
    auth._trusted_sig = None
    auth._sessions.clear()
    auth._buckets.clear()
    auth._fail_count = 0
    auth._fail_until = 0.0
    auth._setup_token = None
    yield
    accounts.reset_for_tests()


# --------------------------------------------------------------------------- #
# Tests must never touch a real directory.
#
# config.DATA_DIR is XDG-derived (~/.local/share/local-chat), so a test that
# forgets to monkeypatch it writes into THE LIVE INSTALL. That is not
# hypothetical: ten tests in test_avatar_snapshots.py had no fixture, and their
# fixture bytes -- a file containing literally b"KEEP-ME" -- ended up in the
# family app's data directory, while _write_avatar dropped a 40-byte
# "main-face.png" over the bot's real face.
#
# Nothing caught it, because a test writing to the wrong place still PASSES.
# Worse, test_prune_keeps_referenced_and_drops_orphans calls prune() with a
# keep-set of ONE, so pointed at the live store it deletes every snapshot the
# family's 163 threads reference -- and still reports green.
#
# This fixture is the thing that catches it. The rule it applies lives in
# tests/_tmpguard.py, tested directly by tests/test_tmp_guard.py, because the
# rule itself is what failed the first time: it inferred a "temp root" from the
# basetemp string and mistook all of /var -- and therefore /var/home/<user> --
# for scratch space. See that module for the full account.
# --------------------------------------------------------------------------- #

@pytest.fixture(autouse=True)
def _no_writes_outside_tmp(tmp_path, tmp_path_factory, monkeypatch):
    from pathlib import Path

    from _tmpguard import is_disposable

    from app import config as _config

    # Ask pytest where its scratch space actually is rather than deriving it
    # from a path: an inferred root is what broke last time.
    basetemp = tmp_path_factory.getbasetemp()

    # Default every test into an isolated directory. A test that wants its own
    # still monkeypatches DATA_DIR itself; this only decides where an
    # UNCONFIGURED test lands, and "somewhere disposable" beats "the family's
    # chat history".
    if not _keep_path(_config.DATA_DIR, basetemp):
        monkeypatch.setattr(_config, "DATA_DIR", tmp_path / "data")
    if not _keep_path(_config.AVATAR_DIR, basetemp):
        monkeypatch.setattr(_config, "AVATAR_DIR", tmp_path / "avatars")
    # CONFIG_PATH is computed from DATA_DIR at IMPORT time, so moving DATA_DIR
    # alone leaves it on the live config.yaml: a test whose own fixture forgot
    # it (turn_env-style) and called config.upsert_bot() rewrote the family
    # app's bot roster (2026-10-12: the live advisor block was replaced by a
    # test fixture's). Follow DATA_DIR unless the test already chose a path.
    if not _keep_path(_config.CONFIG_PATH, basetemp):
        monkeypatch.setattr(_config, "CONFIG_PATH", _config.DATA_DIR / "config.yaml")
        _config._invalidate_bots_cache()
    # Same import-time binding for the blob stores and the backup dir. Left on
    # the live store, a test that patched only BACKUP_DIR and called
    # _make_backup() rsynced the family's 2.4 GB media dir into tmp on every
    # run (2026-10-13: two runs filled the tmpfs quota and took the OpenClaw
    # gateway's SQLite worker down with it).
    for name, sub in (("MEDIA_DIR", "media"), ("FILES_DIR", "files"),
                      ("BACKUP_DIR", "backups")):
        if not _keep_path(getattr(_config, name), basetemp):
            monkeypatch.setattr(_config, name, _config.DATA_DIR / sub)
    (tmp_path / "data").mkdir(parents=True, exist_ok=True)
    (tmp_path / "avatars").mkdir(parents=True, exist_ok=True)

    # Belt and braces, and the part that would have turned a silent disaster
    # into a red test: having redirected, PROVE both paths are disposable. If
    # the rule above is ever wrong again, every test errors here instead of
    # quietly editing the live install.
    for label, value in (("DATA_DIR", _config.DATA_DIR),
                         ("AVATAR_DIR", _config.AVATAR_DIR),
                         ("CONFIG_PATH", _config.CONFIG_PATH)):
        assert is_disposable(value, basetemp), (
            f"config.{label} points at {value}, which is not inside pytest's "
            f"scratch space ({basetemp}). Refusing to run: a test writing "
            f"there would edit a real installation.")

    # The advisor's hooks are bound at app.main IMPORT time with
    # data_dir=config.DATA_DIR -- a snapshot of the REAL directory, taken
    # before this fixture could redirect anything. advisor.ledger() and
    # advisor.index_for() derive advisor.db / knowledge-<tag>.db from that
    # snapshot, so a test that forgot to bind its own hooks wrote ledger rows
    # into the live advisor.db and left a stray knowledge-<tag>.db behind on
    # every run (48 rows and 37 files before this guard existed). Point the
    # bound hooks at this test's data dir and drop the cached ledger/indexes.
    from app import advisor as _advisor
    from app import knowledge as _knowledge
    if _advisor._hooks is not None and not _keep_path(_advisor._hooks.data_dir,
                                                         basetemp):
        monkeypatch.setattr(_advisor._hooks, "data_dir", _config.DATA_DIR)
    if _advisor._ledger is not None and not _keep_path(_advisor._ledger.path,
                                                          basetemp):
        monkeypatch.setattr(_advisor, "_ledger", None)
    for key, idx in list(_advisor._indexes.items()):
        if not _keep_path(idx.db_path, basetemp):
            _advisor._indexes.pop(key, None)

    # ...and fail LOUDLY if anything still opens an advisor ledger or a
    # knowledge index outside scratch space, whatever path it took to get there.
    def _guarded(cls, label):
        real_init = cls.__init__

        def init(self, *a, **kw):
            real_init(self, *a, **kw)
            path = getattr(self, "path", None) or getattr(self, "db_path", None)
            assert path is None or is_disposable(Path(path), basetemp), (
                f"{label} opened at {path}, outside pytest's scratch space "
                f"({basetemp}). Bind the advisor to tmp hooks in this test.")
        monkeypatch.setattr(cls, "__init__", init)

    _guarded(_advisor.Ledger, "advisor.Ledger")
    _guarded(_knowledge.KnowledgeIndex, "knowledge.KnowledgeIndex")

    # The media-origins ledger caches in-process and is keyed off DATA_DIR,
    # which this fixture (and most suites) just moved -- drop the cache so one
    # test's origins can never answer another test's dedup question.
    from app import main as _main
    _main._media_origins_reset()
    yield
    _main._media_origins_reset()


@pytest.fixture(autouse=True)
def _pin_the_autopilot_clock(monkeypatch):
    """Stop the suite's result depending on what time it is.

    Reaction autopilot fires a mood on a bot's reply unless it is night
    (`_AUTOPILOT_NIGHT_HOURS`), so any test that asserts on how many rows a
    turn persists passes between midnight and 07:00 and fails the rest of the
    day — three tests in test_media_dedup.py did exactly that, and which run
    you happened to do decided whether the suite was green.

    A test suite whose answer changes with the clock is not reporting anything.
    Default everything to a night hour (autopilot off, one row per reply);
    test_reaction_autopilot.py pins its own hour per case, which still wins
    because a test's own monkeypatch is applied after this fixture.
    """
    from app import main as _main
    monkeypatch.setattr(_main, "_autopilot_now_hour", lambda: 3)


@pytest.fixture(autouse=True)
def _no_hard_exit_on_failed_startup(monkeypatch):
    """A failed lifespan in a test is an assertion, never a process to kill.

    Production arms a daemon timer that os._exit(3)s a failed startup which
    did not exit on its own (see main._arm_failed_startup_exit). Inside
    pytest that timer would take the whole run down five seconds later.
    tests/test_startup_failure.py exercises the real backstop in a subprocess.
    """
    from app import main as _main
    monkeypatch.setattr(_main, "_HARD_EXIT_ON_FAILED_STARTUP", False,
                        raising=False)


@pytest.fixture(autouse=True)
def _image_guard_on(monkeypatch):
    """The suite tests the guard's rules, so it runs with the flag on.

    app/image_guard.py ships with PROMPT_GUARD = "Off" (off refuses nothing);
    the allow/deny tables in tests/test_image_guard.py, tests/test_imagestudio_
    civitai.py and apps/imagestudio/tests/test_imagestudio_guard.py exercise
    the rules, not the switch. Flipping the flag here keeps them meaningful;
    the off state is tested on its own in test_image_guard.py, whose own
    monkeypatch is applied after this fixture and therefore wins.
    """
    from app import image_guard
    monkeypatch.setattr(image_guard, "PROMPT_GUARD", "On")


@pytest.fixture(autouse=True)
def _fresh_ws_manager():
    """Each test starts with an empty WebSocket manager.

    `main.manager` is a process-wide singleton. TestClient-based WS tests leave
    sockets in `_conns` (bound to a finished portal loop) and an `asyncio.Lock`
    that was contended on that loop, and three suites replace
    `manager.broadcast` for good, so a later test's broadcast stalled or
    dropped frames: tests/test_ws_profile_visibility.py passed alone and failed
    after tests/test_m*..test_o* (review item N-22). Observers are kept: the
    extension host registers its own at import time.
    """
    import asyncio

    from app import main as _main
    mgr = _main.manager

    def _reset() -> None:
        # test_mirror / test_media_dedup / test_recovery stub the singleton with
        # `main.manager.broadcast = _noop` and never undo it; every later test
        # then broadcast into the void (the real cause of N-22). Drop any
        # instance-level override so the class method is back.
        mgr.__dict__.pop("broadcast", None)
        mgr.__dict__.pop("broadcast_where", None)
        # A test may have monkeypatched these to something else on purpose
        # (test_dashboard swaps _conns for a string); its own monkeypatch undo
        # restores the real one, so only touch real containers here.
        if isinstance(getattr(mgr, "_conns", None), dict):
            mgr._conns.clear()
        if isinstance(getattr(mgr, "_lock", None), asyncio.Lock):
            mgr._lock = asyncio.Lock()

    _reset()
    yield
    _reset()


#: Ports common local services use by default. A test must never reach one: a wizard or connection
#: discovery that is not stubbed would probe a real service on 1234.
LIVE_SERVICE_PORTS = frozenset({1234, 1235, 1236, 7865, 8080, 8288, 8700, 8765})


@pytest.fixture(autouse=True)
def _never_reach_live_service_ports(monkeypatch):
    """Refuse (as a closed port would) any socket connect to a live service's fixed port.

    Tests that need a server start one on an ephemeral port; everything else that reaches for
    1234/8080/... is a test that forgot its stub, and must fail as 'connection refused' instead
    of talking to the real thing.
    """
    import socket

    real_connect, real_connect_ex = socket.socket.connect, socket.socket.connect_ex

    def _blocked(address) -> bool:
        return (isinstance(address, tuple) and len(address) >= 2
                and isinstance(address[1], int) and address[1] in LIVE_SERVICE_PORTS)

    def connect(self, address):
        if _blocked(address):
            raise ConnectionRefusedError(111, f"tests never connect to live service port {address[1]}")
        return real_connect(self, address)

    def connect_ex(self, address):
        if _blocked(address):
            return 111
        return real_connect_ex(self, address)

    monkeypatch.setattr(socket.socket, "connect", connect)
    monkeypatch.setattr(socket.socket, "connect_ex", connect_ex)


@pytest.fixture(autouse=True)
def _no_real_systemctl(monkeypatch):
    """The suite never talks to a real systemd.

    `harness.unit_state` shells out to `systemctl --user show`. A bare
    container has no systemctl and a CI runner has one but no user session bus,
    so the call failed ("failed to launch systemctl") or returned noise
    depending on the machine. Answer systemctl as "no such unit" everywhere;
    every other argv (the fake dsh the harness tests launch) is untouched, and a
    test that wants specific unit state still patches `harness._run` itself.
    """
    from app import harness

    real = harness._run

    async def run(argv, timeout=harness._OP_TIMEOUT):
        if argv and os.path.basename(str(argv[0])) == "systemctl":
            return 4, "", "Unit could not be found (stubbed by the test suite)"
        return await real(argv, timeout)

    monkeypatch.setattr(harness, "_run", run)


# --------------------------------------------------------------------------- #
# A fully wired app with accounts, for the 3.0 access-control suites.
# --------------------------------------------------------------------------- #

class World:
    """An isolated app + a factory for clients with chosen peer addresses, and the
    handful of helpers every access-control test wants."""

    LOOPBACK = ("127.0.0.1", 50000)
    LAN = ("203.0.113.50", 50001)

    def __init__(self, tmp_path, main_module, db):
        self.tmp = tmp_path
        self.main = main_module
        self.db = db
        self._clients: list = []

    def client(self, addr=None, *, origin: bool = True):
        from fastapi.testclient import TestClient
        c = TestClient(self.main.app, client=addr or self.LOOPBACK)
        c.__enter__()
        self._clients.append(c)
        if origin:
            # What our own page sends on a state-changing fetch: the Host the client
            # talks to and a matching Origin.
            c.headers.update({"Origin": "http://testserver"})
        return c

    def create_owner(self, client=None, *, name="Olive", password="owner-pass1", pin="2468"):
        c = client or self.client()
        r = c.post("/api/auth/setup", json={"name": name, "password": password, "new_pin": pin})
        assert r.status_code == 200, r.text
        return c

    def settle(self) -> None:
        """Wait for the server's copies sync. A new profile (create_owner too) asks for one, and it runs
        on the server's own thread after the request was answered: a test that then changes config.yaml
        or the kit notes under it races it."""
        from app import kits

        async def idle() -> None:
            # Runs on the server's loop, so after the callback request_sync() queued there.
            while (task := kits._server.get("task")) is not None and not task.done():
                await task
        self._clients[-1].portal.call(idle)

    def person(self, owner_client, name, role, *, pin=None, password=None, **extra):
        body = {"name": name, "role": role, **extra}
        if pin:
            body["pin"] = pin
        if password:
            body["password"] = password
        r = owner_client.post("/api/people", json=body)
        assert r.status_code == 201, r.text
        return r.json()

    def login(self, client, *, profile_id=None, name=None, pin=None, password=None):
        body = {k: v for k, v in {"profile_id": profile_id, "name": name, "pin": pin, "password": password}.items() if v}
        return client.post("/api/auth/login", json=body)

    def close(self):
        for c in self._clients:
            c.__exit__(None, None, None)


@pytest.fixture(autouse=True)
def _health_flags_stay_in_their_test():
    """What main remembers for /api/health (the last backup, the file sweep, the database check) lives in
    the module. The backup loop's first pass comes 60 s after a start, so on a busy machine one slow test
    could leave a failed backup behind, and /api/health said "degraded" in whichever test looked next."""
    import sys
    names = ("_last_backup_ok", "_last_backup_at", "_last_good_backup", "_file_sweep_skipped", "_db_integrity_ok")
    main = sys.modules.get("app.main")
    before = {n: getattr(main, n, None) for n in names}          # None: their value at import
    yield
    main = sys.modules.get("app.main")
    for n, v in before.items():
        if main is not None:
            setattr(main, n, v)


@pytest.fixture
def world(tmp_path, monkeypatch):
    import asyncio

    from app import auth, config, main
    from app.database import Database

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
    monkeypatch.setattr(auth, "TRUSTED_PATH", tmp_path / "trusted-devices.yaml")
    monkeypatch.setattr(auth, "SETUP_TOKEN_PATH", tmp_path / "SETUP-TOKEN.txt")
    config._invalidate_bots_cache()
    from app import accounts
    accounts.reset_for_tests()
    temp_db = Database(tmp_path / "chats.db")
    monkeypatch.setattr(main, "db", temp_db)
    main._ACK_SEEN.clear()
    main._delivered.clear()
    main._thread_bot.clear()
    w = World(tmp_path, main, temp_db)
    yield w
    w.close()
    asyncio.run(temp_db.close())


def _stop_leaked_aiosqlite_workers() -> int:
    """Stop the worker threads of aiosqlite connections some test opened and never closed.

    aiosqlite 0.22 runs each connection on a NON-daemon thread, so one leaked connection keeps the
    interpreter alive after pytest prints its summary: CI jobs finished their 3700 tests in nine
    minutes and then sat until the job timeout (2026-10-19, also main's own run). Closing them at
    the end is harmless (the process is over) and makes the exit prompt; a test that wants its
    connection closed earlier should still close it."""
    import gc

    try:
        import aiosqlite
        from aiosqlite import core
    except ImportError:                                    # pragma: no cover
        return 0
    stopped = 0
    for obj in gc.get_objects():
        if not isinstance(obj, aiosqlite.Connection) or not obj._running:
            continue

        def close_and_stop(c=obj):
            if c._connection is not None:
                c._connection.close()
                c._connection = None
            return core._STOP_RUNNING_SENTINEL
        obj._running = False
        obj._tx.put_nowait((None, close_and_stop))
        stopped += 1
    return stopped


def pytest_unconfigure(config):
    """Make sure nothing keeps the interpreter open after the summary, and say so if it did."""
    import sys
    import threading
    import traceback

    n = _stop_leaked_aiosqlite_workers()
    if n:
        print(f"\n[exit-hang] closed {n} aiosqlite connection(s) that tests left open", file=sys.stderr)
    for t in threading.enumerate():
        if t is threading.main_thread() or t.daemon:
            continue
        t.join(timeout=5)
        if t.is_alive():
            print(f"\n[exit-hang] non-daemon thread still alive: {t.name!r}", file=sys.stderr)
            f = sys._current_frames().get(t.ident)
            if f is not None:
                print("".join(traceback.format_stack(f)[-6:]), file=sys.stderr)
    sys.stderr.flush()


@pytest.fixture(autouse=True)
def _nobody_is_using_a_model():
    """llm_api remembers the models people's turns used for half an hour; one test's chat must
    not decide what another test's picture refill may unload."""
    llm_api._person_models.clear()
    yield
