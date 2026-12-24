"""pool_guard.py — VRAM headroom guard for the reaction/avatar pool refills.

The pools mint images on an image-generation host that may share its GPUs
with an LLM server. When a large model is loaded across those GPUs it leaves
the image backend (the image CLI and the REMOTE rig's ComfyUI behind it, which
needs ~8-20 GB free and selects its GPU at ">= 10.0 GB free") nothing to work
with, and every mint is
refused. A tight refill loop then burns hundreds of rapid silent refusals in
a night, which is the failure this module exists to prevent.

This module gives the refill three things it lacked:

  (a) a VRAM headroom check BEFORE minting, freeing VRAM when short by
      unloading non-pinned, non-active LLM models through the host's
      companion CLI (the same mechanism its idle TTL uses; pinned models and
      models with in-flight requests are never touched);
  (b) a shared refusal tally (deque + consecutive counter) so callers can
      back off exponentially instead of tight-looping refused calls;
  (c) a loud journal alert once consecutive failures pass a threshold,
      plus a 24h counter surfaced on /api/health.

Everything is best-effort and fails OPEN: if the GPU CLI (``DISPATCH_GPU_CLI``)
is missing or the host can't be reached we say "gpu-cli-unavailable" and the
refill proceeds exactly as before — a monitor outage must never stall the
pools. Installs without a shared GPU host never notice this module.

Environment
-----------
``DISPATCH_POOL_FREE_VRAM``
    ``0`` (default) — check headroom but NEVER unload anything. When the mint
    GPU is short the round is simply skipped. This is the right default: the
    host's GPUs are usually shared with somebody's working LLM, and evicting
    their model to make room for a decorative image is not this feature's call.
    ``1`` — allow the guard to unload non-pinned, idle models to make room.
``DISPATCH_MINT_MIN_FREE_GB``
    Free GB required on the mint GPU before a refill round (default
    :data:`MIN_MINT_FREE_GB`).
``DISPATCH_GPU_CLI`` / ``DISPATCH_IMAGE_CLI``
    Explicit paths to the companion CLIs, when they are not on ``PATH``.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import subprocess
import time
from collections import deque
from pathlib import Path

from . import config, image_jobs, llm_api

log = logging.getLogger("pool_guard")

# The remote rig ComfyUI's own GPU-selection threshold
# ("31.4 GB free >= 10.0 needed"), as reported by the image CLI.
MIN_MINT_FREE_GB = 10.0
# Headroom required on the mint GPU once the rig's ComfyUI is ALREADY RUNNING
# and has already chosen that GPU. MIN_MINT_FREE_GB above is a *selection*
# threshold — the free memory ComfyUI insists on before it will adopt a card at
# startup — and applying it to a live backend is a category error: a running
# ComfyUI holds its checkpoint resident on the card it picked, so the very
# weights that make the next render fast are counted as "not free" and the
# refill is blocked by its own warm cache. (Applying the selection threshold
# here refuses every round on a card whose resident checkpoint leaves less free
# memory than the threshold, although the image server is rendering fine.) What a live backend actually needs is working room for
# latents and the VAE decode, which is a fraction of that.
MIN_MINT_WORKING_FREE_GB = 2.0
# Number of consecutive refill failures before we log an ERROR (the alert).
ALERT_AFTER = 3
# Backoff: 300s base (the pool loop's normal poll), doubling, capped at 1h.
_BACKOFF_BASE_S = 300.0
_BACKOFF_CAP_S = 3600.0

_REFILL_FAILURES: deque = deque(maxlen=200)
_consecutive = 0


# --------------------------------------------------------------------------- #
# GPU CLI / image CLI plumbing (subprocess; never raises)
# --------------------------------------------------------------------------- #


def gpu_cli_bin() -> str | None:
    """The optional GPU-host companion CLI. Configured, never guessed: set
    ``DISPATCH_GPU_CLI`` to a binary that answers ``status --json`` (GPU free
    memory + loaded models), ``models settings --json -- <id>`` and
    ``models unload --json -- <id>``. Unset = the VRAM guard is off."""
    return config.env("GPU_CLI") or None


def _image_cli_bin() -> str | None:
    """The image CLI, from ``DISPATCH_IMAGE_CLI`` — a bare name resolved on PATH
    or an absolute path. Never guessed: the guard shells out to whatever this
    names, so a chance PATH match on an unrelated binary would be worse than
    having no guard at all. Unset = the guard simply has no image-host view."""
    name = config.env("IMAGE_CLI")
    if not name:
        return None
    if os.sep in name:
        return name if Path(name).is_file() else None
    return shutil.which(name)


def _run_json(argv: list[str], timeout: float = 15.0) -> dict | None:
    """Run a CLI, parse stdout as JSON. None on any failure (never raises)."""
    if not argv:
        return None
    try:
        proc = subprocess.run(argv, capture_output=True, text=True,
                              timeout=timeout, check=False)
        return json.loads(proc.stdout or "{}")
    except (subprocess.TimeoutExpired, OSError, json.JSONDecodeError) as e:
        log.warning("pool_guard: %s failed: %s", argv[0], e)
        return None


def gpu_status() -> dict | None:
    bin_ = gpu_cli_bin()
    if not bin_:
        log.debug("pool_guard: no GPU CLI configured (DISPATCH_GPU_CLI) — VRAM guard off")
        return None
    return _run_json([bin_, "status", "--json"])


def _host_restarts_backend(status: dict | None) -> bool:
    """True when the image host stops its renderer when idle and starts it
    again on the next request.

    the image server unloads ComfyUI after ``idle_unload.minutes`` of quiet. On an
    hourly picture cadence that leaves ``comfy.running`` false for most of
    every hour while the rig is perfectly able to render -- it simply spends a
    cold start doing it. Treating that as an outage is what skipped 70 refill
    rounds on 2026-09-03 (proven wrong by a 62 s render taken while running
    was false).

    ``minutes: 0`` disables idle-unload, so the host is NOT promising to bring
    the backend back and a stopped renderer means what it says.
    """
    idle = (status or {}).get("idle_unload")
    if not isinstance(idle, dict):
        return False
    try:
        return float(idle.get("minutes") or 0) > 0
    except (TypeError, ValueError):
        return False


def image_backend_state(status: dict | None = None) -> dict:
    """What the image host says about its own rendering backend.

    ``{"known", "running", "gpu_selected", "error"}``. ``known`` is False when
    the image CLI is not configured or did not answer — every caller must then
    behave exactly as it did before this function existed (fail open).

    This exists because "the rig is short of VRAM" and "the rig's ComfyUI is
    not running" produce the SAME refusal at the generate call, and only the
    second one is worth skipping the whole round for. Without this check, a long
    ComfyUI outage is rediscovered one wasted ``generate_image`` call per cycle,
    with an alert that *guesses* between the two causes rather than reading
    the answer that is already in the CLI's own status.

    ``running`` is only False when the host explicitly says so: a status shape
    that predates the field must not be read as an outage.
    """
    if status is None:
        status = _image_cli_status()
    if not isinstance(status, dict):
        return {"known": False, "running": None, "gpu_selected": None,
                "error": "", "auto_start": False}
    comfy = status.get("comfy")
    if not isinstance(comfy, dict):
        return {"known": False, "running": None, "gpu_selected": None,
                "error": "", "auto_start": False}
    running = comfy.get("running")
    try:
        sel = int(comfy.get("gpu_selected"))
    except (TypeError, ValueError):
        sel = None
    return {"known": True,
            "running": running if isinstance(running, bool) else None,
            "gpu_selected": sel,
            "error": str(comfy.get("last_error") or "")[:200],
            "auto_start": _host_restarts_backend(status)}


def _image_cli_status() -> dict | None:
    bin_ = _image_cli_bin()
    if not bin_:
        return None
    return _run_json([bin_, "--status"])


#: An image-server MCP client of this module's own, so the pool guard can ask
#: `can_render` without reaching into main.py's `_image_server()` singleton
#: (which would be a circular import — main imports this module). It is a
#: second client, but NOT a second gate: readiness() below is the SAME
#: `RigReadiness` code the job-submission path uses (image_jobs.py:707-749),
#: just called from a second place, which is what "reuse the code path" means
#: here — the alternative, re-deriving can_render from comfy.running/
#: last_error/idle_unload the way this module used to, is exactly the
#: duplication that let the two gates drift apart.
_rig_readiness_client: image_jobs.ImageServer | None = None


def _rig_readiness_client_get() -> image_jobs.ImageServer | None:
    global _rig_readiness_client
    url = config.SETTINGS.image_server_url
    if not url:
        return None
    c = _rig_readiness_client
    if c is None or c.url != url:
        c = image_jobs.ImageServer(url,
                                 files_url=config.SETTINGS.image_server_files_url,
                                 client_name="dispatch-pool-guard")
        _rig_readiness_client = c
    return c


def rig_readiness() -> image_jobs.RigReadiness | None:
    """``can_render`` / ``can_render_reason`` off the rig's own ``comfy_status``.

    None when no image server endpoint is configured (fail open — same as every
    other probe in this module when its CLI/URL is unset). ``ImageServer.
    readiness()`` itself never raises: an unreachable rig leaves the previous
    answer standing, or an "unknown" one, both of which read as
    ``can_render: True``.

    Sync wrapper because this module's callers (``avatar_pool.refill``,
    ``reactions.pool_refill``) run via ``asyncio.to_thread`` — a worker thread
    with no event loop of its own, so a fresh ``asyncio.run`` here never
    collides with one already running.
    """
    client = _rig_readiness_client_get()
    if client is None:
        return None
    try:
        return asyncio.run(client.readiness())
    except Exception as e:  # pragma: no cover - readiness() itself fails open
        log.debug("pool_guard: rig readiness probe raised unexpectedly: %s", e)
        return None


# --------------------------------------------------------------------------- #
# GPU leases — somebody else has booked the whole rig
# --------------------------------------------------------------------------- #


def lease_url() -> str | None:
    """The image host's lease endpoint, from ``DISPATCH_GPU_LEASE_URL``.

    Configured, never guessed. Unset = no lease view and the guard behaves
    exactly as it always did.
    """
    return config.env("GPU_LEASE_URL") or None


#: Lease kinds worth a full stand-down (rig contract §12.5): a `benchmark`
#: books every card for hours and expects nothing planned onto or evicted
#: from them for the duration, which is exactly what this guard's
#: `DISPATCH_POOL_FREE_VRAM=1` unload path would otherwise do. Everything
#: else — `render`, `agent`, `other` — is ordinary, short-lived contention
#: for a card, and per the contract must NOT trigger the same block: in
#: practice the single live lease on this rig for most of a day is
#: the image server's own near-permanent idle hold on its own ComfyUI card
#: (`holder=render-tenant kind=render state=idle`, re-asked every 60s), and
#: standing the pool down against that for 3600s at a time (2026-09-10,
#: `pool_refill_failures_24h` = 20 `leased` refusals in a day) was this
#: function reading ANY foreign live lease as a benchmark. Branch on `kind`
#: and ONLY on `kind` — a missing/unrecognised kind is the closed
#: vocabulary's "not benchmark", so it fails the same way: not a blocker.
_STAND_DOWN_LEASE_KINDS = frozenset({"benchmark"})


def image_gpu_devices(status: dict | None = None) -> frozenset[int] | None:
    """The GPU indices the image service renders on, or None when unknown.

    ``DISPATCH_IMAGE_GPU_DEVICES`` (comma list, e.g. ``2`` or ``2,3``) wins;
    else the image CLI's own status (``comfy.gpu_devices``, else
    ``comfy.gpu_selected``). None = unknown, and an unknown set never narrows
    the benchmark gate (``rig_lease_holder`` then blocks on any live benchmark
    lease, as before 2026-12-06)."""
    raw = os.environ.get("DISPATCH_IMAGE_GPU_DEVICES", "").strip()
    if raw:
        try:
            got = frozenset(int(x) for x in raw.split(",") if x.strip())
        except ValueError:
            return None
        return got or None
    comfy = status.get("comfy") if isinstance(status, dict) else None
    if not isinstance(comfy, dict):
        return None
    devs = comfy.get("gpu_devices")
    if isinstance(devs, list) and devs:
        try:
            return frozenset(int(x) for x in devs)
        except (TypeError, ValueError):
            return None
    # ``gpu_selected`` is a CUDA_VISIBLE_DEVICES value: one index (``2`` or ``"2"``) or, for a
    # pin over two cards, a comma string (``"2,3"``), which int() alone read as "unknown".
    sel = comfy.get("gpu_selected")
    if isinstance(sel, bool) or sel is None:
        return None
    try:
        got = frozenset(int(x) for x in str(sel).replace(";", ",").split(",") if x.strip())
    except ValueError:
        return None
    return got or None


def _lease_devices(lease: dict) -> frozenset[int] | None:
    devs = lease.get("devices")
    if not isinstance(devs, list) or not devs:
        return None
    try:
        return frozenset(int(x) for x in devs)
    except (TypeError, ValueError):
        return None


def rig_lease_holder(image_devices: frozenset[int] | None = None) -> str | None:
    """Who holds a `benchmark` lease on the image host's GPUs, or None.

    2026-12-06 (owner: share the rig between testing and pictures by card
    group): a benchmark lease blocks only when it shares a card with the image
    service. ``image_devices`` = the cards the image service renders on; when
    that set or a lease's own ``devices`` is unknown, the lease blocks as it
    always did (a narrower gate only on two known, disjoint sets).

    Branching on `kind` makes the old self-holder exclusion unnecessary and
    it is gone: a `render`/`agent`/`other` lease is never a stand-down
    whether it is ours (the image server's own idle hold) or somebody else's, so
    there is nothing left here that needs to ask who "we" are — the second
    probe (`image_self_lease_holder` -> `_image_cli_status`) that exclusion
    depended on could itself fail closed and misread our own lease as
    foreign, which is the deadlock the 2026-09-03 fix was patching over
    instead of removing.

    Fails OPEN on every error (unreachable host, bad JSON, timeout): a lease
    view we cannot read must not become an outage for the pools.
    """
    url = lease_url()
    if not url:
        return None
    data = _fetch_leases(url)
    if data is None:
        return None
    for lease in (data.get("leases") or []):
        holder = str(lease.get("holder") or "").strip()
        if not holder:
            continue
        kind = str(lease.get("kind") or "").strip().lower()
        if kind not in _STAND_DOWN_LEASE_KINDS:
            continue
        if not _lease_is_live(lease):
            continue
        ldevs = _lease_devices(lease)
        if image_devices and ldevs is not None and not (ldevs & image_devices):
            continue                    # a benchmark on other cards: not ours to stand down for
        return holder[:80]
    return None


#: Lease states that mean the holder has finished. `holder` stays populated
#: after release (the image server reports state "none", detail "released"), so the
#: name alone cannot say whether the cards are actually booked. Anything NOT
#: listed here -- including a lease book with no `state` field at all -- is
#: treated as live, so an unfamiliar shape still fails safe.
_LEASE_DEAD_STATES = frozenset({"none", "released", "expired", "done",
                                "cancelled", "canceled", "finished", "closed"})


def _lease_is_live(lease: dict) -> bool:
    state = lease.get("state")
    if state is None:
        return True                       # pre-`state` lease book: fail safe
    return str(state).strip().lower() not in _LEASE_DEAD_STATES


def _lease_key(url: str) -> str:
    """The API key for the rig's lease book: the key of the connection that points
    at the same server (an exact address never matches /api/leases, so this is the
    same-origin rule). "" when there is none; never raises."""
    try:
        from . import connections
        return connections.credential_for_url(url) or ""
    except Exception as e:      # the store is optional here; fail OPEN like the read
        log.debug("pool_guard: no lease key (%s)", e)
        return ""


def _fetch_leases(url: str) -> dict | None:
    """The lease book, or None when it could not be read (fail OPEN)."""
    try:
        import urllib.request
        # `url` is built from our own config (lease_url()), never from a request,
        # and the scheme is fixed there -- so the audit rule about opening a
        # caller-supplied URL does not apply. (That rule's family is not
        # enabled, so the reason lives in prose rather than a suppression.)
        req = urllib.request.Request(url, method="GET")
        # StudioForge 2.x answers 401 to a key-less lease read, which used to
        # read as "unleased" -- so the pools never stood down for a benchmark.
        # The key is the one the connection to the same rig server holds.
        key = _lease_key(url)
        if key:
            # Unredirected: urllib copies ordinary headers to wherever a redirect points.
            req.add_unredirected_header("Authorization", f"Bearer {key}")
        with urllib.request.urlopen(req, timeout=5.0) as r:
            return json.loads(r.read().decode("utf-8", "replace") or "{}")
    except Exception as e:
        # Blind `except Exception` on purpose (see rig_lease_holder's docstring):
        # every failure mode here must fail OPEN, or an unreachable rig becomes
        # a pool outage.
        log.debug("pool_guard: lease check failed (%s) — assuming unleased", e)
        return None


def image_self_lease_holder(status: dict | None = None) -> str:
    """The holder id the image host uses when IT leases the rig.

    Read from the host's own lease view rather than hard-coded, so a rename on
    the rig (render-v2 -> render-v3) cannot quietly reintroduce the deadlock.
    """
    if status is None:
        status = _image_cli_status()
    comfy = (status or {}).get("comfy")
    if not isinstance(comfy, dict):
        return ""
    lease = comfy.get("lease")
    if not isinstance(lease, dict):
        return ""
    return str(lease.get("holder") or "").strip()[:80]


# --------------------------------------------------------------------------- #
# VRAM headroom — the GPU the next mint will land on
# --------------------------------------------------------------------------- #


def _gpu_free_map(status: dict | None) -> dict[int, float]:
    out: dict[int, float] = {}
    for g in (status or {}).get("gpus") or []:
        try:
            idx = int(g["index"])
            free = float(g["free_bytes"])   # not reported = unknown: the card is left out, never read as full
        except (KeyError, TypeError, ValueError):
            continue
        out[idx] = free / 1e9
    return out


def mint_gpu_free_gb(cli_status: dict | None = None) -> tuple[float, str] | None:
    """Free GB on the GPU the next mint will use, and which GPU that is.

    Prefers the image CLI's own ``gpu_selected``: that is the GPU the remote
    rig's ComfyUI will actually draw on, and on a multi-GPU host the one it picks can be the one
    an LLM is occupying while the others sit idle — so "is there free VRAM
    somewhere" is the wrong question. Falls back to the best free GPU when
    that view can't be read. None = can't tell (fail open).
    """
    free = _gpu_free_map(gpu_status())
    if not free:
        return None
    # `cli_status` lets a caller that has already asked the image CLI pass the
    # answer down rather than shelling out a second time: this is a subprocess
    # on every refill round, and the two probes racing each other could also
    # disagree about which GPU is selected mid-restart.
    sel = image_backend_state(
        cli_status if cli_status is not None else _image_cli_status()
    )["gpu_selected"]
    if sel is not None:
        # That card or nothing: another card's free memory says nothing about it.
        return (free[sel], f"selected:gpu{sel}") if sel in free else None
    best = max(free, key=free.get)
    return free[best], f"best:gpu{best}"


# --------------------------------------------------------------------------- #
# Free VRAM before a mint
# --------------------------------------------------------------------------- #


def _safe_model_id(model_id: str) -> bool:
    """A model id we are willing to pass to the companion CLI.

    The id arrives in the host's status JSON, so it is only as trustworthy as
    the host. An id starting with a dash would be parsed as an OPTION rather
    than an argument, so it is refused outright; the argv below also ends
    option parsing with ``--`` before the positional.
    """
    mid = str(model_id or "").strip()
    return bool(mid) and not mid.startswith("-")


def unload_enabled() -> bool:
    """Whether this install may unload the image host's LLM models.

    Off by default: see free_vram_before_mint. Set
    ``DISPATCH_POOL_FREE_VRAM=1`` on a host whose GPUs belong to DisPatch.
    """
    return config.env("POOL_FREE_VRAM", "0").strip().lower() \
        not in ("", "0", "false", "no", "off")


def _model_pinned(model_id: str) -> bool:
    bin_ = gpu_cli_bin()
    if not bin_ or not _safe_model_id(model_id):
        return False
    s = _run_json([bin_, "models", "settings", "--json", "--", model_id])
    return bool(s and s.get("pinned"))


#: The rig's load tiers: 1 = a person is using it, 2 = somebody waits for it,
#: 3 = background. A shelf refill is background work itself, so only another
#: background model may be moved for it.
_BACKGROUND_TIER = 3


def _is_background(row: dict) -> bool:
    """Is this loaded model's tier KNOWN to be background? A row with no tier, or one
    we cannot read, is somebody's model until the rig says otherwise."""
    tier = row.get("priority")
    return isinstance(tier, int) and not isinstance(tier, bool) and tier == _BACKGROUND_TIER


def _unload_model(model_id: str) -> bool:
    bin_ = gpu_cli_bin()
    if not bin_ or not _safe_model_id(model_id):
        return False
    s = _run_json([bin_, "models", "unload", "--json", "--", model_id],
                  timeout=60.0)
    return bool(s and s.get("unloaded"))


def free_vram_before_mint(min_free_gb: float | None = None, *,
                          dry_run: bool = False) -> dict:
    """Ensure headroom on the mint GPU before a refill round.

    Returns {"ok", "headroom_before", "headroom_after", "unloaded",
             "skipped_pinned", "skipped_active", "reason"}, plus
    "skipped_tier" when the round got as far as looking at loaded models.

    ok=False → caller must NOT mint this round (rig genuinely short).
    ok=True with reason "gpu-cli-unavailable" → fail open, mint as before.
    dry_run=True → only reports what it WOULD unload; never touches the rig
    (this is the evidence/dry-run path — production calls dry_run=False).

    UNLOADING IS OPT-IN. The image host is usually somebody else's working GPU
    too, and evicting their loaded model to make room for a decorative avatar
    is not a decision this feature gets to make silently. With
    ``DISPATCH_POOL_FREE_VRAM`` unset or "0" (the default) the check still
    runs — it still says "don't mint, the rig is short", which is the part
    that stops the refusal storm — but nothing is ever unloaded.

    Even when it is on, ONLY A BACKGROUND MODEL (tier 3) IS EVER UNLOADED. Until
    2026-12-24 every idle, unpinned model went, the one a person was chatting
    with a minute earlier included, for a picture nobody was waiting for. A
    background model a person's turn used in the last half hour stays too: the
    tier the host reports is the one it was loaded with.
    """
    # BEFORE anything else, including the headroom probe: a leased rig is
    # off-limits no matter how much VRAM happens to be free, because the
    # holder booked the cards, not the spare bytes.
    # The image CLI's status is read first only to learn WHICH cards the image
    # service renders on (no rig action); a benchmark on other cards no longer
    # stands the pools down (2026-12-06).
    cli_status = _image_cli_status()
    holder = rig_lease_holder(image_gpu_devices(cli_status))
    if holder:
        # `rig_lease_holder()` only ever returns non-None for a `benchmark`
        # lease now (§12.5) — say so, rather than a bare holder name that
        # reads the same whether the rig is genuinely booked for hours or
        # just doing its own idle housekeeping on a `render` lease we no
        # longer stop for.
        return {"ok": False, "headroom_before": None, "headroom_after": None,
                "unloaded": [], "skipped_pinned": [], "skipped_active": [],
                "backend": "leased",
                "reason": f"rig leased by {holder} (benchmark)"}

    # One image-CLI probe for the whole round, for `mint_gpu_free_gb` below
    # (and the `live` headroom check below) to find the GPU ComfyUI selected
    # and whether it is warm. It is NOT what decides whether the backend can
    # render right now — that question goes to the rig's own `can_render`,
    # not to this CLI's `comfy.running`/`last_error`.
    backend = image_backend_state(cli_status)
    # Gate on `can_render` ONLY (rig contract §12.6). Never `comfy.running` —
    # the image server unloads ComfyUI's models when idle and starts it on the next
    # job, so `running: false` is routinely a rig that renders fine. Never an
    # `idle_unload`-derived `auto_start` guess either: both of those read an
    # idle-but-startable backend as "down" and stood this gate down wrongly,
    # which is the bug `image_jobs.RigReadiness` (image_jobs.py:707-749) was
    # already written to fix on the job-submission path — reused here rather
    # than re-derived. A rig that could not be asked, or gave an answer we do
    # not recognise, leaves `can_render` True (fail open); only a reason in
    # the rig's own closed "not ready" vocabulary blocks the round.
    ready = rig_readiness()
    if ready is not None and not ready.can_render:
        why = ready.detail or ready.reason
        return {"ok": False, "headroom_before": None, "headroom_after": None,
                "unloaded": [], "skipped_pinned": [], "skipped_active": [],
                "backend": "down",
                "reason": f"image backend not ready ({why})"}

    if min_free_gb is None:
        # A live backend has already made the choice the 10 GB threshold
        # exists to gate, and is holding its weights on the card it chose;
        # asking for another 10 GB on top of them blocks the warm, fast case.
        # Only demand the selection threshold when nothing is running yet.
        live = backend["known"] and backend["running"] is True \
            and backend["gpu_selected"] is not None
        min_free_gb = float(config.env(
            "MINT_WORKING_MIN_FREE_GB", MIN_MINT_WORKING_FREE_GB) if live
            else config.env("MINT_MIN_FREE_GB", MIN_MINT_FREE_GB))
    probe = mint_gpu_free_gb(cli_status)
    if probe is None:
        return {"ok": True, "headroom_before": None, "headroom_after": None,
                "unloaded": [], "skipped_pinned": [], "skipped_active": [],
                "backend": "unknown", "reason": "gpu-cli-unavailable"}
    before, which = probe
    if before >= min_free_gb:
        return {"ok": True, "headroom_before": before, "headroom_after": before,
                "unloaded": [], "skipped_pinned": [], "skipped_active": [],
                "backend": "up",
                "reason": (f"headroom-ok ({before:.1f} GB on {which}, "
                           f"need {min_free_gb:.1f})")}

    if not (dry_run or unload_enabled()):
        return {"ok": False, "headroom_before": before, "headroom_after": before,
                "unloaded": [], "skipped_pinned": [], "skipped_active": [],
                "backend": "up",
                "reason": (f"short ({before:.1f} GB on {which}, need "
                           f"{min_free_gb:.1f}); unloading is off "
                           "(DISPATCH_POOL_FREE_VRAM=1 to enable)")}

    status = gpu_status()
    unloaded: list[str] = []
    skipped_pinned: list[str] = []
    skipped_active: list[str] = []
    skipped_tier: list[str] = []
    rows = (status or {}).get("loaded") or []
    ids = {m.get("model_id") for m in rows}

    def somebodys(mid: str) -> bool:
        """May a person be using this model? A name people use that no loaded row carries is a
        model that has gone, or an alias or preset of one that is here. Which cannot be told
        from here, so then every background model stays."""
        in_use = llm_api.models_people_use()
        if in_use - ids:
            log.info("pool_guard: %s kept: people used %s, which matches no loaded model",
                     mid, ", ".join(sorted(in_use - ids))[:200])
        return mid in in_use or bool(in_use - ids)

    for m in rows:
        mid = m.get("model_id")
        if not mid or not _safe_model_id(mid):
            continue
        if (m.get("active_requests") or 0) > 0:
            skipped_active.append(mid)
            continue
        if not _is_background(m):
            skipped_tier.append(mid)
            continue
        if _model_pinned(mid):
            skipped_pinned.append(mid)
            continue
        # Asked last, right before the unload: the calls above and the unloads before this
        # one take seconds each, and somebody may have started a chat meanwhile.
        if somebodys(mid):
            skipped_tier.append(mid)
            continue
        if not dry_run:
            if _unload_model(mid):
                unloaded.append(mid)
        else:
            unloaded.append(mid)   # report-only

    after_probe = mint_gpu_free_gb()
    after = after_probe[0] if after_probe else None
    ok = after is not None and after >= min_free_gb
    reason = f"unloaded {len(unloaded)} non-pinned model(s)"
    if skipped_pinned:
        reason += f"; {len(skipped_pinned)} pinned kept"
    if skipped_active:
        reason += f"; {len(skipped_active)} in-use kept"
    if skipped_tier:
        reason += f"; {len(skipped_tier)} kept (not background work, or a person may be using it)"
    if after is not None and not ok:
        reason += f"; STILL SHORT ({after:.1f} GB < {min_free_gb:.1f} GB)"
    if dry_run:
        reason = f"DRY-RUN would unload {len(unloaded)}; " + reason
    return {"ok": ok, "headroom_before": before, "headroom_after": after,
            "unloaded": unloaded, "skipped_pinned": skipped_pinned,
            "skipped_active": skipped_active, "skipped_tier": skipped_tier,
            "backend": "up", "reason": reason}


# --------------------------------------------------------------------------- #
# Refusal tally + backoff (mirrors note_fire_failure/fire_failure_stats)
# --------------------------------------------------------------------------- #


#: Kinds, so a reader of /api/health or the journal alert is told WHICH thing
#: went wrong rather than being handed a count and a guess. `backend-down` is
#: the one added on 2026-09-02: it used to arrive as `refused`, one wasted
#: generate call at a time, indistinguishable from a VRAM refusal.
KIND_BACKEND_DOWN = "backend-down"


def classify_cli_failure(message: str, code: str = "") -> str:
    """The failure kind behind an image-CLI refusal.

    The rig's structured ``error_code`` decides when it gave one. The prose
    fallback matches the ONE shape that means "the image host is up but its
    renderer is not" — its own connect error to its backend — because that is
    the refusal that repeats every cycle for as long as the outage lasts and
    is worth naming separately from a busy GPU.
    """
    code = str(code or "").strip().lower()
    if code == "backend_unavailable":
        return KIND_BACKEND_DOWN
    if code:
        return "refused"
    text = str(message or "").lower()
    if "connecterror" in text or "all connection attempts failed" in text:
        return KIND_BACKEND_DOWN
    return "refused"


#: The failure kind a rig LEASE produces. It is deliberately its own kind:
#: a lease is somebody ELSE's booking of the cards for hours, not a defect of
#: the pool that wanted to mint -- the pool is fine and the next cycle
#: retries on its own. The pool writers therefore record it as a SKIP
#: (``last_skip``), never as the sticky ``last_error`` key that
#: fleet.yaml's cron.artifacts forbid (see reactions.pool_refill).
KIND_LEASED = "leased"

#: ``last_error``/skip text prefix for a lease. One source of truth so a
#: lease error left behind by an older build can be recognised (and cleared)
#: instead of being mistaken for a genuine pool fault.
LEASE_ERROR_PREFIX = "rig-leased"


def is_lease_error(current: str) -> bool:
    """True when a recorded pool error is just a rig lease.

    A lease is transient and external: the cards are booked until the lease
    expires, the pool is not broken, and the next cycle retries by itself.
    """
    return str(current or "").startswith(LEASE_ERROR_PREFIX)


#: Backend verdicts that get their own failure kind. Everything else is a
#: genuine VRAM shortage. This lives here, once, because the same three-way
#: branch was written out at both refill sites and BOTH of them only handled
#: "down" -- so every lease block on 2026-09-03 was filed as `vram-short` on a
#: rig with 23 GB free, in /api/health and in each pool's last_error.
_BACKEND_KINDS = {"down": (KIND_BACKEND_DOWN, "rig-backend-down"),
                  "leased": (KIND_LEASED, LEASE_ERROR_PREFIX)}


def refill_block_labels(guard: dict) -> tuple[str, str]:
    """(failure kind, last_error text) for a refill round the guard refused."""
    kind, prefix = _BACKEND_KINDS.get(str(guard.get("backend") or ""),
                                      ("vram-short", "rig-vram-short"))
    return kind, f"{prefix} ({guard.get('reason', '')})"[:300]


def note_refill_failure(kind: str, reason: str, *, actor: str = "") -> None:
    global _consecutive
    _consecutive += 1
    _REFILL_FAILURES.append({"at": time.time(), "kind": str(kind)[:40],
                             "reason": str(reason)[:200], "actor": str(actor)[:60]})


def note_refill_success() -> None:
    global _consecutive
    _consecutive = 0


def consecutive_failures() -> int:
    return _consecutive


def refill_failure_stats(window_s: float = 24 * 3600.0) -> dict:
    """Refusal telemetry. ``by_kind`` is the part an operator can act on.

    A bare 24 h count says "something is wrong with images" and nothing else —
    which is how sixty identical rig-outage refusals sat behind one number for
    a day. The breakdown separates "the renderer is down" from "the GPU is
    busy" from "the host did not answer" without putting a prompt, a bot name
    or a rig log line on a route a signed-out device or a Basic profile can reach.
    """
    cutoff = time.time() - window_s
    recent = [f for f in _REFILL_FAILURES if f["at"] >= cutoff]
    by_kind: dict[str, int] = {}
    for f in recent:
        by_kind[f["kind"]] = by_kind.get(f["kind"], 0) + 1
    return {"failures_24h": len(recent), "consecutive": _consecutive,
            "by_kind": by_kind, "recent": recent[-10:]}


def backoff_s(consecutive: int) -> float:
    if consecutive <= 0:
        return _BACKOFF_BASE_S
    return min(_BACKOFF_BASE_S * (2 ** (consecutive - 1)), _BACKOFF_CAP_S)
