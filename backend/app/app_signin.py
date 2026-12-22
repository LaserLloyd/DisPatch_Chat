"""Sign-in on an app's own address, and launch tickets between addresses.

The session cookie is host-only and ``SameSite=Strict`` (``people_api._set_cookie``), so a
browser that signed in to DisPatch under one address carries no session to another: the
tailnet name instead of ``localhost``, an IP instead of a name, http instead of https. A link
that opens an app page (``/apps/<id>/``) or a tool page (``/tools/<id>/``) in its own tab at
such an address used to end on a page whose only exit was DisPatch's home.

Two pieces, both generic (they live in the gate and the launcher, never inside an app):

**The portal** (``GET /auth/portal``). When the gate refuses a person's navigation to an app
or tool page (no session there, or a profile that may not open it), the browser is sent to a
sign-in page ON THE SAME ORIGIN that remembers where it was going: profile tiles, then PIN or
password through the existing ``POST /api/auth/login`` / ``/api/auth/switch`` (the same
throttle, no second credential path), then back to the page. The return target is validated
here (:func:`safe_next`): a path on this origin under an app or tool prefix, nothing else.
A link may carry a profile hint (``?dp_profile=<id or name>``) that only preselects a tile.

**The handoff** (``POST /api/auth/handoff``, ``GET /auth/handoff``,
``POST /api/auth/handoff/redeem``). A signed-in DisPatch tab that opens such a page at another
address asks for a launch ticket: 256 random bits, kept hashed, single use, 60 seconds, bound
to the profile, the page and the exact target origin. Only a live session that could open the
page right now gets one, and only for an origin this install answers to. The tab opens
``<origin>/auth/handoff?next=...#ticket=...`` (the ticket rides in the fragment, which no
server or proxy log sees); that page's script posts the ticket to the redeem route on its own
origin, which mints a normal session exactly as a sign-in does and sends the browser on.
Anything wrong (expired, used, another origin) ends on the portal with the profile
preselected: a ticket failing never does worse than asking for the PIN.

Never done here, on purpose: a cookie with a ``Domain``, a weaker ``SameSite``, or any way to
become signed in on another address without either the profile's credential or a ticket a
live session of that profile asked for seconds ago.
"""

from __future__ import annotations

import hashlib
import html
import logging
import re
import secrets
import threading
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from . import accounts, auth, auth_attempts, people_api, policy
from .contracts import errors

log = logging.getLogger("dispatch.app_signin")
router = APIRouter()

PORTAL_PATH = "/auth/portal"
HANDOFF_PATH = "/auth/handoff"
#: The query key a pinned link may carry to preselect a profile tile. A hint, never a
#: credential: it is stripped from the return target and only ever picks a tile.
HINT_PARAM = "dp_profile"

#: The pages a return target (and a launch ticket) may name: an app's or a static tool's own
#: page tree. Ids as ``tools.ID_RE`` / ``apps_loader.ID_RE`` define them.
_PAGE_RE = re.compile(r"\A/(apps|tools)/([a-z0-9-]{1,40})/")
_NEXT_MAX = 1024
_HINT_RE = re.compile(r"\A[^\x00-\x1f\x7f<>\"'&]{1,64}\Z")

#: Headers both pages carry. No inline script or style: the scripts are files under /static.
_PAGE_CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
             "font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; "
             "frame-ancestors ")


# --------------------------------------------------------------------------- #
# The return target
# --------------------------------------------------------------------------- #


def _plain_page_path(value: str) -> bool:
    """Is ``value`` a bare path (+ optional query) under an app or tool prefix? No scheme,
    no host, no backslash, no control character, no empty, ``.`` or ``..`` segment."""
    if not value.startswith("/") or value.startswith("//"):
        return False
    if "\\" in value or any(ord(ch) < 0x20 or ord(ch) == 0x7f for ch in value):
        return False
    try:
        parts = urlsplit(value)
    except ValueError:
        return False
    if parts.scheme or parts.netloc:
        return False
    path = value.split("#", 1)[0].split("?", 1)[0]
    if not _PAGE_RE.match(path):
        return False
    segs = path.split("/")[1:]
    if any(seg in (".", "..") for seg in segs):
        return False
    return "" not in segs[:-1]                        # only the last may be empty (a trailing slash)


def safe_next(raw: Any) -> str | None:
    """The validated return target, or None: a path on THIS origin under ``/apps/<id>/`` or
    ``/tools/<id>/``, with its query (minus the profile hint) and no fragment.

    Refused: anything with a scheme or a host (``//host``, ``/\\host``, ``https:...``), a
    backslash, a control character, a ``..`` segment, and every percent-encoded spelling of
    those: the value must pass as written AND after each further decoding, because a proxy
    or a browser may decode once more than we do."""
    if not isinstance(raw, str) or not raw or len(raw) > _NEXT_MAX:
        return None
    seen = raw
    for _ in range(4):
        if not _plain_page_path(seen):
            return None
        decoded = unquote(seen)
        if decoded == seen:
            break
        seen = decoded
    else:
        return None                                   # still changing: nothing honest is nested so deep
    base = raw.split("#", 1)[0]
    path, _, query = base.partition("?")
    if query:
        try:
            pairs = [(k, v) for k, v in parse_qsl(query, keep_blank_values=True)
                     if k != HINT_PARAM]
        except ValueError:
            return None
        query = urlencode(pairs)
    return path + (f"?{query}" if query else "")


def page_ref(next_path: str) -> tuple[str, str] | None:
    """("app" | "tool", id) of a validated return target."""
    m = _PAGE_RE.match(next_path or "")
    if m is None:
        return None
    return ("app" if m.group(1) == "apps" else "tool", m.group(2))


def clean_hint(raw: Any) -> str:
    """A profile hint fit to print into the page (an id or a name), or ''."""
    if not isinstance(raw, str):
        return ""
    raw = raw.strip()
    return raw if _HINT_RE.match(raw) else ""


# --------------------------------------------------------------------------- #
# Origins
# --------------------------------------------------------------------------- #


def norm_origin(raw: Any) -> str | None:
    """``scheme://host[:port]`` in one spelling (lower case, default port dropped), or None
    when ``raw`` is not a bare http(s) origin."""
    if not isinstance(raw, str) or not raw or len(raw) > 300:
        return None
    try:
        u = urlsplit(raw.strip())
        port = u.port
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
        return None
    if u.path not in ("", "/") or u.query or u.fragment:
        return None
    host = u.hostname.lower().rstrip(".")
    if ":" in host:
        host = f"[{host}]"
    if port is not None and port != (443 if u.scheme == "https" else 80):
        host = f"{host}:{port}"
    return f"{u.scheme}://{host}"


def request_origin(request: Request) -> str | None:
    """The origin this request was made to, as the browser names it: the scheme the request
    arrived with (through our proxy or not) and its Host."""
    host = (request.headers.get("host") or "").strip()
    if not host:
        return None
    return norm_origin(f"{'https' if policy.request_is_https(request) else 'http'}://{host}")


def _host_is(request: Request, origin: str) -> bool:
    """Is the request's Host the host of ``origin``? (Port spelling normalised by scheme.)"""
    scheme = origin.split("://", 1)[0]
    return norm_origin(f"{scheme}://{(request.headers.get('host') or '').strip()}") == origin


def _configured_page_origins() -> set[str]:
    """Origins an Admin wrote down as DisPatch pages: a URL tool whose address (``url`` or
    ``remote_url``) is itself an app or tool page ON ONE OF THIS MACHINE'S OWN NAMES.

    The name must be exactly ours (:func:`policy.host_is_exactly_ours`); only the port is
    taken from the tool (DisPatch behind a second Serve port, say). A URL tool is an Admin's
    to write, but the names this install answers to are the Owner's (``allowed_hosts`` is a
    host setting): a tool pointed at another server must never make that server a place an
    Owner's ticket goes, or a second Admin could collect an Owner session there, and a tool
    pointed at another DisPatch would hand this install's tickets to that install's owner."""
    from . import tools
    out: set[str] = set()
    try:
        rows = tools.load_tools()
    except Exception:
        return out
    for t in rows:
        if t.kind != "url" or not t.enabled:
            continue
        for raw in (t.url, t.remote_url):
            if not raw:
                continue
            try:
                u = urlsplit(raw)
            except ValueError:
                continue
            if _PAGE_RE.match(u.path or ""):
                o = norm_origin(f"{u.scheme}://{u.netloc}")
                if o and policy.host_is_exactly_ours(urlsplit(o).hostname):
                    out.add(o)
    return out


def _listen_port(request: Request) -> int | None:
    """The port this server process listens on (the socket the request arrived at; a proxy
    in front of us connects to the same one)."""
    try:
        return int((request.scope.get("server") or (None, None))[1])
    except (TypeError, ValueError):
        return None


#: Where each session cookie has been presented: token -> origin. A host-only cookie lives
#: on one origin, so a session seen at an origin is proof that somebody signed in THERE, to
#: THIS install. In memory only: after a restart an address is known again once it is used.
_seen: dict[str, str] = {}
_SEEN_MAX = 4096
_seen_lock = threading.Lock()


def note_session_origin(token: str | None, request: Request) -> None:
    """Called by the gate for every request that carries a live session."""
    if not token or token in _seen:
        return
    origin = request_origin(request)
    if origin is None:
        return
    with _seen_lock:
        while len(_seen) >= _SEEN_MAX:                 # oldest first; never any lookup on this path
            _seen.pop(next(iter(_seen)))
        _seen[token] = origin


def _signed_in_there(origin: str, profile_id: str) -> bool:
    """Does ``profile_id`` have a session (live, or locked and still resumable) that was
    used at ``origin``?"""
    with _seen_lock:
        tokens = [t for t, o in _seen.items() if o == origin]
    found = False
    dead = []
    for t in tokens:
        pr = policy.for_session(auth.get_session(t) or auth.get_held(t))
        if pr is None:
            dead.append(t)                             # ended since: forget it
        elif pr.profile_id == profile_id:
            found = True
            break
    if dead:
        with _seen_lock:
            for t in dead:
                _seen.pop(t, None)
    return found


def _asked_over_https(request: Request) -> bool:
    """Is the asking tab on https? The proxy's word (``request_is_https``) or the browser's
    own: the Origin header it sends with every POST, which the gate's CSRF check has already
    required to equal the Host. Either saying https is enough to refuse a downgrade."""
    if policy.request_is_https(request):
        return True
    return (request.headers.get("origin") or "").strip().lower().startswith("https://")


def _browser_on_host(request: Request) -> bool:
    """Is the browser on the DisPatch computer itself? A direct loopback connection, or one
    through our proxy from an address that is this machine's own. Only then does
    ``localhost`` in that browser mean this install: on a phone it is the phone."""
    client = getattr(request, "client", None)
    peer = client.host if client else ""
    if policy.is_loopback_origin(peer, policy.proxied_request(request)):
        return True
    ip = (policy.request_quota_ip(request) or "").strip()
    return bool(ip) and (policy.ip_is_loopback(ip) or policy.host_is_exactly_ours(ip))


def origin_known(origin: str, request: Request, profile_id: str) -> bool:
    """May a launch ticket for ``profile_id`` be sent to ``origin``? A ticket is a
    credential, so "this name might be us" is not enough (the Host allow-list's patterns,
    the hostname under any tailnet and ``*.suffix``, are NOT used here). Exactly:

    * loopback, over http, on the port this server listens on, and only for a browser
      that is on this computer (elsewhere ``localhost`` is that device, not us);
    * an exact name or address of this machine (hostname, interface address, the public
      URL's host, an exact ``allowed_hosts`` entry): over https on the default port, or over
      plain http on our own port when the asking session is itself on plain http (a ticket
      never moves a session from TLS to an unencrypted LAN name);
    * the origin of a URL tool an Admin pointed at a DisPatch page;
    * an origin where this same profile already has a session: it signed in there, to
      this install, with its own credential.

    A ticket for anywhere else would hand a session to whoever serves that address."""
    try:
        u = urlsplit(origin)
        host, port = (u.hostname or "").lower(), u.port
    except ValueError:
        return False
    if not host:
        return False
    listen = _listen_port(request)
    if host == "localhost" or policy.ip_is_loopback(host):
        return (u.scheme == "http" and listen is not None and (port or 80) == listen
                and _browser_on_host(request))
    if policy.host_is_exactly_ours(host):
        if u.scheme == "https" and port is None:
            return True
        if (u.scheme == "http" and listen is not None and (port or 80) == listen
                and not _asked_over_https(request)):
            return True
        # Another port on one of our own names: only where an Admin pointed a URL tool at a
        # DisPatch page there (DisPatch behind a second Serve port), and never a downgrade
        # from TLS to plain http. (_configured_page_origins keeps our own names only.)
        return origin in _configured_page_origins() and (
            u.scheme == "https" or not _asked_over_https(request))
    return _signed_in_there(origin, profile_id)


# --------------------------------------------------------------------------- #
# May this profile open the page?
# --------------------------------------------------------------------------- #

_TEMPLATES = {"app": "/apps/{app_id}/{rel:path}", "tool": "/tools/{tool_id}/{rel:path}"}


def may_open(principal: policy.Principal, next_path: str, request: Request) -> bool:
    """Would the gate and the page's own route let ``principal`` open ``next_path`` now?
    The same two decisions a real navigation gets: the route's declared requirement
    (``policy.authorize``), then the app's or tool's own rule."""
    from . import apps_loader, route_policy, tools
    ref = page_ref(next_path)
    if ref is None or principal.kind != "profile":
        return False
    kind, ref_id = ref
    path = next_path.split("?", 1)[0]
    req = route_policy.requirement_for("GET", _TEMPLATES[kind], path)
    if req is None or not policy.authorize(principal, req).allowed:
        return False
    pol = policy.Policy(principal)
    if kind == "app":
        return apps_loader.page_allowed(ref_id, pol, request)
    return tools.page_allowed(ref_id, pol)


# --------------------------------------------------------------------------- #
# The pages
# --------------------------------------------------------------------------- #


def _asset(path: str) -> str:
    """``/static/...`` with its current ``?v=`` (the service worker's table), so the page
    never pins a version this module would have to be edited to move."""
    try:
        from . import main
        v = main._static_versions().get(path)
        if not v:
            # Not a startup-graph file (the two page scripts, portal.css): its own mtime,
            # so an updated file is never answered from a browser's heuristic cache.
            v = f"{int((main.FRONTEND_DIR / path.removeprefix('/static/')).stat().st_mtime):x}"
    except Exception:
        v = None
    return f"{path}?v={v}" if v else path


def _page(title: str, body: str, *, status: int = 200, frame: str = "'none'") -> HTMLResponse:
    doc = ('<!DOCTYPE html>\n<html lang="en"><head><meta charset="UTF-8">'
           '<meta name="viewport" content="width=device-width, initial-scale=1">'
           '<meta name="robots" content="noindex">'
           f'<title>{html.escape(title)}</title>'
           '<link rel="icon" href="/static/favicon.svg">'
           '<script src="/static/ui-theme/ui-theme.js" data-themes="glacier,midnight-gold,forest,paper,'
           'daylight,purple,slate,high-contrast,high-contrast-light,electric-yellow,laserlloyd,'
           'laserlloyd-light,night-red" data-default="glacier" data-storage-key="dispatch-palette"></script>'
           '<link rel="stylesheet" href="/static/ui-theme/ui-components.css">'
           f'<link rel="stylesheet" href="{_asset("/static/theme.css")}">'
           f'<link rel="stylesheet" href="{_asset("/static/app.css")}">'
           f'<link rel="stylesheet" href="{_asset("/static/profiles.css")}">'
           '<link rel="stylesheet" href="/static/ui-theme/ui-theme.css">'
           '<link rel="stylesheet" href="/static/ui-theme/adapters/dispatch-extra.css">'
           f'<link rel="stylesheet" href="{_asset("/static/portal.css")}">'
           f'</head><body class="portal-body">{body}</body></html>\n')
    resp = HTMLResponse(doc, status_code=status)
    resp.headers["Content-Security-Policy"] = _PAGE_CSP + frame
    resp.headers["Cache-Control"] = "no-store"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Robots-Tag"] = "noindex"
    return resp


_PORTAL_CODES = ("signin_required", "permission_denied")


def portal_url(next_path: str | None, *, hint: str = "", code: str = "") -> str:
    q: list[tuple[str, str]] = []
    if next_path:
        q.append(("next", next_path))
    if hint:
        q.append(("profile", hint))
    if code in _PORTAL_CODES:
        q.append(("code", code))
    return PORTAL_PATH + (f"?{urlencode(q)}" if q else "")


def wants_portal(request: Request) -> bool:
    """A person opening an app or tool PAGE in a tab of its own: a GET for a document
    (``/`` or ``.html``) that accepts HTML and is not being framed. A script, an asset fetch
    and a page inside DisPatch's own pane keep the answers they always had."""
    if request.method != "GET":
        return False
    path = request.scope["path"]          # as the router matched it (main._path_of)
    if not path.startswith(("/apps/", "/tools/")) or not path.endswith(("/", ".html")):
        return False
    if "text/html" not in (request.headers.get("accept") or ""):
        return False
    # No Sec-Fetch-Dest (a plain-http LAN address, an older browser) may still be DisPatch's
    # own pane: the portal page itself then shows the short note instead of a sign-in.
    dest = (request.headers.get("sec-fetch-dest") or "").lower()
    return dest in ("", "document")


def portal_redirect(request: Request, code: str) -> Response | None:
    """The answer for a refused page navigation: on to the sign-in portal of this origin,
    carrying the page as the return target. None when this is not such a navigation (or the
    path is not one a return target may name): the caller keeps its own refusal."""
    if not wants_portal(request):
        return None
    raw = request.url.path + (f"?{request.url.query}" if request.url.query else "")
    target = safe_next(raw)
    if target is None:
        return None
    hint = clean_hint(request.query_params.get(HINT_PARAM))
    why = "signin_required" if code == "signin_required" else "permission_denied"
    resp = RedirectResponse(portal_url(target, hint=hint, code=why), status_code=303)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@router.get(PORTAL_PATH, include_in_schema=False)
async def portal_page(request: Request, next: str | None = None, profile: str | None = None,
                      code: str | None = None):
    """The sign-in page of THIS origin. ``next`` is honoured only when :func:`safe_next`
    passes it; otherwise the page signs in and goes to DisPatch's home."""
    target = safe_next(next) if next else None
    hint = clean_hint(profile)
    why = code if code in _PORTAL_CODES else "signin_required"
    body = (
        f'<main class="portal" id="portal" data-next="{html.escape(target or "/", quote=True)}" '
        f'data-profile="{html.escape(hint, quote=True)}" data-code="{why}" '
        f'data-page="{"1" if target else ""}">'
        '<div class="lock-card portal-card">'
        '<h1 class="portal-title" id="portal-title">Sign in to open this page</h1>'
        '<p class="lock-sub" id="portal-sub">Pick your profile. You go straight to the page after signing in.</p>'
        '<div class="lock-tiles portal-tiles" id="portal-tiles"></div>'
        '<p class="portal-links"><a class="portal-home" id="portal-home" href="/" target="_top">Open DisPatch</a></p>'
        '<noscript><p class="lock-sub">This page needs JavaScript. Open DisPatch and sign in there, '
        'then open the page again.</p></noscript>'
        '</div></main>'
        f'<script type="module" src="{_asset("/static/js/portal-page.js")}"></script>')
    # Framable by this origin only: a browser that sends no fetch metadata may be showing
    # this inside DisPatch's own pane, where the script draws a note, never a sign-in.
    return _page("DisPatch: sign in", body, frame="'self'")


@router.get(HANDOFF_PATH, include_in_schema=False)
async def handoff_page(request: Request, next: str | None = None, profile: str | None = None):
    """Where a launch ticket lands. The ticket is in the URL fragment, so this request
    carries none of it; the page's script redeems it and moves on, or falls back to the
    portal."""
    target = safe_next(next) if next else None
    hint = clean_hint(profile)
    fallback = portal_url(target, hint=hint)
    body = (
        f'<main class="portal" id="handoff" data-next="{html.escape(target or "", quote=True)}" '
        f'data-profile="{html.escape(hint, quote=True)}" '
        f'data-portal="{html.escape(fallback, quote=True)}">'
        '<div class="lock-card portal-card">'
        '<p class="lock-sub" id="handoff-note">Opening the page…</p>'
        '<div class="portal-actions" id="handoff-actions" hidden></div>'
        f'<noscript><p class="lock-sub"><a href="{html.escape(fallback, quote=True)}">Sign in</a></p></noscript>'
        '</div></main>'
        f'<script type="module" src="{_asset("/static/js/handoff-page.js")}"></script>')
    return _page("DisPatch", body)


# --------------------------------------------------------------------------- #
# Launch tickets
# --------------------------------------------------------------------------- #

TICKET_TTL_S = 60.0
_TICKET_BYTES = 32                       # 256 bits
_MAX_TICKETS = 512
#: Unspent tickets one profile may have at a time (a launch uses one within a second).
_MAX_PER_PROFILE = 8
#: Tickets one session may ask for in a minute (each launch needs one).
MINT_LIMIT = 30


@dataclass(frozen=True)
class _Ticket:
    profile_id: str
    epoch: int
    kind: str                            # app | tool
    ref_id: str
    origin: str                          # the exact origin it may be redeemed on
    next: str
    persistent: bool                     # the minting session's remember flag
    session_token: str                   # the minting session (must still be live at redeem)
    expires: float                       # time.monotonic()


_tickets: dict[str, _Ticket] = {}        # sha256(ticket) -> record; the ticket itself is never kept
_tickets_lock = threading.Lock()


def _hash(ticket: str) -> str:
    return hashlib.sha256(ticket.encode("utf-8", "replace")).hexdigest()


def _now() -> float:
    return time.monotonic()


def _store(rec: _Ticket) -> str:
    ticket = secrets.token_urlsafe(_TICKET_BYTES)
    now = _now()
    with _tickets_lock:
        for k in [k for k, v in _tickets.items() if v.expires <= now]:
            _tickets.pop(k, None)
        # One profile's tickets push out only its own (oldest first), never another's.
        mine = [k for k, v in _tickets.items() if v.profile_id == rec.profile_id]
        for k in mine[:max(0, len(mine) - _MAX_PER_PROFILE + 1)]:
            _tickets.pop(k, None)
        while len(_tickets) >= _MAX_TICKETS:
            _tickets.pop(next(iter(_tickets)))
        _tickets[_hash(ticket)] = rec
    return ticket


def _peek(ticket: str) -> _Ticket | None:
    """The unexpired record behind ``ticket``, left in place."""
    if not isinstance(ticket, str) or not ticket:
        return None
    with _tickets_lock:
        rec = _tickets.get(_hash(ticket))
    if rec is None or rec.expires <= _now():
        return None
    return rec


def _spend(ticket: str) -> bool:
    """Remove the ticket. True for exactly one caller: of two presentations of one ticket,
    only the first gets it (single use)."""
    if not isinstance(ticket, str) or not ticket:
        return False
    with _tickets_lock:
        rec = _tickets.pop(_hash(ticket), None)
    return rec is not None and rec.expires > _now()


def reset_for_tests() -> None:
    with _tickets_lock:
        _tickets.clear()
    with _seen_lock:
        _seen.clear()


def _problem(status: int, code: str, message: str | None = None, **extra: Any) -> JSONResponse:
    env = errors.envelope(code, status=status, message=message)
    resp = JSONResponse({"detail": env["message"], "error": env, **extra}, status_code=status)
    resp.headers["Cache-Control"] = "no-store"
    return resp


def _no_store(body: dict) -> JSONResponse:
    resp = JSONResponse(body)
    resp.headers["Cache-Control"] = "no-store"
    return resp


class HandoffIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=1, max_length=2048)


@router.post("/api/auth/handoff")
async def handoff_mint(request: Request, payload: HandoffIn):
    """A launch ticket for one app or tool page at another address of this install.

    Only for a live, unlocked profile session (a locked, held or idle-locked one is nobody
    to the gate and gets nothing here), only for a page that session could open right now,
    and only towards an origin that is exactly this install (:func:`origin_known`).

    A refusal that names a ``reason`` (not a page, this same origin, an unknown origin)
    means the address is not ours to sign in to; the launcher then opens it untouched."""
    pr = policy.of(request).principal
    sess = getattr(request.state, "session", None)
    live = (pr.kind == "profile" and pr.via == "cookie" and pr.profile_id
            and sess is not None and pr.session_token)
    if not live:
        return _problem(401, "signin_required", "Sign in to continue.")
    wait = auth_attempts.rate_ok(f"handoff:{_hash(pr.session_token)[:24]}", limit=MINT_LIMIT)
    if wait > 0:
        return auth_attempts.refusal_response(auth_attempts.AttemptRefused(wait))
    try:
        u = urlsplit(payload.url.strip())
    except ValueError:
        return _problem(400, "handoff_refused", reason="not_a_page")
    origin = norm_origin(f"{u.scheme}://{u.netloc}") if u.scheme and u.netloc else None
    target = safe_next(u.path + (f"?{u.query}" if u.query else ""))
    ref = page_ref(target) if target else None
    if origin is None or target is None or ref is None:
        return _problem(400, "handoff_refused", reason="not_a_page")
    if origin == request_origin(request):
        # The page is on the address this tab is signed in on: the cookie already goes there.
        return _problem(400, "handoff_refused", reason="same_origin")
    if not origin_known(origin, request, pr.profile_id):
        log.info("handoff: no ticket for an origin that is not exactly this install")
        return _problem(403, "handoff_refused", reason="origin_unknown")
    # From here on the origin is ours, so the answer may name the profile: the launcher
    # passes it on as the sign-in portal's hint.
    who = {"profile_id": pr.profile_id}
    if not may_open(pr, target, request):
        return _problem(403, "permission_denied", "Your profile may not open that page.", **who)
    prof = pr.profile or accounts.get_profile(pr.profile_id)
    if prof is None:
        return _problem(401, "signin_required", "Sign in to continue.")
    ticket = _store(_Ticket(profile_id=prof.id, epoch=prof.epoch, kind=ref[0], ref_id=ref[1],
                            origin=origin, next=target, persistent=bool(sess.persistent),
                            session_token=pr.session_token, expires=_now() + TICKET_TTL_S))
    accounts.log_activity("handoff_ticket", profile_id=prof.id,
                          subject=f"{policy.request_quota_ip(request)}", detail=f"{ref[0]}:{ref[1]}"[:80])
    land = f"{origin}{HANDOFF_PATH}?{urlencode([('next', target), ('profile', prof.id)])}"
    return _no_store({"ok": True, "ticket": ticket, "handoff_url": land, "next": target,
                      "origin": origin, "profile_id": prof.id, "expires_in": int(TICKET_TTL_S)})


class RedeemIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticket: str = Field(min_length=1, max_length=256)
    next: str = Field(min_length=1, max_length=_NEXT_MAX)
    #: The person pressed "Continue as <name>" on the landing page.
    confirmed: bool = False


class _AskFirst(Exception):
    """The ticket is good but the person has not said yes yet. Raised out of the throttled
    check so the attempt counts as neither a success (which would clear the address's
    failure count for PIN guesses) nor a failure."""


def _check_ticket(request: Request, payload: RedeemIn, out: dict) -> bool:
    """Everything a ticket must still be when it is presented, and who this browser is on
    the target origin. On success ``out`` gets the record, the profile and ``state``:

    ``already``  the browser has a live session of the same profile here: nothing to mint;
    ``confirm``  the browser is not known as this profile's: the person must say yes first
                 (the ticket is NOT spent yet; signalled by raising :class:`_AskFirst`);
    ``mint``     sign this browser in.

    A ticket that fails any check is spent by that attempt. ``out["reason"]`` is for the
    audit line, never the client."""
    rec = _peek(payload.ticket)
    if rec is None:
        out["reason"] = "unknown_used_or_expired"
        return False

    def refuse(reason: str) -> bool:
        _spend(payload.ticket)
        out["reason"] = reason
        return False

    origin = norm_origin(request.headers.get("origin"))
    if origin is None or origin != rec.origin or not _host_is(request, rec.origin):
        return refuse("wrong_origin")
    bound_host = urlsplit(rec.origin).hostname or ""
    if (bound_host == "localhost" or policy.ip_is_loopback(bound_host)) and not _browser_on_host(request):
        return refuse("wrong_origin")                # "localhost" claimed from another device
    if payload.next != rec.next:
        return refuse("wrong_page")
    prof = accounts.get_profile(rec.profile_id)
    if prof is None or prof.disabled or prof.epoch != rec.epoch:
        return refuse("profile_changed")
    minted_by = policy.for_session(auth.get_session(rec.session_token))
    if minted_by is None or minted_by.profile_id != prof.id:
        return refuse("session_ended")               # signed out, locked or switched since
    if not may_open(policy.profile_principal(prof), rec.next, request):
        return refuse("not_allowed_now")

    # Whose browser is this, on THIS origin? A ticket is a link somebody could pass on, so
    # it never turns a browser that is someone else's into the ticket's profile (login
    # CSRF), and it never signs in a browser nobody has vouched for without a yes.
    cookie = request.cookies.get(policy.SESSION_COOKIE)
    live_here = policy.for_session(auth.get_session(cookie))
    held_here = policy.for_session(auth.get_held(cookie)) if live_here is None else None
    here = live_here or held_here
    if here is not None and here.profile_id != prof.id:
        return refuse("other_profile_here")
    if live_here is not None:
        if not _spend(payload.ticket):
            out["reason"] = "unknown_used_or_expired"
            return False
        out.update(rec=rec, profile=prof, state="already")
        return True
    vouched = held_here is not None or auth.remembered_for(
        prof.id, session_token=cookie, device_id=people_api.device_hash_of(request))
    if not vouched and not payload.confirmed:
        out.update(rec=rec, profile=prof, state="confirm")
        raise _AskFirst()
    if not _spend(payload.ticket):
        out["reason"] = "unknown_used_or_expired"
        return False
    out.update(rec=rec, profile=prof, state="mint")
    return True


@router.post("/api/auth/handoff/redeem")
async def handoff_redeem(request: Request, payload: RedeemIn):
    """Turn a launch ticket into a session on THIS origin (the one it was minted for).

    The ticket is the credential, so the call goes through the credential throttle like a
    PIN does, and a session is minted the way every sign-in mints one
    (``people_api.session_response``: host-only Strict cookie, the remember flag of the
    session that asked for the ticket, the per-profile session cap).

    Three good answers: ``{"ok": true}`` with a new session; ``{"ok": true, "already": true}``
    when this browser is that profile here already (no new session, nothing replaced); and
    ``{"ok": false, "confirm": true, "profile": ...}`` when the browser is not known as that
    profile's: the landing page asks "Continue as <name>?" and sends ``confirmed``. A browser
    signed in here as ANOTHER profile is refused: switching profile takes that profile's
    credential (the portal), never a link."""
    out: dict[str, Any] = {}
    try:
        ok = auth_attempts.guarded_verify(request, scope="handoff", subject="handoff",
                                          verify=lambda: _check_ticket(request, payload, out))
    except auth_attempts.AttemptRefused as e:
        return auth_attempts.refusal_response(e)
    except _AskFirst:
        ok = True
    ip = policy.request_quota_ip(request)
    if not ok:
        log.info("handoff: ticket refused (%s)", out.get("reason", "?"))
        accounts.log_activity("handoff_failed", subject=f"{ip}", detail=str(out.get("reason", ""))[:80],
                              category="audit")
        return _problem(401, "handoff_invalid")
    rec: _Ticket = out["rec"]
    prof: accounts.Profile = out["profile"]
    who = people_api.public_profile(prof)
    if out["state"] == "confirm":
        return _no_store({"ok": False, "confirm": True, "next": rec.next, "profile": who})
    if out["state"] == "already":
        return _no_store({"ok": True, "already": True, "next": rec.next, "profile": who})
    persistent = rec.persistent and auth.load().remember_days > 0
    body = {"ok": True, "next": rec.next, "profile": who,
            "role": prof.role.value, "protected": prof.protected}
    resp = people_api.session_response(request, body, prof, persistent=persistent)
    if resp.status_code != 200:
        return resp                                   # e.g. 429 too_many_sessions: no session
    accounts.log_activity("login", profile_id=prof.id, subject=f"{ip}", detail="handoff")
    resp.headers["Cache-Control"] = "no-store"
    return resp
