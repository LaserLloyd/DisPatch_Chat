"""Where the pictures of reaction sets and avatar sets come from.

Both pools (``reactions`` per-bot mood shelves, ``avatar_pool`` portrait pairs) make every
picture through :func:`make`. It has two branches:

``tool``     the picture tool on the DisPatch computer (``DISPATCH_IMAGE_CLI``): the fixed-argv
             command line the pools have always run, moved here unchanged. The VRAM guard
             (``pool_guard.free_vram_before_mint``) belongs to this branch only; the refill rounds
             run it once per round when their source resolves to the tool.
a service    the image server (``server``) or a picture service of ``image_providers``
             (MiniMax, OpenAI, xAI Grok, a custom host), through the same chain Image Studio's
             Generate uses: the payer's access (``image_access``), ``image_providers.resolve``
             with ``studio=False`` (so Civitai can never be reached), an ``image_jobs.ImageSpec``
             (so the prompt guard applies), ``image_spend.reserve`` against the payer and the
             household BEFORE the request, then the request, then commit (or release when the
             provider refused the request itself).

WHO PAYS
--------
:func:`payer_for`: the profile that owns the bot (a personal character or a linked copy:
``owner_profile``); a household bot, a template or an unowned bot: the protected Admin (the
Owner). The background loop has no caller, so access is checked on that profile
(``allows_profile``); a route with a caller checks the caller as well.

MONEY
-----
:func:`needs_confirm` is the one rule for anything that may bill: every picture service a pool
can name, priced or not (a custom host is an address someone typed: it may bill and DisPatch
cannot price it). The spending ledger stays keyed on what can be priced (:func:`counted`).

* ``auto`` is the picture tool when it is set up, else the image server, else nothing. It never
  resolves to a service or an address that may bill.
* A source that needs confirmation fills a shelf only when a person confirmed THAT source
  (``confirm_paid`` carries the source id; a refill round pins its source once).
* In the background such a source only replaces pictures that were used while it was the
  pool's resolved source, since its last run. Each pool records which resolved source its
  counters belong to (:func:`ledger_key`); counters kept under another source are discarded
  the moment the resolved source changes, in either direction, and no fresh pictures are added.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from . import (
    accounts,
    config,
    image_access,
    image_jobs,
    image_providers,
    image_spend,
    ownership,
    policy,
    pool_guard,
    settings_store,
)

log = logging.getLogger("local-chat.pool_pictures")

HOUSEHOLD_KEY = "connections.image_pool_source"
AUTO, TOOL, SERVER = "auto", "tool", "server"
#: The picture services a pool may name: the presets that may be the saved default (Civitai is
#: Image Studio only and is never here).
SERVICES: tuple[str, ...] = tuple(p.id for p in image_providers.DEFAULT_PRESETS)
SOURCES: tuple[str, ...] = (AUTO, TOOL, SERVER, *SERVICES)

#: How long a render on the image server may take before a pool gives up on it.
SERVER_WAIT_S = 300.0
SERVER_POLL_S = 3.0
#: Test seam: builds the image server client (url) -> image_jobs.ImageServer.
server_factory: Any = None

_LABELS_FALLBACK = {AUTO: "Automatic", TOOL: "The picture tool on the DisPatch computer",
                    SERVER: "The image server"}


class PoolPictureError(Exception):
    """A picture that could not be made. ``message`` is a plain sentence for the pool's
    ``last_error`` and the Details card; ``code`` is the error catalog code; ``status`` the HTTP
    status a route answers with; ``rig`` marks a picture-tool failure (the refill round stops)."""

    def __init__(self, message: str, code: str = "pool_picture_failed", *, status: int = 502,
                 rig: bool = False) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status
        self.rig = rig


# --------------------------------------------------------------------------- #
# Sources
# --------------------------------------------------------------------------- #


def check_source(value: Any) -> str:
    """A pool's ``source`` as stored: "" (follow the household) or one of :data:`SOURCES`.
    Raises ValueError for anything else (Civitai included)."""
    v = str(value or "").strip().lower()
    if v and v not in SOURCES:
        raise ValueError(f"source must be one of: {', '.join(SOURCES)}")
    return v


def clean_source(value: Any) -> str:
    """:func:`check_source` for a hand-edited file: junk reads as "" (follow the household)."""
    try:
        return check_source(value)
    except ValueError:
        return ""


def household_source() -> str:
    """The household setting ``connections.image_pool_source`` (``auto`` when unset or junk)."""
    try:
        v = clean_source(settings_store.get(HOUSEHOLD_KEY))
    except Exception:                                  # an unreadable store: the safe default
        v = ""
    return v or AUTO


def label_of(source: str) -> str:
    from . import settings_schema
    d = settings_schema.get_def(HOUSEHOLD_KEY)
    labels = dict(getattr(d, "choice_labels", None) or {})
    return labels.get(source) or _LABELS_FALLBACK.get(source) or source


def _tool_state() -> str:
    from . import reactions
    return reactions.image_cli_state()


def _service_cfg(source: str) -> dict:
    """The config used for a picture service: the stored one when it is the stored default,
    else the preset's own environment key (and a chat key to the same host, via ``resolve``'s
    shared-key rule). Image Studio's ``_cfg_for`` rule, without its model override."""
    stored = image_providers.load_config()
    preset = image_providers.PRESET_BY_ID[source]
    if image_providers.provider_id(stored) == source:
        return dict(stored)
    return {"provider": source, "api_key_env": preset.key_env}


def _resolved_service(source: str) -> image_providers.Resolved:
    """``image_providers.resolve`` for a pool: never ``studio=True``. Raises ImageJobError."""
    if source not in SERVICES:
        raise image_jobs.ImageJobError("that picture service cannot be used for a set")
    return image_providers.resolve(_service_cfg(source), studio=False)


def _model_of(source: str) -> str:
    if source not in SERVICES:
        return ""
    with contextlib.suppress(image_jobs.ImageJobError):
        return _resolved_service(source).model
    return image_providers.PRESET_BY_ID[source].model


def cost(source: str, n: int = 1) -> image_spend.Cost | None:
    """The estimated cost of ``n`` pictures from ``source``; None when it is not counted."""
    if source not in SERVICES:
        return None
    return image_spend.cost_of(source, _model_of(source), max(1, int(n)))


def counted(source: str) -> bool:
    """Can ``source``'s pictures be priced (``image_spend`` counts them)? The spending ledger
    and estimates key on this; confirmation keys on :func:`needs_confirm`."""
    return cost(source) is not None


def needs_confirm(source: str) -> bool:
    """May ``source`` bill per picture? Every priced service, and the custom host (an address
    someone typed may bill and DisPatch cannot price it): in short, every picture service a pool
    can name. The tool, the image server and "nothing" never do. This is the one predicate the
    confirmation (409 ``paid_confirm_needed``), the "only replace what was used" background rule
    and the ledger discard key on."""
    return counted(source) or source in SERVICES


def ledger_key(source: str) -> str:
    """The name a pool stores next to its counters for the resolved source they were kept
    under ("" -> "none"). A state file without it never matches, so its counters are dropped."""
    return source or "none"


def ready(source: str, *, tool_ready: bool | None = None) -> tuple[bool, str]:
    """(ready, reason): can ``source`` make a picture right now, as far as the set-up goes."""
    if source == TOOL:
        ok = tool_ready if tool_ready is not None else _tool_state() == "ok"
        if ok:
            return True, ""
        if tool_ready is None and _tool_state() == "missing":
            return False, "The picture tool named in Settings cannot be found on the DisPatch computer."
        return False, "The picture tool is not set up on the DisPatch computer."
    if source == SERVER:
        if (config.SETTINGS.image_server_url or "").strip():
            return True, ""
        return False, "The image server is not set up."
    if source in SERVICES:
        try:
            _resolved_service(source)
        except image_jobs.ImageJobError:
            preset = image_providers.PRESET_BY_ID[source]
            if source == "custom":
                return False, "Set up a custom picture service under AI & Connections first."
            return False, f"{preset.label} needs an API key under AI & Connections."
        return True, ""
    if source == AUTO:
        got = resolve_source(AUTO, tool_ready=tool_ready)
        return (True, "") if got else (False, "Choose a picture service to fill this set.")
    return False, "Choose a picture service to fill this set."


def resolve_source(pool_source: str, *, household: str | None = None,
                   tool_ready: bool | None = None) -> str:
    """What a pool's ``source`` means right now: "" follows the household setting
    (``household`` overrides the stored one); ``auto`` becomes ``tool`` when the picture tool is
    set up, else ``server`` when the image server is, else "" (nothing). A named source is
    returned as it is, ready or not.

    ``auto`` NEVER resolves to a service or an address that may bill (:func:`needs_confirm`):
    the order above holds only the house's own sources, and each is checked once more."""
    src = clean_source(pool_source) or clean_source(household) or (
        household_source() if household is None else AUTO)
    if src != AUTO:
        return src
    for cand in (TOOL, SERVER):
        if ready(cand, tool_ready=tool_ready)[0] and not needs_confirm(cand):
            return cand
    return ""


# --------------------------------------------------------------------------- #
# Who pays
# --------------------------------------------------------------------------- #


def payer_for(bot_id: str | None) -> accounts.Profile | None:
    """The profile charged for a bot's pool pictures: its owner (``scope: personal`` with an
    ``owner_profile``, which is also every linked copy of a template), else the protected Admin
    (a household bot, a template, an unknown or unowned bot). None while the install has no
    protected Admin (then nothing that costs or needs access can be made)."""
    b = config.resolve_bot(bot_id) if bot_id else None
    if b is not None and getattr(b, "scope", "household") == "personal" and b.owner_profile:
        p = accounts.get_profile(b.owner_profile)
        if p is not None:
            return p
    pid = ownership.protected_admin_id()
    return accounts.get_profile(pid) if pid else None


def payer_allowed(source: str, payer: accounts.Profile | None) -> tuple[bool, str]:
    """May ``payer`` use ``source``? The tool needs nobody; a service needs the payer's access."""
    if source == TOOL:
        return True, ""
    if payer is None:
        return False, "Nobody can pay for these pictures: this install has no Owner yet."
    if source == SERVER:
        if image_access.allows_server(policy.profile_principal(payer)):
            return True, ""
        return False, f"The profile that pays ({payer.name}) may not use the image server."
    if source in SERVICES:
        preset = image_providers.PRESET_BY_ID[source]
        if image_access.allows_profile(payer, preset.access):
            return True, ""
        return False, f"The profile that pays ({payer.name}) may not use picture services."
    return False, "Choose a picture service to fill this set."


def caller_allowed(source: str, principal) -> bool:
    """May the person at a route use ``source``? Only a service asks (the tool is the
    house's own command). Machines never may (``image_access`` fails them closed)."""
    if source == TOOL or source == "":
        return True
    if source == SERVER:
        return image_access.allows_server(principal)
    preset = image_providers.PRESET_BY_ID.get(source)
    return preset is not None and not preset.studio_only and image_access.allows(principal, preset.access)


def caller_profile(principal) -> accounts.Profile | None:
    """The profile a signed-in person acts as (who pays for what they press: a test picture, a
    one-off Generate). A machine, an open install or nobody: None (a service is then refused)."""
    if principal is None or getattr(principal, "kind", "") != "profile":
        return None
    prof = getattr(principal, "profile", None)
    if prof is not None:
        return prof
    pid = getattr(principal, "profile_id", None)
    if not pid and getattr(principal, "protected", False):
        pid = ownership.protected_admin_id()
    return accounts.get_profile(pid) if pid else None


def limit_reached(source: str, payer: accounts.Profile | None) -> str:
    """A sentence when one more picture from ``source`` would pass a daily limit of the payer or
    the household (nothing is reserved), else ""."""
    c = cost(source)
    if c is None:
        return ""
    owner = payer.id if payer is not None else None
    try:
        use = image_spend.usage_for(owner)
    except Exception:                               # an unreadable ledger is not a refusal here
        return ""
    for kind, rows in (("profile", use.get("lines") or []), ("install", use.get("install") or [])):
        for row in rows:
            if row.get("unit") != c.unit:
                continue
            cap = float(row.get("cap") or 0)
            if cap > 0 and float(row.get("used") or 0) + c.amount > cap + 1e-9:
                who = "for the profile that pays" if kind == "profile" else "for the whole household"
                return (f"Today's limit on {row.get('label')} {who} is reached "
                        f"({row.get('used_text')} of {row.get('cap_text')}). It starts again at midnight.")
    return ""


# --------------------------------------------------------------------------- #
# Making one picture
# --------------------------------------------------------------------------- #


def tool_argv(cli, prompt: str, ratio: str, out_dir: Path, *, priority: int = 3,
              style: str = "", workflow: str = "", negative: str = "") -> list[str]:
    """The picture tool's command line, exactly as the pools have always built it.

    ``priority`` is the rig's band and is always stated: 3 for a shelf refill (nobody waits),
    1 for a picture a person pressed a button for. Style and workflow are clipped to
    60 characters and skipped when they start with a dash; ``--`` ends option parsing, so the
    prompt is a positional and never a flag."""
    argv = [str(cli), "--count", "1", "--priority", str(int(priority))]
    argv += ["--ratio", ratio or "1:1", "--output", str(out_dir)]
    if style and not style.strip().startswith("-"):
        argv += ["--style", style[:60]]
    if workflow and not workflow.strip().startswith("-"):
        argv += ["--workflow", workflow[:60]]
    if negative:
        argv += ["--negative", negative]
    argv += ["--", prompt]
    return argv


def _files_in(result: dict, out_dir: Path) -> list[Path]:
    """The generated files, constrained to the directory we asked for (the caller copies and then
    UNLINKS them, so an answer naming a file elsewhere is ignored and left alone)."""
    out = out_dir.resolve()
    keep: list[Path] = []
    for raw in (result.get("files") or []):
        try:
            f = Path(raw).resolve()
        except (OSError, ValueError, TypeError):
            continue
        if out not in f.parents:
            log.warning("ignoring a generated file outside %s: %s", out, raw)
            continue
        if f.is_file():
            keep.append(f)
    return keep


#: The tool calls running now, and whether the server is stopping. The pools run in worker
#: threads, and Python waits for those before it exits: a round left alone would go on making
#: spare pictures until the service manager kills the process.
_calls: set[subprocess.Popen] = set()
_calls_lock = threading.Lock()
_stopping = False


def stopping() -> bool:
    return _stopping


def start_tools() -> None:
    global _stopping
    _stopping = False


def stop_tools() -> None:
    """The server is going down: end the picture call that runs, and start no other."""
    global _stopping
    with _calls_lock:
        _stopping = True
        for proc in _calls:
            proc.terminate()


def _call(argv: list[str], *, timeout: float) -> subprocess.CompletedProcess:
    """``subprocess.run`` for one tool call that :func:`stop_tools` can end."""
    with _calls_lock:
        if _stopping:
            raise PoolPictureError("DisPatch is stopping", status=503)
        proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        _calls.add(proc)
    try:
        out, err = proc.communicate(timeout=timeout)
    except BaseException:
        proc.kill()
        proc.communicate()
        raise
    finally:
        with _calls_lock:
            _calls.discard(proc)
    if _stopping:
        raise PoolPictureError("DisPatch is stopping", status=503)
    return subprocess.CompletedProcess(argv, proc.returncode, out, err)


def run_tool(argv: list[str], out_dir: Path, *, actor: str = "", note_empty: bool = True,
             tally: bool = True) -> list[Path]:
    """One picture-tool call (fixed argv, never a shell); the files it saved inside ``out_dir``.

    A failure is tallied for the pool guard (``note_refill_failure``) and raised as
    :class:`PoolPictureError` with ``rig=True``. ``note_empty=False`` keeps an "ok, but no
    files" answer out of the tally (the avatar pool's face crop never counted it);
    ``tally=False`` keeps every failure out of it (a test picture is not a refill)."""
    from . import reactions

    def _note(kind: str, detail: str) -> None:
        if tally:
            pool_guard.note_refill_failure(kind, detail, actor=actor)

    try:
        proc = _call(argv, timeout=reactions.IMAGE_CLI_TIMEOUT_S)
    except subprocess.TimeoutExpired as e:
        _note("rig-error", str(e))
        raise PoolPictureError("Image CLI timed out — the host may be cold or busy",
                               status=504, rig=True) from None
    except OSError as e:
        _note("rig-error", str(e))
        raise PoolPictureError(f"Could not run the image CLI: {e}", status=503, rig=True) from None
    try:
        result = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError as e:
        _note("rig-error", str(e))
        detail = (proc.stderr or proc.stdout or "").strip()[:200]
        raise PoolPictureError(f"Image CLI returned no usable result. {detail}".strip(),
                               rig=True) from None
    if not isinstance(result, dict):
        result = {}
    if result.get("status") != "ok":
        _note(pool_guard.classify_cli_failure(str(result.get("message")),
                                              str(result.get("error_code") or "")),
              str(result.get("message"))[:200])
        raise PoolPictureError(f"Image CLI: {result.get('message') or 'generation failed'}"[:300],
                               rig=True)
    files = _files_in(result, out_dir)
    if not files:
        if note_empty:
            _note("no-files", "rig returned ok but no files")
        raise PoolPictureError("Image CLI returned no image", rig=True)
    return files


def _run_async(coro):
    """Run ``coro`` from a pool worker thread. The pools run in ``asyncio.to_thread`` workers,
    which have no event loop of their own, so ``asyncio.run`` here never collides with the
    server's loop (the same bridge ``pool_guard.rig_readiness`` uses). Each call opens and closes
    its own HTTP client inside that loop."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    coro.close()
    raise RuntimeError("pool_pictures.make is blocking: call it from a worker thread")


def _server_client(url: str) -> image_jobs.ImageServer:
    if server_factory is not None:
        return server_factory(url)
    return image_jobs.ImageServer(url, files_url=config.SETTINGS.image_server_files_url,
                                  client_name="dispatch-pools")


async def _server_render(spec: image_jobs.ImageSpec) -> bytes:
    """One render on the image server: submitted ONCE (a second submit is a second render on a
    shared GPU that nothing would ever poll), polled to a deadline, fetched and checked."""
    server = _server_client(config.SETTINGS.image_server_url)
    try:
        with contextlib.suppress(image_jobs.ImageJobError):
            ready_now = await server.readiness()
            if ready_now is not None and ready_now.blocked:
                raise PoolPictureError("The image server cannot start a render right now: "
                                       + (ready_now.detail or ready_now.reason), status=409)
        res = await server.enqueue(spec)
        files_rel = res.files_rel
        deadline = time.monotonic() + SERVER_WAIT_S
        while not files_rel:
            if time.monotonic() >= deadline:
                with contextlib.suppress(Exception):
                    await server.cancel(res.job_id)
                raise PoolPictureError("The image server did not finish the picture in time.", status=504)
            await asyncio.sleep(SERVER_POLL_S)
            poll = await server.poll(res.job_id)
            if poll.files_rel:
                files_rel = poll.files_rel
                break
            if poll.done or poll.error:
                raise PoolPictureError(poll.error or "The image server could not make that picture.")
        blob = await server.fetch(files_rel)
    except image_jobs.ImageJobError as e:
        raise PoolPictureError(e.message) from None
    finally:
        with contextlib.suppress(Exception):
            await server.aclose()
    ok, why = image_jobs.validate_image(blob)
    if not ok:
        raise PoolPictureError(f"The image server sent something that is not a picture ({why}).")
    return blob


def _spec(prompt: str, ratio: str, *, backend: str, workflow: str = "",
          negative: str = "", cap: int | None = None,
          priority: int = 3) -> image_jobs.ImageSpec:
    """The ``ImageSpec`` for a service picture: the prompt guard (``image_guard.check_prompt``)
    runs here. A refusal is a :class:`PoolPictureError` with the guard's own sentence."""
    text = (prompt or "").strip()
    if cap:
        text = text[:cap]
    try:
        return image_jobs.ImageSpec(prompt=text, ratio=(ratio or "1:1"), backend=backend,
                                    workflow=workflow, negative=negative, priority=priority)
    except ValueError as e:                     # ImageGuardError is a ValueError
        raise PoolPictureError(str(getattr(e, "message", "") or e), "pool_picture_refused",
                               status=422) from None


def make(source: str, prompt: str, ratio: str, *, payer: accounts.Profile | None,
         style: str = "", workflow: str = "", negative: str = "",
         cli=None, out_dir: Path | None = None, priority: int = 3,
         actor: str = "", tally: bool = True) -> Path | bytes:
    """One picture from ``source`` (already resolved: ``tool``, ``server`` or a service id).
    BLOCKING: call it from a worker thread.

    ``tool`` returns the saved file (a Path inside ``out_dir``; the caller publishes and unlinks
    it); ``cli`` / ``out_dir`` / ``actor`` / ``tally`` belong to this branch. ``priority`` is the rig's
    band (3 = a refill, 1 = a person pressed the button); the image server gets it too. A service
    returns the picture's bytes. Every refusal raises :class:`PoolPictureError`; a service
    refusal for access or a daily limit is raised BEFORE any request leaves the computer."""
    if source == TOOL:
        from . import reactions
        cli = reactions._IMAGE_CLI if cli is None else cli
        out_dir = out_dir or (config.REACTIONS_DIR / ".generate")
        out_dir.mkdir(parents=True, exist_ok=True)
        argv = tool_argv(cli, prompt, ratio, out_dir, priority=priority, style=style,
                         workflow=workflow, negative=negative)
        files = run_tool(argv, out_dir, actor=actor, tally=tally)
        for extra in files[1:]:
            with contextlib.suppress(OSError):
                extra.unlink(missing_ok=True)
        return files[0]

    if source != SERVER and source not in SERVICES:
        raise PoolPictureError("Choose a picture service to fill this set.", "pool_source_not_ready",
                               status=503)
    ok, why = payer_allowed(source, payer)
    if not ok:
        raise PoolPictureError(why, "pool_source_refused", status=403)

    if source == SERVER:
        is_ready, why = ready(SERVER)
        if not is_ready:
            raise PoolPictureError(why, "pool_source_not_ready", status=503)
        spec = _spec(prompt, ratio, backend="server", workflow=workflow, negative=negative,
                     cap=image_jobs.MAX_PROMPT_CHARS, priority=priority)
        return _run_async(_server_render(spec))

    try:
        res = _resolved_service(source)
    except image_jobs.ImageJobError:
        raise PoolPictureError(ready(source)[1], "pool_source_not_ready", status=503) from None
    spec = _spec(prompt, ratio, backend="api",
                 cap=image_providers.prompt_max(res.preset.shape, res.model))
    try:
        held = image_spend.reserve(payer.id if payer is not None else None,
                                   image_spend.cost_of(res.preset.id, res.model, 1))
    except image_spend.SpendRefused as e:
        raise PoolPictureError(e.message, "pool_spend_limit", status=429) from None
    try:
        blob = _run_async(image_providers.generate(res, spec))
    except image_jobs.ImageJobError as e:
        if held is not None:
            if getattr(e, "unbilled", False):
                held.release()          # the provider refused the request itself: nothing was bought
            else:
                held.commit()           # a timeout or a lost download may already be billed
        raise PoolPictureError(f"{res.preset.label}: {e.message}") from None
    except BaseException:
        if held is not None:
            held.commit()
        raise
    if held is not None:
        held.commit()
    return blob


# --------------------------------------------------------------------------- #
# What the routes read
# --------------------------------------------------------------------------- #


def unit_of(source: str) -> str:
    c = cost(source)
    return c.unit if c is not None else ""


def sources_for(bot_id: str | None) -> dict:
    """The choices for a bot's sets: the household setting, what it resolves to now, who pays,
    and every source with ``ready`` / ``counted`` (priced) / ``may_bill`` (needs a confirm).
    Never a key or a key hint."""
    payer = payer_for(bot_id)
    household = household_source()
    rows = []
    for sid in SOURCES:
        ok, why = ready(sid)
        rows.append({"id": sid, "label": label_of(sid), "counted": counted(sid),
                     "may_bill": needs_confirm(sid), "unit": unit_of(sid), "ready": ok,
                     "reason": why})
    return {"household": household, "resolved": resolve_source("", household=household),
            "payer_name": payer.name if payer is not None else "", "sources": rows}


def estimate(source: str, n: int) -> dict | None:
    """``{amount, unit}`` for ``n`` pictures from a priced source; None when it cannot be priced
    (the tool, the image server, a custom host: see :func:`needs_confirm` for whether it may bill)."""
    if not counted(source):
        return None
    if n <= 0:
        return {"amount": 0, "unit": unit_of(source)}
    c = cost(source, n)
    return {"amount": c.amount, "unit": c.unit}


def verdict(source: str, payer: accounts.Profile | None, *, tool_ready: bool | None = None) -> tuple[bool, str]:
    """(allowed, reason) for a pool whose source resolved to ``source``: set up, the payer's
    access, and a daily limit already reached."""
    if not source:
        return False, "Choose a picture service to fill this set."
    ok, why = ready(source, tool_ready=tool_ready)
    if not ok:
        return False, why
    ok, why = payer_allowed(source, payer)
    if not ok:
        return False, why
    why = limit_reached(source, payer)
    return (False, why) if why else (True, "")
