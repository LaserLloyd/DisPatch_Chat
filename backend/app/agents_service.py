"""The task manager: runs agents on their backends and keeps the books.

This is the layer between ``app/agents/`` (a library: the :class:`AgentBackend` interface,
normalized events, adapters) and the app (routes, WebSocket frames, the database, the
UI). Every design decision cites ``RESEARCH.md`` by id, as the library does.

What it owns
------------
* ONE :class:`TaskManager` holding the backend instances: the scriptable fake (tests), the
  OpenClaw adapter, and the Claude Agent adapter - created lazily, and only when the
  optional ``agents-claude`` extra is importable and a credential exists.
* The event pipeline. Each task gets a *pump* that reads ``backend.events(task_id,
  after_seq=cursor)`` (the public interface, so any future adapter plugs in unchanged),
  assigns nothing itself (``seq`` is the backend's), and for every event: queues a database
  row, updates the task row, charges the spend ledger, opens/answers approval rows, sends
  WebSocket frames to the people allowed to see the task, and raises notifications. A
  single writer coroutine applies the queued rows in batches, one transaction each, so a
  token stream never costs an fsync per delta.
* Budgets (brief: "per agent and per profile - USD/day, max turns, max wall-clock, token
  cap. Hard stop plus a notification at the limit"). Before every run the effective
  :class:`Budget` is recomputed from the spend ledger and the profile's limits; while a task
  runs, every ``cost_update`` is checked against the *shared* per-day caps and the task is
  hard-stopped through ``stop_for_budget`` when a cap other tasks also spend from is crossed.
  Figures are ESTIMATES (R-COST, section 5 item 9) - never billing data.
* Approvals. An ``approval_request`` becomes a row, a frame and a notification; the answer
  arrives through :meth:`respond_approval`, which records who decided what. Destructive
  tools always arrive as a request with scope ``once`` only (G17).
* Restart recovery (:meth:`restore`): a task that was running when the process died comes
  back ``cancelled``/``restart`` and, when it has a backend session, *resumable* - the same
  conversation continues (R-SESS, section 5 item 10).
* Retention (``agents.retention_days``, default 30): the purge job deletes the transcript
  (events, prompt, result, workspace) of finished tasks and keeps the audit row.
* The advisor handoff bridge and the OpenClaw chat bridge, behind the feature flag
  ``agents.unified_dispatch`` (default OFF - see docs/agents.md for what each does).

What it deliberately does not do: talk to a gateway or to Anthropic on its own (the
adapters do, when an owner dispatches a task), touch ``app.main``, or decide who may do
what - ``agents_api`` and ``policy`` do that and pass in resolved facts.
"""

from __future__ import annotations

import asyncio
import contextlib
import importlib.util
import json
import os
import shutil
import time
from collections import defaultdict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, ClassVar

from . import accounts, config
from . import agents_store as store
from . import agents_ws as ws_frames
from .agents.budget import Budget, BudgetVerdict
from .agents.events import (
    TERMINAL_STATES,
    ErrorCode,
    ErrorEvent,
    ResultEvent,
    TaskState,
)
from .agents.interface import (
    AgentBackendError,
    AgentSpec,
    BaseBackend,
    Capabilities,
    TaskContext,
)
from .agents.secrets import (
    GLOBAL_REDACTOR,
    SECRET_ANTHROPIC_API_KEY,
    SecretError,
    SecretProvider,
    default_provider,
    get_agent_logger,
)
from .agents.workspace import WorkspaceError, cleanup_workspace, existing_workspace

log = get_agent_logger("service")

#: What a person sees on the backend picker (branding rules: docs/agents/security.md s8).
BACKEND_LABELS = {"openclaw": "OpenClaw", "claude_sdk": "Claude Agent", "cli": "Command-line agent",
                  "managed": "Claude Managed Agents", "fake": "Fake agent (tests)"}

#: Backends an agent definition may name. 4.3 (#13): ``cli`` runs a preset the protected Admin
#: saved (``agents.cli.presets``); ``managed`` is off until ``agents.managed.enabled`` is set.
KNOWN_BACKENDS = ("openclaw", "claude_sdk", "cli", "managed")

#: Auth routes the Claude screen offers (RESEARCH.md F2/F2b, section 5 item 1). "google" is the
#: UI word for the adapter's ``vertex`` route. There is deliberately no subscription login.
CLAUDE_ROUTES = {"api_key": "api_key", "bedrock": "bedrock", "google": "vertex", "foundry": "foundry"}
CLAUDE_ROUTE_ENV = {"bedrock": "CLAUDE_CODE_USE_BEDROCK", "vertex": "CLAUDE_CODE_USE_VERTEX",
                    "foundry": "CLAUDE_CODE_USE_FOUNDRY"}

#: Secrets an MCP server header may name. The Anthropic key and the gateway token are NOT
#: eligible: an admin could otherwise route them to an MCP URL of their choosing.
MCP_SECRET_RE_PREFIXES = ("MCP_", "STUDIOFORGE_")

NOTIFY_TITLES = {"approval": "A task needs your approval", "done": "A task finished",
                 "failed": "A task failed"}
RESULT_PREVIEW_CHARS = 600


# --------------------------------------------------------------------------- #
# Hooks (main.py's plumbing, handed over explicitly - see llm_api.Hooks)
# --------------------------------------------------------------------------- #


@dataclass
class Hooks:
    #: ``main._deliver_assistant_text`` - the one funnel every assistant row passes through.
    deliver: Callable[..., Awaitable[Any]] | None = None
    #: ``main._notify_push(kind, ref, title)`` - fire and forget, never raises.
    push: Callable[[str, str, str], None] | None = None
    #: ``thread_id -> {"bot_id": ...} | None`` so a task can only attach to a thread that exists.
    thread_info: Callable[[str], Awaitable[dict | None]] | None = None
    #: a callable returning True while the app is tearing down (no new pushes/posts).
    shutting_down: Callable[[], bool] = lambda: False


class BudgetExhausted(Exception):
    def __init__(self, dimension: str, message: str) -> None:
        super().__init__(message)
        self.dimension = dimension
        self.message = message


class TaskError(Exception):
    """A request the manager refuses; ``code`` is an error-catalog slug."""

    def __init__(self, code: str, message: str, status: int = 409) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


@dataclass
class ChatOutcome:
    state: str
    reason: str | None = None
    text: str | None = None
    error_code: str | None = None
    error_message: str | None = None
    cost_usd: float | None = None


def unified_dispatch_enabled() -> bool:
    """The ``agents.unified_dispatch`` flag: environment override first, then the setting."""
    v = (config.env("AGENTS_UNIFIED_DISPATCH", "") or "").strip().lower()
    if v in ("1", "true", "yes", "on"):
        return True
    if v in ("0", "false", "no", "off"):
        return False
    return bool(store.get_setting("agents.unified_dispatch"))


def principal_key(principal: Any) -> str:
    """The id stored as a task's owner."""
    pid = getattr(principal, "profile_id", None)
    if pid:
        return str(pid)
    return "owner" if getattr(principal, "kind", "") == "open" else ""


def owner_name(owner: str) -> str:
    if not owner:
        return ""
    prof = accounts.get_profile(owner)
    if prof is not None:
        return prof.name
    return "Owner" if owner == "owner" else owner


def mcp_secret_ok(name: str) -> bool:
    import re
    return bool(re.fullmatch(r"[A-Z][A-Z0-9_]{2,63}", name or "")) and name.startswith(MCP_SECRET_RE_PREFIXES)


# --------------------------------------------------------------------------- #
# Public shapes
# --------------------------------------------------------------------------- #


_EVENT_JSON_LIMIT = 64_000


def _bound(d: dict[str, Any]) -> dict[str, Any]:
    """Keep one event from becoming a megabyte row and frame: a tool that writes a big file,
    or returns one, would otherwise ship it whole. The backend's own transcript keeps the full
    text (docs/agents/backends.md: strings in events are clipped to 8000 characters)."""
    try:
        if len(json.dumps(d, separators=(",", ":"), default=str)) <= _EVENT_JSON_LIMIT:
            return d
    except (TypeError, ValueError):
        return d
    from .agents.events import clip

    def walk(v: Any) -> Any:
        if isinstance(v, str):
            return clip(v)
        if isinstance(v, dict):
            return {k: walk(x) for k, x in v.items()}
        if isinstance(v, list):
            return [walk(x) for x in v[:200]]
        return v
    return walk(d)


def args_summary(inp: dict[str, Any] | None, limit: int = 300) -> str:
    """A short, already-redacted rendering of a tool call's arguments for an approval card."""
    if not inp:
        return ""
    try:
        text = json.dumps(inp, ensure_ascii=False, separators=(", ", ": "), default=str)
    except (TypeError, ValueError):
        text = str(inp)
    text = GLOBAL_REDACTOR.redact(text)
    return text if len(text) <= limit else text[: limit - 1] + "…"


def duration_s(row: dict[str, Any]) -> float | None:
    a, b = row.get("started_at"), row.get("finished_at")
    if not a or not b:
        return None
    try:
        return round((datetime.fromisoformat(b) - datetime.fromisoformat(a)).total_seconds(), 1)
    except ValueError:
        return None


def public_task(row: dict[str, Any], *, pending: list[dict] | None = None,
                with_text: bool = True) -> dict[str, Any]:
    """A task row as the API returns it. The session id is internal and never leaves."""
    out = {
        "id": row["task_id"], "agent_id": row["agent_id"], "agent_name": row["agent_name"],
        "backend": row["backend"], "backend_label": BACKEND_LABELS.get(row["backend"], row["backend"]),
        "owner": row["owner"], "owner_name": owner_name(row["owner"]), "kind": row["kind"],
        "state": row["state"], "reason": row["reason"], "hold": row["hold"],
        "cost_usd": row["cost_usd"], "cost_is_estimate": True, "tokens": row["tokens"],
        "turns": row["turns"], "resumable": bool(row["resumable"]), "created_at": row["created_at"],
        "started_at": row["started_at"], "finished_at": row["finished_at"],
        "duration_s": duration_s(row), "origin_thread_id": row["origin_thread_id"],
        "origin_message_id": row["origin_message_id"], "last_seq": row["last_seq"],
        "approvals": {"allowed": row["approvals_allowed"], "denied": row["approvals_denied"]},
        "purged": bool(row["purged"]),
    }
    if with_text:
        out["prompt"] = row["prompt"]
        out["result_text"] = row["result_text"]
    if pending is not None:
        out["pending_approvals"] = pending
    return out


def public_approval(a: dict[str, Any]) -> dict[str, Any]:
    return {"request_id": a["request_id"], "task_id": a["task_id"], "tool": a["tool"],
            "args_summary": a["args_summary"], "scopes": a["scopes"], "state": a["decision"] or "pending",
            "scope": a["scope"], "decided_by": a["decided_by"], "decided_at": a["decided_at"],
            "requested_at": a["requested_at"]}


def public_agent(a: dict[str, Any], *, full: bool = True) -> dict[str, Any]:
    spec = a["spec"] if isinstance(a["spec"], dict) else {}
    out = {"id": a["id"], "name": a["name"], "description": a["description"],
           "backend": spec.get("backend"), "backend_label": BACKEND_LABELS.get(spec.get("backend"), spec.get("backend")),
           "disabled": a["disabled"], "published_to": a["published_to"],
           "approval_mode": (spec.get("approval_policy") or {}).get("mode", "interactive"),
           "model": spec.get("model")}
    if full:
        out.update({"spec": spec, "created_by": a["created_by"], "created_at": a["created_at"],
                    "updated_at": a["updated_at"]})
    return out


# --------------------------------------------------------------------------- #
# The manager
# --------------------------------------------------------------------------- #


class TaskManager:
    """See the module docstring. One per process; the app keeps it in ``agents_service.manager``."""

    #: results older than this are dropped from the in-memory registry after a run ends
    FORGET_AFTER_S = 600.0

    def __init__(self, data_dir: Path, *, hooks: Hooks | None = None,
                 secrets: SecretProvider | None = None) -> None:
        self.data_dir = Path(data_dir)
        self.hooks = hooks or Hooks()
        self.secrets: SecretProvider = secrets or default_provider(self.data_dir)
        self.backends: dict[str, BaseBackend] = {}
        self._cursor: dict[str, int] = {}
        self._rows: dict[str, dict[str, Any]] = {}
        self._pumps: dict[str, asyncio.Task] = {}
        self._pump_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._cost_seen: dict[str, tuple[float, int, int]] = {}
        self._waiters: dict[str, list[asyncio.Future]] = defaultdict(list)
        self._last_error: dict[str, dict[str, Any]] = {}
        self._wq: asyncio.Queue | None = None
        self._writer: asyncio.Task | None = None
        self._kick_lock = asyncio.Lock()
        self._bg: set[asyncio.Task] = set()
        self._closing = False
        self._live: set[str] = set()           # tasks handed to a backend and not yet finished
        self._launched: set[str] = set()       # every task this process has handed to a backend
        self._purger: asyncio.Task | None = None
        # 4.3 (#11, #34): a task waiting for a person's answer gives its slot back (``_waiting``);
        # an answer that arrives while every slot is taken is held until one frees (``_held``).
        self._waiting: set[str] = set()
        self._held: dict[str, list[tuple[str, str, str]]] = {}
        self._appr_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._appr_timers: dict[str, asyncio.Task] = {}

    # -- lifecycle ----------------------------------------------------------- #

    async def startup(self) -> None:
        await asyncio.to_thread(self._ensure_schema)
        self._wq = asyncio.Queue()
        self._writer = asyncio.create_task(self._writer_loop(), name="agents-writer")
        await self.restore()
        await self.flush()
        await asyncio.to_thread(self._boot_sweep)
        await self._kick()
        self._purger = asyncio.create_task(self.purge_loop(), name="agents-purge")

    @staticmethod
    def _ensure_schema() -> None:
        with store.connect():
            pass

    def _boot_sweep(self) -> None:
        """Nothing runs before the first kick: every reservation is stale, and a pending
        approval whose task is over (or that waited past the timeout) is expired."""
        released = store.release_reservations_except(set(self._live))
        expired = store.expire_stale_approvals(self.approval_timeout_s())
        lim = self.limit_defaults()
        log.info("agent limits: tasks default to $%.2f and %d turns each, $%.2f per agent per day "
                 "(money caps only on backends that report money; chat turns and handoffs exempt); "
                 "approvals time out after %d s; at most %d tasks wait for approval at once",
                 lim["max_usd"] or 0.0, lim["max_turns"] or 0, lim["max_usd_per_day"] or 0.0,
                 int(self.approval_timeout_s()), 2 * self._slot_limit())
        if released or expired:
            log.info("agent limits at boot: released %d stale reservation(s), expired %d stale approval(s)",
                     released, expired)

    async def shutdown(self) -> None:
        self._closing = True
        for fut_list in self._waiters.values():
            for fut in fut_list:
                if not fut.done():
                    fut.cancel()
        if self._purger is not None:
            await _stop(self._purger)
            self._purger = None
        for t in list(self._pumps.values()):
            await _stop(t)
        for b in list(self.backends.values()):
            with contextlib.suppress(Exception):
                await b.aclose()
        if self._writer is not None and not self._writer.done():     # a dead writer never drains
            with contextlib.suppress(Exception):
                await self.flush()
        if self._writer is not None:
            await _stop(self._writer)
            self._writer = None
        for t in list(self._bg):
            await _stop(t)

    def _spawn(self, coro: Awaitable[Any]) -> asyncio.Task:
        task = asyncio.ensure_future(coro)
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)
        return task

    # -- the single writer ----------------------------------------------------- #

    def _enqueue(self, op: store.Op) -> None:
        if self._wq is None:                              # not started: write straight through
            store.run_batch([op])
            return
        self._wq.put_nowait(op)

    async def _writer_loop(self) -> None:
        assert self._wq is not None
        while True:
            op = await self._wq.get()
            batch = [op]
            while len(batch) < 500:
                try:
                    batch.append(self._wq.get_nowait())
                except asyncio.QueueEmpty:
                    break
            try:
                await asyncio.to_thread(store.run_batch, batch)
            except Exception:
                log.exception("task writer: a batch of %d row(s) failed; retrying one by one", len(batch))
                for one in batch:
                    with contextlib.suppress(Exception):
                        await asyncio.to_thread(store.run_batch, [one])
            finally:
                for _ in batch:
                    self._wq.task_done()

    async def flush(self) -> None:
        """Wait until everything queued so far is on disk (read-your-writes for the routes)."""
        if self._wq is not None:
            await self._wq.join()

    # -- backends --------------------------------------------------------------- #

    def register_backend(self, name: str, backend: BaseBackend) -> None:
        self.backends[name] = backend

    def claude_route(self) -> str:
        v = store.get_setting("agents.claude.auth_route") or "api_key"
        return v if v in CLAUDE_ROUTES else "api_key"

    def credential_status(self) -> dict[str, Any]:
        """What the credentials screen shows. NEVER the key itself."""
        env_set = bool(os.environ.get(SECRET_ANTHROPIC_API_KEY))
        stored = False
        with contextlib.suppress(Exception):
            stored = bool(self.secrets.get(SECRET_ANTHROPIC_API_KEY)) and not env_set
        route = self.claude_route()
        # 4.3 (#9): whether the chosen route can authenticate, by env NAME only (never a value).
        from .agents.claude_sdk_adapter import check_route_env
        if route == "api_key":
            missing = [] if (env_set or stored) else [SECRET_ANTHROPIC_API_KEY]
        else:
            missing = check_route_env(CLAUDE_ROUTES[route], os.environ).missing
        return {"route": route, "routes": list(CLAUDE_ROUTES),
                "api_key_set": env_set or stored,
                "api_key_source": "environment" if env_set else ("stored" if stored else None),
                "provider_env": CLAUDE_ROUTE_ENV.get(CLAUDE_ROUTES[route]),
                "route_available": not missing, "route_missing": missing}

    def set_claude_key(self, key: str) -> None:
        self.secrets.set(SECRET_ANTHROPIC_API_KEY, key)
        GLOBAL_REDACTOR.register(key)

    def clear_claude_key(self) -> None:
        self.secrets.delete(SECRET_ANTHROPIC_API_KEY)

    def set_claude_route(self, route: str) -> None:
        if route not in CLAUDE_ROUTES:
            raise TaskError("agent_credentials_invalid", "The credentials were not accepted.", 422)
        store.set_setting("agents.claude.auth_route", route)
        old = self.backends.get("claude_sdk")
        if old is not None and not old.any_active():
            self.backends.pop("claude_sdk", None)         # rebuilt with the new route on next use

    def _make_backend(self, name: str) -> BaseBackend:
        if name == "openclaw":
            from .agents.openclaw_adapter import OpenClawBackend
            return OpenClawBackend()
        if name == "claude_sdk":
            from .agents.claude_sdk_adapter import ClaudeAgentBackend
            return ClaudeAgentBackend(auth_route=CLAUDE_ROUTES[self.claude_route()])
        if name == "cli":
            from .agents.cli_adapter import GenericCliBackend
            return GenericCliBackend()
        if name == "managed":
            from .agents.managed_adapter import ManagedAgentsBackend
            return ManagedAgentsBackend()
        raise AgentBackendError(ErrorCode.not_supported, f"unknown agent backend {name!r}")

    def backend_problem(self, name: str) -> tuple[ErrorCode, str] | None:
        """Why ``name`` cannot run a task right now, or None. Cheap: never connects anywhere."""
        if name in self.backends and name not in KNOWN_BACKENDS:
            return None
        if name == "openclaw":
            if "openclaw" in self.backends:
                return None
            from . import openclaw
            if not openclaw.cli_available() and not _gateway_configured():
                return (ErrorCode.backend_unavailable,
                        "OpenClaw is not installed on this machine (it must run on the same host).")
            return None
        if name == "claude_sdk":
            # 4.3 (#12): the credentials first (the person can fix those in Settings), then the SDK.
            st = self.credential_status()
            if st["route"] == "api_key" and not st["api_key_set"]:
                return (ErrorCode.auth_failed, "The Claude Agent needs an Anthropic API key (Settings, AI & Connections, Agents).")
            if not st["route_available"]:
                from .agents.claude_sdk_adapter import check_route_env, route_missing_message
                return (ErrorCode.auth_failed,
                        route_missing_message(check_route_env(CLAUDE_ROUTES[st["route"]], os.environ)))
            if importlib.util.find_spec("claude_agent_sdk") is None and "claude_sdk" not in self.backends:
                from .connections import in_container
                if in_container():
                    return (ErrorCode.sdk_missing,
                            "The Claude Agent is not in this image: rebuild it with "
                            "`--build-arg AGENTS_CLAUDE=1`.")
                return (ErrorCode.sdk_missing,
                        "The Claude Agent needs the optional extra: install DisPatch with "
                        "`uv sync --extra agents-claude`.")
            return None
        # ---- 4.3 A8: the two M3 backends (off/unconfigured by default)
        if name == "cli":
            if not store.get_setting("agents.cli.presets"):
                return (ErrorCode.backend_unavailable,
                        "No command-line preset is saved (the main Admin adds one in Settings, AI & Connections, Agents).")
            return None
        if name == "managed":
            if not store.get_setting("agents.managed.enabled"):
                return (ErrorCode.not_supported, "Managed Agents are switched off (Settings, AI & Connections, Agents).")
            st = self.credential_status()
            if not st["api_key_set"]:
                return (ErrorCode.auth_failed, "Managed Agents need an Anthropic API key (Settings, AI & Connections, Agents).")
            return None
        if name in self.backends:
            return None
        return ErrorCode.not_supported, f"unknown agent backend {name!r}"

    def backend_for(self, name: str) -> BaseBackend:
        b = self.backends.get(name)
        if b is not None:
            return b
        problem = self.backend_problem(name)
        if problem is not None:
            raise AgentBackendError(problem[0], problem[1])
        b = self._make_backend(name)
        self.backends[name] = b
        return b

    def backend_info(self) -> list[dict[str, Any]]:
        """Capabilities per backend for the picker and the Agents page."""
        out: list[dict[str, Any]] = []
        names = list(KNOWN_BACKENDS) + [n for n in self.backends if n not in KNOWN_BACKENDS]
        for name in names:
            problem = self.backend_problem(name)
            caps: Capabilities | None = None
            try:
                caps = (self.backends.get(name) or self._make_backend(name)).capabilities()
            except Exception:
                log.debug("capabilities unavailable for %s", name, exc_info=True)
            entry: dict[str, Any] = {
                "name": name, "label": BACKEND_LABELS.get(name, name),
                "available": problem is None,
                "problem": None if problem is None else {"code": problem[0].value, "message": problem[1]},
                "capabilities": caps.model_dump(mode="json") if caps else None,
            }
            if name == "claude_sdk":
                st = self.credential_status()
                entry["needs_api_key"] = st["route"] == "api_key" and not st["api_key_set"]
                entry["credentials"] = st
            out.append(entry)
        return out

    # -- budgets ------------------------------------------------------------------ #

    @staticmethod
    def _slot_limit() -> int:
        return max(1, int(store.get_setting("agents.max_concurrent") or 4))

    @staticmethod
    def approval_timeout_s() -> float:
        try:
            v = float(store.get_setting("agents.approval_timeout_s") or 0)
        except (TypeError, ValueError):
            v = 0.0
        return v if v > 0 else float(store.SETTING_DEFAULTS["agents.approval_timeout_s"])

    @staticmethod
    def limit_defaults() -> dict[str, Any]:
        """The 4.3 default limits (#10), as set by an Admin. A missing or non-positive value
        means "no default" for that dimension."""
        def pos(key: str, cast: Callable[[Any], Any]) -> Any:
            try:
                v = cast(store.get_setting(key))
            except (TypeError, ValueError):
                return None
            return v if v and v > 0 else None
        return {"max_usd": pos("agents.default_max_usd", float),
                "max_turns": pos("agents.default_max_turns", int),
                "max_usd_per_day": pos("agents.default_max_usd_per_day", float)}

    #: What a backend that cannot be built right now reports (static fallback; the live
    #: capabilities win whenever the backend exists).
    #: ``managed`` reads the session's ``list_cost`` (money); ``cli`` depends on the preset (see
    #: ``GenericCliBackend.cost_reporting_for``), so without a spec it claims nothing.
    _COST_REPORTING: ClassVar[dict[str, str]] = {"claude_sdk": "usd", "cli": "none", "managed": "usd", "openclaw": "tokens"}

    def cost_reporting(self, backend: str, spec: AgentSpec | None = None) -> str:
        """What ``backend`` reports for a run of ``spec``: "usd", "tokens" or "none". A backend
        whose answer depends on the agent (the CLI backend: a Claude preset reports money, a
        generic one only what its stream carries) answers per spec."""
        b = self.backends.get(backend)
        if spec is not None:
            per = getattr(b, "cost_reporting_for", None) if b is not None else None
            if per is None and backend == "cli":
                from .agents.cli_adapter import cost_reporting_for as per
            if per is not None:
                with contextlib.suppress(Exception):
                    return per(spec)
                return "none"
        if b is not None:
            with contextlib.suppress(Exception):
                return b.capabilities().cost_reporting
        return self._COST_REPORTING.get(backend, "none")

    def _with_defaults(self, spec: AgentSpec, kind: str) -> AgentSpec:
        """Fill the gaps in an agent's budget with the Admin's defaults (#10).

        Scope (PLAN v2, "live side effects"): only ``kind == "task"`` runs - a chat turn
        (one long-lived task per thread) and the advisor's handoff/research runs are never
        held to them, or a chat agent would stop after 60 turns. The money defaults apply only to a
        backend that reports money (``cost_reporting == "usd"``); OpenClaw reports tokens."""
        if kind != "task":
            return spec
        d = self.limit_defaults()
        b = spec.budget
        fill: dict[str, Any] = {}
        if b.max_turns is None and d["max_turns"]:
            fill["max_turns"] = d["max_turns"]
        if self.cost_reporting(spec.backend, spec) == "usd":
            if b.max_usd is None and d["max_usd"]:
                fill["max_usd"] = d["max_usd"]
            if b.max_usd_per_day is None and d["max_usd_per_day"]:
                fill["max_usd_per_day"] = d["max_usd_per_day"]
        if not fill:
            return spec
        return spec.model_copy(update={"budget": b.model_copy(update=fill)})

    def _uses_reservations(self, spec: AgentSpec) -> bool:
        return self.cost_reporting(spec.backend, spec) == "usd" and spec.budget.max_usd_per_day is not None

    def _reserve(self, row: dict[str, Any], spec: AgentSpec, *, wait_ok: bool) -> str:
        """Set this run's money aside from the agent's per-day cap (#11). Returns "ok",
        "wait" (other tasks' reservations stand in the way: stay queued) or "exhausted"."""
        if not self._uses_reservations(spec):
            return "ok"
        status, _amount = store.try_reserve(
            row["task_id"], row["agent_id"], row["owner"], day_cap=float(spec.budget.max_usd_per_day or 0),
            want=spec.budget.max_usd, base_usd=float(row.get("cost_usd") or 0.0), wait_ok=wait_ok)
        return status

    def _day_remaining(self, spec: AgentSpec, agent_id: str, owner: str,
                       task_id: str | None = None) -> tuple[float | None, str]:
        rems: list[tuple[float, str]] = []
        if spec.budget.max_usd_per_day is not None:
            held = store.reserved_by_others(agent_id, exclude=task_id) if task_id else 0.0
            rems.append((spec.budget.max_usd_per_day - store.spent_today("agent", agent_id) - held, "agent"))
        if not rems:
            return None, ""
        return min(rems)

    def effective_budget(self, spec: AgentSpec, agent_id: str, owner: str, task_usd: float,
                         task_id: str | None = None) -> Budget:
        """The budget one run is held to: the agent's own limits, with the per-day cap turned
        into what is LEFT today - minus what other tasks of the agent hold in reservations
        (#11) - plus what this task already spent, because the tracker counts the task's
        lifetime total. Raises BudgetExhausted."""
        b = spec.budget.model_dump()
        rem, _who = self._day_remaining(spec, agent_id, owner, task_id)
        if rem is not None:
            if rem <= 0:
                raise BudgetExhausted("usd_per_day", "This agent's budget for today is used up.")
            b["max_usd_per_day"] = round(rem + (task_usd or 0.0), 6)
        return Budget(**b)

    # -- dispatch ------------------------------------------------------------------ #

    async def dispatch(self, *, agent: dict[str, Any], prompt: str, owner: str,
                       origin_thread_id: str | None = None, origin_message_id: str | None = None,
                       repo_path: str | None = None, kind: str = "task", hold: str | None = None,
                       advisor_request_id: str | None = None, task_id: str | None = None,
                       post_card: bool = True) -> dict[str, Any]:
        """Create a task for ``agent`` and start it (or queue it). Returns the task row.

        The caller (the route) has already decided that ``owner`` may use ``agent``.
        """
        spec = AgentSpec.model_validate(agent["spec"])
        problem = self.backend_problem(spec.backend)
        if problem is not None and hold is None:
            raise AgentBackendError(problem[0], problem[1])
        self.effective_budget(self._with_defaults(spec, kind), agent["id"], owner, 0.0)   # fail early (429)
        fields: dict[str, Any] = {
            "agent_id": agent["id"], "agent_name": agent["name"], "backend": spec.backend, "owner": owner,
            "kind": kind, "state": "queued", "hold": hold, "spec_json": json.dumps(agent["spec"]),
            "prompt": prompt, "origin_thread_id": origin_thread_id, "origin_message_id": origin_message_id,
            "advisor_request_id": advisor_request_id, "repo_path": repo_path}
        if task_id:
            fields["task_id"] = task_id
        row = store.create_task(**fields)
        self._rows[row["task_id"]] = row
        await ws_frames.publish(ws_frames.update_frame(row), row["owner"])
        if post_card and kind == "task":
            await self._post_assign_card(row)
        if hold is None:
            await self._kick()
        return store.get_task(row["task_id"]) or row

    async def _thread_postable(self, tid: str | None) -> bool:
        """May the manager write a line about a task into this thread? Only into one that still
        exists (the API made sure, when the task was attached, that it is the dispatcher's own)."""
        if not tid or self.hooks.deliver is None:
            return False
        if self.hooks.thread_info is None:
            return True
        try:
            info = await self.hooks.thread_info(tid)
        except Exception:
            return False
        return bool(info)

    async def _post_assign_card(self, row: dict[str, Any]) -> None:
        """A line in the originating chat that carries the live task card."""
        tid = row.get("origin_thread_id")
        if not await self._thread_postable(tid):
            return
        snippet = " ".join((row.get("prompt") or "").split())
        snippet = snippet if len(snippet) <= 160 else snippet[:159] + "…"
        try:
            msg = await self.hooks.deliver(
                tid, f"Assigned to **{row['agent_name']}**: {snippet}",
                metadata={"notice": {"level": "info"},
                          "task_card": {"task_id": row["task_id"], "agent_name": row["agent_name"],
                                        "kind": "assigned"}},
                source_id=f"task:{row['task_id']}:assigned", provisional=False,
                dedup_recent_window=False)
            mid = getattr(msg, "id", None)
            if mid:
                self._enqueue(store.op_task(row["task_id"], origin_message_id=mid))
        except Exception:
            log.warning("could not post the task card for %s", row["task_id"], exc_info=True)

    async def _kick_soon(self) -> None:
        if not self._closing:
            self._spawn(self._kick())

    async def _kick(self) -> None:
        """Start queued tasks while there are free slots."""
        if self._closing:
            return
        async with self._kick_lock:
            limit = self._slot_limit()
            await self.flush()                  # the queue below reads what the writer has stored
            # First the answers held for tasks that waited for approval (they were here first).
            for tid in list(self._held):
                if len(self._live) >= limit:
                    return
                await self._deliver_held(tid)
            for row in store.queued_tasks():
                if len(self._live) >= limit:
                    break
                if row["task_id"] in self._launched:
                    continue
                row = self._rows.setdefault(row["task_id"], row)
                try:
                    spec = self._fresh_spec(row)
                    verdict = await asyncio.to_thread(self._reserve, row, spec, wait_ok=True)
                except Exception:
                    verdict = "ok"              # _start reports the real problem through the pipeline
                if verdict == "wait":
                    continue                    # another task holds the money; it settles at its end
                await self._start(row)

    def _fresh_spec(self, row: dict[str, Any]) -> AgentSpec:
        """The agent's definition as it is NOW (an edit to tools, approval policy, budget or
        instructions applies to the next run of an existing task), falling back to the snapshot
        stored with the task when the agent is gone or is a virtual OpenClaw seat."""
        spec = AgentSpec.model_validate_json(row["spec_json"])
        kind = row.get("kind") or "task"
        fresh = spec
        if not str(row["agent_id"]).startswith("openclaw:"):
            agent = store.get_agent(row["agent_id"])
            if agent is not None:
                with contextlib.suppress(Exception):
                    cand = AgentSpec.model_validate(agent["spec"])
                    if cand.backend == spec.backend:
                        fresh = cand
        if fresh is spec and kind != "task":
            return spec
        # The defaults (#10) are applied to the agent's OWN budget each run and the result is
        # recorded in the task row's spec, so the row shows the limits the run was held to.
        fresh = self._with_defaults(fresh, kind)
        blob = fresh.model_dump_json()
        if blob != row["spec_json"]:
            row["spec_json"] = blob
            self._enqueue(store.op_task(row["task_id"], spec_json=blob))
        return fresh

    async def _start(self, row: dict[str, Any]) -> None:
        tid = row["task_id"]
        self._live.add(tid)
        self._launched.add(tid)
        try:
            spec = self._fresh_spec(row)
            backend = self.backend_for(spec.backend)
            budget = self.effective_budget(spec, row["agent_id"], row["owner"], row["cost_usd"] or 0.0,
                                           task_id=tid)
            ctx = TaskContext(
                data_dir=self.data_dir, task_id=tid, owner=row["owner"] or None,
                origin_thread_id=row["origin_thread_id"],
                repo_path=Path(row["repo_path"]) if row["repo_path"] else None, secrets=self.secrets)
            self._cursor.setdefault(tid, -1)
            await backend.start_task(spec.model_copy(update={"budget": budget}), row["prompt"] or "", ctx)
        except BudgetExhausted as e:
            await self._fail_early(row, ErrorCode.budget_exceeded, e.message)
            return
        except AgentBackendError as e:
            await self._fail_early(row, e.code, e.message)
            return
        except Exception as e:
            log.exception("could not start task %s", tid)
            await self._fail_early(row, ErrorCode.internal, f"{type(e).__name__}: {e}")
            return
        self._enqueue(store.op_spend(row["agent_id"], row["owner"], 0.0, 0, 0, tasks=1))
        self._ensure_pump(tid)

    async def _fail_early(self, row: dict[str, Any], code: ErrorCode, message: str) -> None:
        """The task never reached its backend: record why, through the normal pipeline."""
        tid = row["task_id"]
        seq = self._cursor.get(tid, -1) + 1
        now = time.time()
        await self._handle(tid, ErrorEvent(task_id=tid, ts=now, seq=seq, code=code, message=message))
        await self._handle(tid, ResultEvent(task_id=tid, ts=now, seq=seq + 1, state=TaskState.failed,
                                            reason=code.value, resumable=False))

    # -- pumps and events ---------------------------------------------------------- #

    def _ensure_pump(self, tid: str) -> None:
        if self._closing:
            return
        # A pump that is still draining the previous run holds the lock; a new pump waits for
        # it and continues from the cursor, so nothing is missed and nothing is handled twice.
        self._pumps[tid] = self._spawn(self._pump(tid))

    async def _pump(self, tid: str) -> None:
        async with self._pump_locks[tid]:
            row = self._row(tid)
            if row is None:
                return
            backend = self.backends.get(row["backend"])
            if backend is None or not backend.has_task(tid):
                return
            try:
                async for ev in backend.events(tid, after_seq=self._cursor.get(tid, -1)):
                    try:
                        await self._handle(tid, ev)
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        log.exception("task %s: event %s could not be recorded", tid, getattr(ev, "seq", "?"))
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("event pump for task %s failed", tid)

    def _row(self, tid: str) -> dict[str, Any] | None:
        row = self._rows.get(tid)
        if row is None:
            row = store.get_task(tid)
            if row is not None:
                self._rows[tid] = row
        return row

    async def _handle(self, tid: str, ev: Any) -> None:
        """One event: persist, account, announce. Idempotent on ``seq``."""
        d = ev if isinstance(ev, dict) else ev.model_dump(mode="json")
        seq = int(d["seq"])
        if seq <= self._cursor.get(tid, -1):
            return
        self._cursor[tid] = seq
        row = self._row(tid)
        if row is None:
            return
        d = _bound(d)
        chat = row["kind"] == "chat"        # a chat turn's transcript is the chat itself
        if not chat:
            self._enqueue(store.op_event(tid, d))
        fields: dict[str, Any] = {"last_seq": seq}
        t = d["type"]
        after: list[Callable[[], Awaitable[None]]] = []

        if t == "status":
            fields["state"] = d["state"]
            if d["state"] == "running" and not row.get("started_at"):
                fields["started_at"] = store.now_iso()
        if t in ("status", "cost_update", "tool_call"):
            fields.update(self._session_fields(row))
        if t == "approval_request":
            appr = {"request_id": d["request_id"], "task_id": tid, "tool": d["tool_name"],
                    "args_summary": args_summary(d.get("input")), "scopes": d.get("scopes") or ["once"],
                    "call_id": d.get("call_id"), "requested_at": store.now_iso()}
            self._enqueue(store.op_approval_add(appr))
            fields["state"] = "awaiting_approval"
            if not chat and tid not in self._waiting and len(self._waiting) >= 2 * self._slot_limit():
                # Bound the memory held by waiting tasks (#11): the next one that would wait
                # is denied at once, with a notice, and goes on.
                after.append(lambda a=appr: self._refuse_wait(row, a))
            else:
                if not chat and tid in self._live:
                    self._live.discard(tid)
                    self._waiting.add(tid)
                    # the freed slot is offered to queued work without holding up this pump
                    after.append(self._kick_soon)
                self._arm_approval_timer(appr["request_id"])
                after.append(lambda a=appr: self._announce_approval(row, a))
        elif t == "cost_update":
            fields.update(self._charge(row, d))
        elif t == "error":
            self._last_error[tid] = {"code": d["code"], "message": d["message"]}
        elif t == "result":
            fields.update(self._result_fields(row, d))
        row.update(fields)
        self._enqueue(store.op_task(tid, **{k: v for k, v in fields.items() if not k.startswith("_")}))

        if not chat:
            await ws_frames.publish(ws_frames.event_frame(row, d), row["owner"])
        for fn in after:
            await fn()
        if t == "cost_update":
            await self._enforce_shared_limits(row)
        elif t == "result":
            await self._finish(row, d)

    def _session_fields(self, row: dict[str, Any]) -> dict[str, Any]:
        be = self.backends.get(row["backend"])
        if be is None or not be.has_task(row["task_id"]):
            return {}
        info = be.task_info(row["task_id"])
        out: dict[str, Any] = {}
        if int(info.resumable) != int(bool(row.get("resumable"))):
            out["resumable"] = int(info.resumable)
        if info.session_id and info.session_id != row.get("session_id"):
            out["session_id"] = info.session_id
        return out

    def _charge(self, row: dict[str, Any], d: dict[str, Any]) -> dict[str, Any]:
        tid = row["task_id"]
        seen = self._cost_seen.get(tid) or (row.get("cost_usd") or 0.0, row.get("tokens") or 0,
                                            row.get("turns") or 0)
        usd = d.get("total_cost_usd")
        usd = seen[0] if usd is None else max(seen[0], float(usd))
        toks = (d.get("input_tokens") or 0) + (d.get("output_tokens") or 0)
        toks = seen[1] if not toks else max(seen[1], int(toks))
        turns = seen[2] if d.get("turns") is None else max(seen[2], int(d["turns"]))
        du, dt, dn = max(0.0, usd - seen[0]), toks - seen[1], turns - seen[2]
        self._cost_seen[tid] = (usd, toks, turns)
        if du or dt or dn:
            self._enqueue(store.op_spend(row["agent_id"], row["owner"], du, dt, dn))
        out: dict[str, Any] = {"tokens": toks, "turns": turns}
        if d.get("total_cost_usd") is not None or row.get("cost_usd") is not None:
            out["cost_usd"] = round(usd, 6)
        return out

    def _result_fields(self, row: dict[str, Any], d: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {"state": d["state"], "reason": d.get("reason"),
                               "finished_at": store.now_iso(), "resumable": int(bool(d.get("resumable")))}
        if d.get("text") is not None:
            out["result_text"] = d["text"]
        if d.get("session_id"):
            out["session_id"] = d["session_id"]
        if d.get("duration_ms") is not None:
            out["elapsed_s"] = round(int(d["duration_ms"]) / 1000, 3)     # cumulative across resumes
        return out

    async def _enforce_shared_limits(self, row: dict[str, Any]) -> None:
        """Per-day caps are shared between tasks: re-check them against the LEDGER on every
        cost update and hard-stop this task when another one already spent the rest."""
        be = self.backends.get(row["backend"])
        if be is None or not be.is_active(row["task_id"]):
            return
        try:
            spec = AgentSpec.model_validate_json(row["spec_json"])
        except Exception:
            return
        await self.flush()
        checks: list[tuple[float, float]] = []
        if spec.budget.max_usd_per_day:
            checks.append((spec.budget.max_usd_per_day, store.spent_today("agent", row["agent_id"])
                           + store.reserved_by_others(row["agent_id"], exclude=row["task_id"])))
        for limit, spent in checks:
            if spent > limit:
                be.stop_for_budget(row["task_id"], BudgetVerdict("usd_per_day", limit, spent))
                return

    async def _finish(self, row: dict[str, Any], d: dict[str, Any]) -> None:
        tid = row["task_id"]
        self._live.discard(tid)
        self._waiting.discard(tid)
        self._held.pop(tid, None)
        # The money set aside for this run is settled: what it really spent is in the ledger.
        self._enqueue(store.op_reservation_release(tid))
        # Whatever was still waiting on a person can no longer be answered.
        await self.flush()
        pend = store.list_approvals(tid, pending_only=True)
        for a in pend:
            self._cancel_approval_timer(a["request_id"])
        self._enqueue(store.op_approvals_expire(tid))
        for a in pend:
            if row["kind"] != "chat":
                await ws_frames.publish(ws_frames.approval_frame(row, a, "expired"), row["owner"])
        state, reason = d["state"], d.get("reason")
        err = self._last_error.pop(tid, None)
        for fut in self._waiters.pop(tid, []):
            if not fut.done():
                fut.set_result(ChatOutcome(
                    state=state, reason=reason, text=d.get("text"),
                    error_code=(err or {}).get("code"), error_message=(err or {}).get("message"),
                    cost_usd=row.get("cost_usd")))
        if row["kind"] != "chat":
            self._audit(row, d)
            if state == "succeeded":
                await self._notify(row, "done", d)
            elif state == "failed":
                await self._notify(row, "failed", d, err)
        # A finished run frees a slot; let queued work start, and let the backend forget
        # an idle task later (it is restored from the database if someone continues it).
        self._spawn(self._after_run(tid))

    async def _after_run(self, tid: str) -> None:
        with contextlib.suppress(Exception):
            await self._kick()
        await asyncio.sleep(self.FORGET_AFTER_S)
        row = self._rows.get(tid)
        if row is not None and row["state"] in ("succeeded", "failed", "cancelled"):
            be = self.backends.get(row["backend"])
            if be is not None and be.forget_task(tid):
                self._rows.pop(tid, None)
                self._cursor.pop(tid, None)
                self._pump_locks.pop(tid, None)
                self._cost_seen.pop(tid, None)

    # -- notifications and audit ------------------------------------------------------ #

    def _audit(self, row: dict[str, Any], d: dict[str, Any]) -> None:
        """Who, which agent, approvals, cost, duration, outcome (brief: Audit)."""
        detail = json.dumps({
            "task": row["task_id"], "agent": row["agent_name"], "backend": row["backend"],
            "outcome": d["state"], "reason": d.get("reason"),
            "approvals_allowed": row["approvals_allowed"], "approvals_denied": row["approvals_denied"],
            "cost_usd_estimate": row.get("cost_usd"), "duration_s": duration_s(row),
            "turns": row.get("turns")}, separators=(",", ":"))
        accounts.log_activity("agent_task", profile_id=row["owner"] or None, subject=row["agent_name"],
                              detail=detail, category="audit")

    async def _announce_approval(self, row: dict[str, Any], appr: dict[str, Any]) -> None:
        await ws_frames.publish(ws_frames.approval_frame(row, appr, "pending"), row["owner"])
        await self._notify(row, "approval", None, extra=appr)

    async def _notify(self, row: dict[str, Any], kind: str, d: dict[str, Any] | None,
                      err: dict[str, Any] | None = None, extra: dict[str, Any] | None = None) -> None:
        """Web Push (a ping with no content) and a notice line in the originating chat."""
        if self._closing or self.hooks.shutting_down():
            return
        if self.hooks.push is not None:
            with contextlib.suppress(Exception):
                self.hooks.push(f"task_{kind}" if kind != "approval" else "approval",
                                f"task:{row['task_id']}", NOTIFY_TITLES[kind])
        tid, deliver = row.get("origin_thread_id"), self.hooks.deliver
        if not await self._thread_postable(tid):
            return
        name = row["agent_name"]
        if kind == "approval":
            tool = (extra or {}).get("tool", "a tool")
            text, level = f"**{name}** needs your approval to use `{tool}`.", "warn"
            sid = f"task:{row['task_id']}:approval:{(extra or {}).get('request_id')}"
        elif kind == "done":
            body = " ".join(((d or {}).get("text") or "").split())
            if len(body) > RESULT_PREVIEW_CHARS:
                body = body[: RESULT_PREVIEW_CHARS - 1] + "…"
            text, level = f"**{name}** finished." + (f"\n\n{body}" if body else ""), "ok"
            sid = f"task:{row['task_id']}:done:{d.get('seq') if d else ''}"
        else:
            why = (err or {}).get("message") or (d or {}).get("reason") or "it stopped"
            text, level = f"**{name}** failed: {GLOBAL_REDACTOR.redact(str(why))[:300]}", "error"
            sid = f"task:{row['task_id']}:failed:{d.get('seq') if d else ''}"
        try:
            await deliver(tid, text, metadata={"notice": {"level": level},
                                               "task_card": {"task_id": row["task_id"],
                                                             "agent_name": name, "kind": kind}},
                          source_id=sid, provisional=False, dedup_recent_window=False)
        except Exception:
            log.warning("could not post a task notice for %s", row["task_id"], exc_info=True)

    # -- control: approvals, steer, stop, resume, cancel ----------------------------------- #

    async def respond_approval(self, request_id: str, decision: str, scope: str, decided_by: str,
                               ) -> dict[str, Any]:
        """A person's answer. Exactly one answer per request wins (#34): answers to one request
        run one at a time (a per-request lock) and the decision is recorded with
        ``UPDATE ... WHERE decision IS NULL``; the loser gets 404 ``approval_not_found``."""
        gone = TaskError("approval_not_found", "That approval request is not pending any more.", 404)
        try:
            return await self._respond_approval_locked(request_id, decision, scope, decided_by, gone)
        finally:
            self._drop_appr_lock(request_id)

    def _drop_appr_lock(self, request_id: str) -> None:
        """Forget a request's lock once nobody holds or waits for it (an answer to an unknown id
        must not grow the table for ever - 4.3 review)."""
        lock = self._appr_locks.get(request_id)
        if lock is not None and not lock.locked() and not getattr(lock, "_waiters", None):
            self._appr_locks.pop(request_id, None)

    async def _respond_approval_locked(self, request_id: str, decision: str, scope: str,
                                       decided_by: str, gone: TaskError) -> dict[str, Any]:
        async with self._appr_locks[request_id]:
            await self.flush()
            appr = store.get_approval(request_id)
            if appr is None or appr["decision"] is not None:
                raise gone
            row = self._row(appr["task_id"])
            if row is None:
                raise gone
            if scope == "task" and "task" not in appr["scopes"]:
                raise TaskError("approval_scope_not_allowed", "That approval can only be given for this one call.", 422)
            if self.backends.get(row["backend"]) is None:
                raise gone
            ok = await self._decide(row, appr, decision, scope, decided_by=decided_by, record=decision)
            if not ok:
                raise gone
        done = {**appr, "decision": decision, "scope": scope, "decided_by": decided_by}
        return public_approval({**done, "decided_at": store.now_iso()})

    async def _decide(self, row: dict[str, Any], appr: dict[str, Any], decision: str, scope: str, *,
                      decided_by: str | None, record: str, why: str | None = None) -> bool:
        """Record ``record`` for a pending approval and hand ``decision`` to the backend. The
        caller holds the request's lock. False when somebody else decided first (nothing is
        changed) or the backend no longer knows the request (recorded as ``expired``)."""
        rid = appr["request_id"]
        claimed = await asyncio.to_thread(store.decide_approval, rid, record, scope, decided_by)
        if not claimed:
            return False
        self._cancel_approval_timer(rid)
        tid = row["task_id"]
        took_slot = False
        try:
            if tid in self._waiting and tid not in self._held:
                # Take the slot under the kick lock (4.3 Fable): ``_kick`` counts the free slots,
                # then awaits the reservation before ``_start`` adds its task, so an answer
                # slipping into that gap would run one task over ``max_concurrent``.
                async with self._kick_lock:
                    if len(self._live) < self._slot_limit():
                        self._waiting.discard(tid)
                        self._live.add(tid)
                        took_slot = True
            if tid in self._waiting:
                # every slot is taken: the answer waits for one (#11); _kick delivers it
                self._held.setdefault(tid, []).append((rid, decision, scope))
            else:
                be = self.backends.get(row["backend"])
                if be is None:
                    raise AgentBackendError(ErrorCode.invalid_request, "backend gone")
                await be.respond_approval(rid, decision, scope)          # type: ignore[arg-type]
        except AgentBackendError as e:
            if e.code != ErrorCode.invalid_request:
                # A passing failure (4.3 review): the backend is still waiting for an answer, so
                # recording "expired" would strand the task in awaiting_approval with its slot and
                # no timer. Undo the claim instead: the request is pending again, the task gives
                # the slot back, the timeout is re-armed, and the person may answer again.
                await asyncio.to_thread(store.undo_approval_decision, rid)
                if took_slot:
                    self._live.discard(tid)
                    self._waiting.add(tid)
                self._arm_approval_timer(rid)
                raise
            # The backend already ended this request on its own: the decision WE just recorded
            # becomes "expired" (never one somebody else recorded - that call returned False).
            await asyncio.to_thread(store.set_approval_decision, rid, "expired")
            return False
        key = "approvals_allowed" if decision == "allow" else "approvals_denied"
        row[key] = (row.get(key) or 0) + 1
        self._enqueue(store.op_task(tid, **{key: row[key]}))
        detail = {"task": tid, "tool": appr["tool"], "decision": record, "scope": scope}
        if why:
            detail["why"] = why
        accounts.log_activity("agent_approval", profile_id=decided_by or None, subject=row["agent_name"],
                              detail=json.dumps(detail, separators=(",", ":")), category="audit")
        done = {**appr, "decision": record, "scope": scope, "decided_by": decided_by}
        if row["kind"] != "chat":
            await ws_frames.publish(ws_frames.approval_frame(row, done, record), row["owner"])
        return True

    async def _deliver_held(self, tid: str) -> None:
        """A slot is free: the task that waited takes it and gets the answers held for it."""
        answers = self._held.pop(tid, [])
        self._waiting.discard(tid)
        row = self._rows.get(tid)
        be = self.backends.get(row["backend"]) if row else None
        if row is None or be is None:
            return
        self._live.add(tid)
        for rid, decision, scope in answers:
            try:
                await be.respond_approval(rid, decision, scope)          # type: ignore[arg-type]
            except AgentBackendError:
                log.info("task %s: a held approval answer was no longer wanted", tid)

    def _arm_approval_timer(self, request_id: str, after_s: float | None = None) -> None:
        """Bound every approval wait (#11): unanswered after ``agents.approval_timeout_s`` it is
        denied, recorded ``expired``, and a notice says so."""
        if self._closing:
            return
        self._cancel_approval_timer(request_id)
        delay = self.approval_timeout_s() if after_s is None else max(0.0, after_s)
        self._appr_timers[request_id] = self._spawn(self._expire_after(request_id, delay))

    def _cancel_approval_timer(self, request_id: str) -> None:
        t = self._appr_timers.pop(request_id, None)
        if t is not None and not t.done() and t is not asyncio.current_task():
            t.cancel()

    async def _expire_after(self, request_id: str, delay: float) -> None:
        await asyncio.sleep(delay)
        self._appr_timers.pop(request_id, None)
        try:
            async with self._appr_locks[request_id]:
                await self.flush()
                appr = store.get_approval(request_id)
                if appr is None or appr["decision"] is not None:
                    return
                row = self._row(appr["task_id"])
                if row is None:
                    return
                ok = await self._decide(row, appr, "deny", "once", decided_by=None, record="expired", why="timeout")
        finally:
            self._drop_appr_lock(request_id)
        if ok:
            mins = max(1, round(delay / 60)) if delay >= 60 else None
            span = f"{mins} minute{'s' if mins != 1 else ''}" if mins else f"{delay:g} seconds"
            await self._notice(row, f"Nobody answered **{row['agent_name']}**'s request to use "
                                    f"`{appr['tool']}` within {span}, so it was denied. The task goes on.",
                               "warn", f"task:{row['task_id']}:approval-expired:{request_id}")

    async def _refuse_wait(self, row: dict[str, Any], appr: dict[str, Any]) -> None:
        """Too many tasks already wait for approval (2 x agents.max_concurrent): deny this one."""
        rid = appr["request_id"]
        try:
            async with self._appr_locks[rid]:
                await self.flush()
                ok = await self._decide(row, appr, "deny", "once", decided_by=None, record="deny",
                                        why="too_many_waiting")
        finally:
            self._drop_appr_lock(rid)
        if ok:
            await self._notice(row, f"**{row['agent_name']}** asked to use `{appr['tool']}`, but too many "
                                    "tasks are already waiting for an approval, so it was denied. "
                                    "Answer the waiting ones first.",
                               "warn", f"task:{row['task_id']}:approval-refused:{rid}")

    async def _notice(self, row: dict[str, Any], text: str, level: str, sid: str) -> None:
        """A notice line in the originating chat (no push: nothing needs an answer)."""
        if self._closing or self.hooks.shutting_down() or row["kind"] == "chat":
            return
        tid = row.get("origin_thread_id")
        if not await self._thread_postable(tid):
            return
        try:
            await self.hooks.deliver(tid, text, metadata={"notice": {"level": level},
                                                          "task_card": {"task_id": row["task_id"],
                                                                        "agent_name": row["agent_name"],
                                                                        "kind": "approval"}},
                                     source_id=sid, provisional=False, dedup_recent_window=False)
        except Exception:
            log.warning("could not post a task notice for %s", row["task_id"], exc_info=True)

    def _backend_of(self, row: dict[str, Any]) -> BaseBackend:
        return self.backend_for(row["backend"])

    def _ensure_registered(self, row: dict[str, Any]) -> BaseBackend:
        """Make the backend know a task that only exists in the database (after a restart)."""
        be = self._backend_of(row)
        tid = row["task_id"]
        if not be.has_task(tid):
            spec = AgentSpec.model_validate_json(row["spec_json"])
            ctx = TaskContext(data_dir=self.data_dir, task_id=tid, owner=row["owner"] or None,
                              origin_thread_id=row["origin_thread_id"],
                              repo_path=Path(row["repo_path"]) if row["repo_path"] else None,
                              secrets=self.secrets)
            be.restore_task(tid, spec, ctx, session_id=row["session_id"], last_seq=row["last_seq"],
                            usd_so_far=row["cost_usd"] or 0.0, tokens_so_far=row["tokens"] or 0,
                            turns_so_far=row["turns"] or 0, elapsed_s_so_far=row.get("elapsed_s") or 0.0)
            self._cursor[tid] = max(self._cursor.get(tid, -1), row["last_seq"])
        return be

    def _refresh_budget(self, row: dict[str, Any], be: BaseBackend) -> None:
        spec = self._fresh_spec(row)
        if self._reserve(row, spec, wait_ok=False) == "exhausted":
            raise BudgetExhausted("usd_per_day", "This agent's budget for today is used up.")
        budget = self.effective_budget(spec, row["agent_id"], row["owner"], row["cost_usd"] or 0.0,
                                       task_id=row["task_id"])
        be.replace_spec(row["task_id"], spec.model_copy(update={"budget": budget}))
        be.update_budget(row["task_id"], budget, 0.0)

    async def interrupt(self, row: dict[str, Any]) -> None:
        be = self._ensure_registered(row)
        await be.interrupt(row["task_id"])

    async def send(self, row: dict[str, Any], message: str) -> str:
        """Steer a running task, or continue a finished one. Returns "steered" or "resumed"."""
        be = self._ensure_registered(row)
        tid = row["task_id"]
        active = be.is_active(tid)
        try:
            if not active:
                # Inside the try (4.3 Fable): _refresh_budget reserves money first and can still
                # raise after that; the reservation must not wait for the next boot sweep.
                self._refresh_budget(row, be)
                self._live.add(tid)
            await be.send(tid, message)
        except Exception:
            if not active:
                self._live.discard(tid)          # the slot was reserved for a run that never started
                store.release_reservation(tid)
            raise
        if not active:
            self._ensure_pump(tid)
            return "resumed"
        return "steered"

    async def resume(self, row: dict[str, Any], message: str | None = None) -> None:
        be = self._ensure_registered(row)
        try:
            self._refresh_budget(row, be)        # reserves first, may raise after (see send)
            self._live.add(row["task_id"])
            await be.resume(row["task_id"], message)
        except Exception:
            self._live.discard(row["task_id"])   # same: a failed resume must not hold a slot
            store.release_reservation(row["task_id"])
            raise
        self._ensure_pump(row["task_id"])

    async def cancel(self, row: dict[str, Any]) -> None:
        tid = row["task_id"]
        if row["state"] == "queued" and not self._backend_has(row):
            # never reached a backend (waiting for a slot, or held for a human's Send)
            await self._cancel_unstarted(row)
            return
        be = self._ensure_registered(row)
        await be.cancel(tid)
        self._ensure_pump(tid)

    def _backend_has(self, row: dict[str, Any]) -> bool:
        be = self.backends.get(row["backend"])
        return bool(be is not None and be.has_task(row["task_id"]))

    async def _cancel_unstarted(self, row: dict[str, Any], *, reason: str = "cancelled") -> None:
        tid = row["task_id"]
        seq = self._cursor.get(tid, -1) + 1
        await self._handle(tid, ResultEvent(task_id=tid, ts=time.time(), seq=seq, state=TaskState.cancelled,
                                            reason=reason, resumable=False))

    async def release(self, row: dict[str, Any]) -> dict[str, Any]:
        """The human's Send for a task held in ``queued`` (an advisor handoff card)."""
        if row["hold"] != "send":
            raise TaskError("task_state_conflict", "The task cannot do that in its current state.")
        store.update_task(row["task_id"], hold=None)
        row["hold"] = None
        await ws_frames.publish(ws_frames.update_frame(row), row["owner"])
        await self._kick()
        return store.get_task(row["task_id"]) or row

    async def abort_chat(self, thread_id: str) -> bool:
        """Stop the unified chat turn running on a thread (the composer's Stop). True if one was."""
        be = self.backends.get("openclaw")
        if be is None or not be.is_active(thread_id):
            return False
        await be.interrupt(thread_id)
        return True

    async def wait_for_terminal(self, tid: str, timeout: float | None = None) -> ChatOutcome:
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._waiters[tid].append(fut)
        row = self._row(tid)
        if row is not None and row["state"] in ("succeeded", "failed", "cancelled") and not self._is_running(row):
            self._waiters[tid].remove(fut)
            return ChatOutcome(state=row["state"], reason=row["reason"], text=row["result_text"])
        return await asyncio.wait_for(fut, timeout)

    def _is_running(self, row: dict[str, Any]) -> bool:
        be = self.backends.get(row["backend"])
        return bool(be is not None and be.is_active(row["task_id"]))

    # -- recovery ---------------------------------------------------------------------- #

    async def restore(self) -> int:
        """Re-attach to tasks the last process left unfinished."""
        n = 0
        for row in store.nonterminal_tasks():
            tid = row["task_id"]
            if row["state"] == "queued":
                continue                                    # waiting for a slot or a human: still valid
            self._rows[tid] = row
            self._cursor[tid] = max(row["last_seq"], store.last_seq(tid))
            try:
                be = self._ensure_registered(row)
            except Exception as e:
                log.warning("task %s cannot be re-registered (%s)", tid, e)
                be = None
            seq = self._cursor[tid] + 1
            resumable = bool(row["session_id"]) and be is not None
            await self._handle(tid, ResultEvent(
                task_id=tid, ts=time.time(), seq=seq, state=TaskState.cancelled, reason="restart",
                session_id=row["session_id"], resumable=resumable))
            if be is not None and be.has_task(tid):
                # the backend continues numbering after OUR synthetic result, not on top of it
                be.forget_task(tid)
                self._ensure_registered(self._rows[tid])
            n += 1
        if n:
            log.info("agent tasks: %d task(s) were running when DisPatch stopped; they are now "
                     "cancelled (resumable when the backend kept a session)", n)
        return n

    # -- retention ------------------------------------------------------------------------ #

    async def purge_now(self) -> int:
        days = int(store.get_setting("agents.retention_days") or 0)
        await self.flush()
        ids = await asyncio.to_thread(store.purge, days)
        for tid in ids:
            await asyncio.to_thread(self._delete_workspace, tid)
            self._rows.pop(tid, None)
        if ids:
            log.info("agent tasks: purged the transcript of %d task(s) older than %d days", len(ids), days)
        return len(ids)

    def _delete_workspace(self, tid: str) -> None:
        try:
            ws = existing_workspace(self.data_dir, tid)
        except WorkspaceError:
            ws = None
        try:
            if ws is not None:
                cleanup_workspace(ws)
            base = self.data_dir / "agents" / tid
            if base.is_dir():
                shutil.rmtree(base, ignore_errors=True)
        except Exception:
            log.warning("could not remove the workspace of task %s", tid, exc_info=True)

    async def purge_loop(self, every_s: float = 6 * 3600) -> None:
        while True:
            with contextlib.suppress(Exception):
                await self.purge_now()
            await asyncio.sleep(every_s)

    # -- support bundle ----------------------------------------------------------------------- #

    def support_summary(self) -> dict[str, Any]:
        """No prompts, no instructions, no events, no secrets (docs/agents.md)."""
        out = store.redacted_summary()
        # Per backend: how many tasks it holds in memory and in which state - not the spec
        # (names, MCP addresses, seat ids) that the adapter's own support_dump() would add.
        backends: dict[str, Any] = {}
        for name, b in self.backends.items():
            tasks = (b.support_dump().get("tasks") or {}).values()
            states: dict[str, int] = {}
            for t in tasks:
                states[t["state"]] = states.get(t["state"], 0) + 1
            backends[name] = {"in_memory": sum(states.values()), "states": states}
        out["backends"] = backends
        # 4.3: a leak of slots, held answers or reservations shows here.
        out["limits"] = {"defaults": self.limit_defaults(), "approval_timeout_s": self.approval_timeout_s(),
                         "slots": self._slot_limit(), "tasks_running": len(self._live),
                         "tasks_waiting_for_approval": len(self._waiting),
                         "answers_held_for_a_slot": sum(len(v) for v in self._held.values()),
                         "approval_timers": len(self._appr_timers)}
        return GLOBAL_REDACTOR.redact_obj(out)

    # -- unified dispatch: OpenClaw chat turns ----------------------------------------------------- #

    async def run_chat_turn(self, *, thread_id: str, agent_seat: str, text: str, model: str | None = None,
                            thinking: str | None = None, timeout_s: float | None = None,
                            owner: str = "") -> ChatOutcome:
        """One OpenClaw chat turn as a task (``agents.unified_dispatch`` on).

        A chat thread is a long-lived task whose id IS the thread id, so the OpenClaw session
        key is exactly the one the legacy path uses (``agent:<seat>:<thread>``). The first turn
        starts the task; later turns send a follow-up on the same session.
        """
        seat = agent_seat
        opts = {"agent_id": seat}
        if thinking:
            opts["thinking"] = thinking
        spec = AgentSpec(backend="openclaw", name=seat, model=model, backend_options=opts,
                         budget=Budget(max_wall_clock_s=timeout_s) if timeout_s else Budget())
        row = store.get_task(thread_id)
        be = self.backend_for("openclaw")
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._waiters[thread_id].append(fut)
        try:
            if row is None:
                row = store.create_task(
                    task_id=thread_id, agent_id=f"openclaw:{seat}", agent_name=seat, backend="openclaw",
                    owner=owner, kind="chat", state="queued", spec_json=spec.model_dump_json(),
                    prompt=None, origin_thread_id=thread_id)
                self._rows[thread_id] = row
                self._cursor.setdefault(thread_id, -1)
                ctx = TaskContext(data_dir=self.data_dir, task_id=thread_id, origin_thread_id=thread_id,
                                  secrets=self.secrets)
                await be.start_task(spec, text, ctx)
                self._ensure_pump(thread_id)
            else:
                self._rows[thread_id] = row
                be = self._ensure_registered(row)
                be.patch_spec(thread_id, model=model, backend_options=opts,
                              budget=spec.budget)
                be.reset_clock(thread_id)                    # the timeout is per turn, not per thread
                if be.is_active(thread_id):
                    raise TaskError("task_state_conflict", "The task cannot do that in its current state.")
                if be.task_info(thread_id).resumable:
                    await be.send(thread_id, text)
                else:
                    # The last turn failed or was stopped for good, so the backend will not
                    # resume it. The session KEY is deterministic (agent:<seat>:<thread>), so
                    # starting the task again under the same id continues the same conversation.
                    be.forget_task(thread_id)
                    self._cursor[thread_id] = -1
                    self._cost_seen.pop(thread_id, None)
                    fresh = {"state": "queued", "reason": None, "finished_at": None, "last_seq": -1,
                             "cost_usd": None, "tokens": 0, "turns": 0, "elapsed_s": 0.0}
                    row.update(fresh)
                    store.update_task(thread_id, **fresh)
                    ctx = TaskContext(data_dir=self.data_dir, task_id=thread_id,
                                      origin_thread_id=thread_id, secrets=self.secrets)
                    await be.start_task(spec, text, ctx)
                self._ensure_pump(thread_id)
            return await asyncio.wait_for(fut, timeout=(timeout_s + 30) if timeout_s else None)
        except asyncio.CancelledError:
            with contextlib.suppress(Exception):
                await be.interrupt(thread_id)
            raise
        except TimeoutError:
            with contextlib.suppress(Exception):
                await be.interrupt(thread_id)
            return ChatOutcome(state="failed", reason="timeout", error_code="timeout",
                               error_message="the agent did not answer in time")
        finally:
            with contextlib.suppress(ValueError):
                self._waiters[thread_id].remove(fut)

    # -- unified dispatch: advisor handoff cards ------------------------------------------------------ #

    def seat_agent(self, seat: str) -> dict[str, Any]:
        """A virtual agent row for an OpenClaw seat named in a ``[[handoff:seat|brief]]`` marker."""
        spec = AgentSpec(backend="openclaw", name=seat, backend_options={"agent_id": seat})
        return {"id": f"openclaw:{seat}", "name": seat, "spec": spec.model_dump(mode="json")}

    async def propose_handoff(self, req: dict[str, Any]) -> dict[str, Any] | None:
        """An advisor handoff card exists: mirror it as a task in ``queued`` + hold ``send``."""
        if not unified_dispatch_enabled():
            return None
        if store.task_by_advisor_request(req["id"]) is not None:
            return None
        agent = self.seat_agent(req["agent"])
        row = store.create_task(
            agent_id=agent["id"], agent_name=agent["name"], backend="openclaw", owner=_install_owner_key(),
            kind="handoff", state="queued", hold="send", spec_json=json.dumps(agent["spec"]),
            prompt=req.get("brief"), origin_thread_id=req.get("thread_id"),
            origin_message_id=req.get("card_message_id"), advisor_request_id=req["id"])
        self._rows[row["task_id"]] = row
        await ws_frames.publish(ws_frames.update_frame(row), row["owner"])
        return row

    async def dismiss_handoff(self, request_id: str) -> None:
        row = store.task_by_advisor_request(request_id)
        if row is not None and row["state"] == "queued":
            self._rows[row["task_id"]] = row
            await self._cancel_unstarted(row, reason="dismissed")

    async def run_handoff(self, request_id: str | None, seat: str, message: str, timeout_s: float,
                          *, thread_id: str | None = None, kind: str = "handoff") -> str:
        """The advisor's ``ask_agent`` seam, run as a visible task. Returns the agent's final text
        or raises the same family of errors the CLI path raises (the advisor handles them)."""
        row = store.task_by_advisor_request(request_id) if request_id else None
        agent = self.seat_agent(seat)
        if row is None:
            row = await self.dispatch(agent=agent, prompt=message, owner=_install_owner_key(),
                                      origin_thread_id=thread_id, kind=kind,
                                      advisor_request_id=request_id, post_card=False, hold="send")
        # The advisor owns the human's Send; by the time it asks us to run, it was pressed.
        spec = AgentSpec.model_validate_json(row["spec_json"])
        spec = spec.model_copy(update={"budget": Budget(max_wall_clock_s=timeout_s)})
        store.update_task(row["task_id"], hold=None, prompt=message, spec_json=spec.model_dump_json())
        row = store.get_task(row["task_id"]) or row
        tid = row["task_id"]
        if row["state"] in ("succeeded", "failed", "cancelled"):
            raise TaskError("task_state_conflict", "The task cannot do that in its current state.")
        self._rows[tid] = row
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._waiters[tid].append(fut)
        try:
            await self._kick()
            outcome: ChatOutcome = await asyncio.wait_for(fut, timeout=timeout_s + 60)
        except (TimeoutError, asyncio.CancelledError):
            be = self.backends.get(row["backend"])
            if be is not None and be.has_task(tid):
                with contextlib.suppress(Exception):
                    await be.interrupt(tid)
            raise
        finally:
            with contextlib.suppress(ValueError):
                self._waiters[tid].remove(fut)
        if outcome.state != "succeeded":
            raise TaskError(outcome.error_code or "agent_backend_rejected",
                            outcome.error_message or outcome.reason or "the agent did not finish", 502)
        return outcome.text or ""


def _install_owner_key() -> str:
    """Handoff cards belong to the install's Owner (the advisor serves the owner)."""
    owner = accounts.get_owner()
    return owner.id if owner is not None else "owner"


def _gateway_configured() -> bool:
    try:
        from . import gateway_ws
        return bool(gateway_ws.gateway_token())
    except Exception:
        return False


# --------------------------------------------------------------------------- #
# Process-wide instance
# --------------------------------------------------------------------------- #

manager: TaskManager | None = None
_refs = 0
_hooks = Hooks()


async def _stop(task: asyncio.Task) -> None:
    """Cancel ``task`` and wait for it - unless it belongs to another event loop (a test that
    opens several clients runs each lifespan on its own loop), which cannot be awaited here."""
    if task.done():
        return
    task.cancel()
    if task.get_loop() is asyncio.get_running_loop():
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await task


def bind(hooks: Hooks) -> None:
    """main.py hands over its plumbing once, at import (see llm_api.bind)."""
    global _hooks
    _hooks = hooks
    if manager is not None:
        manager.hooks = hooks


def get_manager() -> TaskManager:
    if manager is None:
        raise RuntimeError("the agent task manager is not running")
    return manager


async def startup() -> TaskManager:
    """Start (or join) the process's task manager. Counted, because the test client runs the
    app's lifespan once per client; in production there is exactly one."""
    global manager, _refs
    _refs += 1
    if manager is not None:
        return manager
    store.reset_for_tests()
    mgr = TaskManager(config.DATA_DIR, hooks=_hooks)
    if (os.environ.get("DISPATCH_AGENTS_FAKE") or "").strip() in ("1", "true"):
        from .agents.fake import FakeBackend
        mgr.register_backend("fake", FakeBackend())
    manager = mgr
    await mgr.startup()
    return mgr


async def shutdown() -> None:
    global manager, _refs
    _refs = max(0, _refs - 1)
    if _refs > 0:
        return
    mgr, manager = manager, None
    if mgr is not None:
        await mgr.shutdown()


__all__ = [
    "BACKEND_LABELS",
    "TERMINAL_STATES",
    "ChatOutcome",
    "Hooks",
    "SecretError",
    "TaskError",
    "TaskManager",
    "args_summary",
    "bind",
    "get_manager",
    "manager",
    "public_agent",
    "public_approval",
    "public_task",
    "shutdown",
    "startup",
    "unified_dispatch_enabled",
]
