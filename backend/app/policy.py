"""The policy engine: principals, declared requirements, one decision function.

Before 3.0 access control was four mechanisms (a global middleware with a default-
allow path deny-list, ~100 in-handler guards, FastAPI dependencies on some routers,
and per-action checks in the WebSocket handler) with eight re-implementations of
"is this the operator?". Now there is exactly one question - *may this principal
satisfy this requirement?* - answered by :func:`authorize`, and exactly one place
every route and WebSocket action declares its answer (``app/route_policy.py``).
``tests/test_route_table.py`` fails the build if a route is missing from it.

Principals (4.0)
----------------
``profile``    a signed-in person: an Admin (the first one is *protected*), a User or a
               Basic profile - or, on an unsigned device, the lock-target default profile
               (:func:`unsigned`, ``via="default"``)
``machine``    an agent, cron or the image rig, holding named :class:`MachineScope`s.
               Identity is a *credential* (the install's ``api_token``). Network
               position - being on loopback - only counts while the owner leaves
               ``machine_loopback_trust`` on (the default for installs upgraded from
               2.x, which have on-box crons); it is never a role.
``open``       a brand-new install with no owner and no PIN, reached from this
               machine. Everything is allowed - exactly the 2.x "no PIN" behaviour -
               until the owner account is created (``POST /api/auth/setup``).

Nobody (4.0): an unsigned device on an install whose lock target is the profile list (or
whose default profile is gone) is :func:`nobody` - not a principal kind but the absence of
one (``kind="none"``). It holds nothing; every non-public route answers it 401
``signin_required`` and the client shows the sign-in screen with the profile tiles. The 3.x
``anonymous`` guest and device binding are gone, and so is the Restricted tier: a Basic
profile is an ordinary profile whose role holds fewer permissions (``contracts.permissions``),
refused only by the named permission a route or handler asks for.
"""

from __future__ import annotations

import functools
import threading
from collections import OrderedDict
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

from fastapi import HTTPException, Request
from starlette.routing import Match, Mount

from . import accounts, auth, config
from .contracts.permissions import (
    MACHINE_DEFAULT_SCOPES,
    TOOL_PREFIX,
    MachineScope,
    Permission,
    Role,
)
from .contracts.permissions import (
    effective_permissions as _table_permissions,
)

SESSION_COOKIE = "lc_session"
DEVICE_COOKIE = "lc_device"

#: What a caller is told when its profile lacks the permission a route needs.
DENIED_DETAIL = "Your profile does not have permission to do that."


# --------------------------------------------------------------------------- #
# Requirements (what a route declares)
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Requirement:
    """What one route (or WebSocket action) demands. Exactly one shape per route."""

    permission: str | None = None          # a Permission value, or None
    machine: tuple[str, ...] = ()          # MachineScope values that may also call it
    public: bool = False                   # no credential needed (explicit PUBLIC marker)
    authenticated: bool = False            # any signed-in profile, whatever its role
    #: The role may lack ``permission`` and still reach the handler, which then MUST
    #: narrow the answer to what the principal may see (only the characters
    #: ``characters.may_use`` allows, only the tools its ``use_tools:<id>`` grants name).
    scoped: bool = False
    note: str = ""
    #: What a signed-in person is told when the route is machine-only.
    denied_detail: str = ""
    #: 4.0 ownership: which owned thing the route's path parameter names, and so which owner
    #: check the handler runs - ``thread`` | ``message`` | ``character`` | ``file`` | ``task``
    #: - or ``none: <why>`` for a parameter that is not a per-profile resource. Set from
    #: ``route_policy.OWNER_SCOPED``; ``tests/test_route_table.py`` fails a parameterised
    #: route without it.
    owner_scoped: str = ""
    #: 4.3 host tier: the route runs code, reads files or exposes a secret of the computer
    #: DisPatch runs on, so only the protected Admin (the Owner) may call it
    #: (``Principal.is_host``). ``authorize`` refuses everyone else with 403 ``host_owner_only``,
    #: machines included, and a host route never lets a non-holder through as ``scoped``.
    host: bool = False

    @property
    def machine_only(self) -> bool:
        return self.permission is None and bool(self.machine) and not self.public \
            and not self.authenticated

    def describe(self) -> dict:
        d: dict[str, Any] = {}
        if self.public:
            d["public"] = True
        if self.permission:
            d["permission"] = self.permission
        if self.authenticated:
            d["authenticated"] = True
        if self.machine:
            d["machine"] = list(self.machine)
        if self.scoped:
            d["scoped"] = True
        if self.owner_scoped:
            d["owner_scoped"] = self.owner_scoped
        if self.host:
            d["host"] = True
        if self.note:
            d["note"] = self.note
        return d


PUBLIC = Requirement(public=True)


def R(permission: Permission | str | None = None, *, machine: Iterable[MachineScope | str] = (),
      scoped: bool = False, note: str = "", host: bool = False) -> Requirement:
    perm = permission.value if isinstance(permission, Permission) else permission
    return Requirement(permission=perm,
                       machine=tuple(m.value if isinstance(m, MachineScope) else m for m in machine),
                       scoped=scoped, note=note, host=host)


def public(note: str) -> Requirement:
    """An explicit PUBLIC marker. The note says WHY no credential is needed."""
    return Requirement(public=True, note=note)


AUTHENTICATED = Requirement(authenticated=True)


# --------------------------------------------------------------------------- #
# Principals
# --------------------------------------------------------------------------- #


def is_lock_target(profile: accounts.Profile | None,
                   cfg: auth.SecurityConfig | None = None) -> bool:
    """Is ``profile`` the current lock target - the default profile every unsigned device
    and every lock lands on (``lock_target: default_profile`` + ``default_profile: <id>``
    in security.yaml)? Such a profile is shared by everyone who can reach the port, so the
    lock-target fence (``contracts.permissions.LOCK_TARGET_FENCE``) applies to it."""
    if profile is None:
        return False
    cfg = cfg or auth.load()
    return cfg.lock_target == "default_profile" and bool(cfg.default_profile) \
        and cfg.default_profile == profile.id


def default_picture(profile: accounts.Profile | None,
                    cfg: auth.SecurityConfig | None = None) -> str:
    """The picture a profile wears while it has none of its own: ``"mark"`` (the DisPatch app
    mark, drawn inline by the client) for the install's default profile - the shared one a
    fresh install names "DisPatch" - whether or not it is the lock target right now; ``""``
    for everyone else (the client draws the initial)."""
    if profile is None:
        return ""
    cfg = cfg or auth.load()
    return "mark" if cfg.default_profile and cfg.default_profile == profile.id else ""


def effective_permissions(profile: accounts.Profile,
                          cfg: auth.SecurityConfig | None = None) -> frozenset[str]:
    """The profile's role table (``contracts.permissions.effective_permissions``: defaults +
    grants within the grantable column - denies; an Admin holds everything) with the
    lock-target fence applied when ``profile`` is the current lock target."""
    return _table_permissions(profile.role, profile.grants, profile.denies,
                              lock_target=is_lock_target(profile, cfg))


@dataclass(frozen=True)
class Principal:
    kind: str                                   # profile | machine | open (| none: nobody)
    role: str | None = None                     # a Role value: admin | user | basic (None for machine)
    profile_id: str | None = None
    name: str = ""
    permissions: frozenset[str] = frozenset()
    machine_scopes: frozenset[str] = frozenset()
    session_token: str | None = None
    device_id: str | None = None
    via: str = ""                               # cookie | default | api_token | loopback | callback | open | unsigned
    profile: accounts.Profile | None = field(default=None, compare=False, repr=False)
    #: The first Admin (accounts.Profile.protected). An open install counts as protected too.
    protected: bool = False

    # -- classification ---------------------------------------------------- #
    @property
    def is_machine(self) -> bool:
        return self.kind == "machine"

    @property
    def is_admin(self) -> bool:
        """An Admin session (protected or not), or an open install. (3.x ``is_operator``.)"""
        return self.kind == "open" or self.role == Role.ADMIN.value

    @property
    def is_protected(self) -> bool:
        """THE protected first Admin (3.x ``is_owner``), or an open install."""
        return self.kind == "open" or (self.kind == "profile" and self.protected)

    @property
    def is_host(self) -> bool:
        """May run host-level things (4.3 host tier: the coding harness, the local file viewer,
        the MailForge/practice proxies, copying a host file into a chat): the protected Admin
        or an open install. Never a machine, never a second Admin."""
        return self.is_protected

    @property
    def signed_in(self) -> bool:
        return self.kind in ("profile", "open")

    # -- decisions ---------------------------------------------------------- #
    def can(self, permission: Permission | str) -> bool:
        p = permission.value if isinstance(permission, Permission) else permission
        if self.kind == "open":
            return True
        if self.kind == "machine":
            return False
        if p in self.permissions:
            return True
        # use_tools:<id> is satisfied by the blanket use_tools too.
        return p.startswith(TOOL_PREFIX) and Permission.USE_TOOLS.value in self.permissions

    def has_scope(self, scope: MachineScope | str) -> bool:
        s = scope.value if isinstance(scope, MachineScope) else scope
        return self.kind == "machine" and s in self.machine_scopes

    def summary(self) -> dict:
        return {"kind": self.kind, "role": self.role, "protected": self.protected,
                "profile_id": self.profile_id, "name": self.name, "via": self.via,
                "permissions": sorted(self.permissions) if self.kind != "open" else ["*"]}


def nobody(device_id: str | None = None) -> Principal:
    """No principal: an unsigned device with no lock-target default profile to land on (or a
    capability URL, which carries its own credential). Holds nothing."""
    return Principal(kind="none", name="", device_id=device_id, via="unsigned")


def open_principal() -> Principal:
    return Principal(kind="open", role=Role.ADMIN.value, name="Owner", via="open", protected=True)


def machine_principal(via: str, scopes: Iterable[str] | None = None) -> Principal:
    sc = frozenset(scopes) if scopes is not None else frozenset(s.value for s in MACHINE_DEFAULT_SCOPES)
    return Principal(kind="machine", name="machine", machine_scopes=sc, via=via)


def profile_principal(profile: accounts.Profile, *, token: str | None = None,
                      device_id: str | None = None, via: str = "cookie") -> Principal:
    return Principal(kind="profile", role=profile.role.value, profile_id=profile.id, name=profile.name,
                     permissions=effective_permissions(profile), session_token=token,
                     device_id=device_id, via=via, profile=profile, protected=profile.protected)


def for_session(sess: Any, device_id: str | None = None) -> Principal | None:
    """The principal behind a live auth session (None = the session is not valid)."""
    if sess is None:
        return None
    token = getattr(sess, "token", None)
    pid = getattr(sess, "profile_id", None)
    if pid is None:
        # A session minted before accounts existed (or before the owner row was
        # created): the Owner. With no owner row yet it is an owner with no profile.
        owner = accounts.get_protected_admin()
        if owner is None:
            return Principal(kind="profile", role=Role.ADMIN.value, name="Owner",
                             permissions=_table_permissions(Role.ADMIN),
                             session_token=token, device_id=device_id, via="cookie",
                             protected=True)
        return profile_principal(owner, token=token, device_id=device_id)
    prof = accounts.get_profile(pid)
    if prof is None or prof.disabled or prof.epoch != getattr(sess, "epoch", 0):
        return None
    return profile_principal(prof, token=token, device_id=device_id)


def unsigned(cfg: auth.SecurityConfig | None = None) -> Principal | None:
    """Who an unsigned device is (4.0, BUILD-PLAN-v2 §1.4): the lock-target default profile,
    or nobody.

    With ``lock_target: default_profile`` and a ``default_profile`` that exists and is
    enabled -> that profile, as a ``profile`` principal with ``via="default"`` (shared by
    everyone who reaches the port: the lock-target fence keeps agents and voice cloning off
    it). Otherwise ``None``: the caller shows the sign-in screen with the profile tiles.
    No device binding is consulted (4.0 removes it). The five unsigned sites ask it: main
    ``auth_gate``, ``websocket_endpoint`` (handshake and re-check), the extensions thread
    socket and ``_session_live_fn``."""
    cfg = cfg or auth.load()
    if cfg.lock_target != "default_profile" or not cfg.default_profile:
        return None
    prof = accounts.get_profile(cfg.default_profile)
    if prof is None or prof.disabled:
        return None
    if prof.has_pin or prof.has_password:
        # A PIN an Admin set on the default profile afterwards is honoured: unsigned devices
        # get the sign-in screen instead of opening it without the PIN.
        return None
    if prof.role is Role.ADMIN:
        # Both writers refuse this pairing (auth.check_lock_target, profiles_service.change_role);
        # should any other path produce it, no unsigned device is ever an Admin.
        return None
    return profile_principal(prof, via="default")


# --------------------------------------------------------------------------- #
# Decisions
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Decision:
    allowed: bool
    status: int = 200
    code: str = ""
    detail: str = ""
    scoped: bool = False
    required: str = ""


ALLOW = Decision(True)

#: The refusal a host-tier route gives a caller that holds its permission but is not the Owner
#: (``contracts/error_catalog.json`` ``host_owner_only``; the in-handler second locks raise the
#: same text so the catalog's pattern maps them to the same code).
HOST_DETAIL = "Only the Owner can do this, because it runs programs or reads files on the DisPatch computer."
HOST_DENIED = Decision(False, 403, "host_owner_only", HOST_DETAIL, required="host")


def authorize(principal: Principal, req: Requirement) -> Decision:
    """The one decision function. Pure: no I/O, no request."""
    if req.public:
        return ALLOW
    if principal.kind == "open":
        return Decision(True, scoped=False)
    need = req.permission or (",".join(req.machine) if req.machine else "")
    if principal.kind == "machine":
        # 4.3 host tier: never a machine, whatever scope a row might list by mistake.
        if not req.host and any(principal.has_scope(m) for m in req.machine):
            return ALLOW
        return Decision(False, 403, "machine_scope_denied",
                        "This API key is not allowed to call that endpoint.", required=need)
    if principal.kind == "none":
        return Decision(False, 401, "signin_required", "Sign in to continue.",
                        required=need or "authenticated")
    if req.authenticated:
        if principal.signed_in:
            return HOST_DENIED if req.host and not principal.is_host else ALLOW
        return Decision(False, 403, "permission_denied", DENIED_DETAIL, required="authenticated")
    if req.permission is None:
        # machine-only route, or a declaration bug: no human role satisfies it.
        return Decision(False, 403, "agents_only" if req.machine else "route_undeclared",
                        (req.denied_detail or "Only agents may call this.") if req.machine
                        else "This endpoint has no access policy.", required=need)
    if principal.can(req.permission):
        if req.host and not principal.is_host:
            return HOST_DENIED
        return ALLOW
    if req.scoped and not req.host:
        return Decision(True, scoped=True)
    return Decision(False, 403, "permission_denied", DENIED_DETAIL, required=req.permission)


# --------------------------------------------------------------------------- #
# Per-request handle: request.state.policy
# --------------------------------------------------------------------------- #


class Policy:
    """What a handler holds. Everything it needs to ask, nothing it can change."""

    def __init__(self, principal: Principal, scoped: bool = False) -> None:
        self.principal = principal
        self.scoped = scoped            # the gate let a non-holder through a scoped route

    # compat names for the old booleans
    @property
    def machine(self) -> bool:
        return self.principal.is_machine

    @property
    def operator(self) -> bool:
        """Compat name: an Admin (``Principal.is_admin``)."""
        return self.principal.is_admin

    def can(self, permission: Permission | str) -> bool:
        return self.principal.can(permission)

    def require(self, permission: Permission | str, detail: str | None = None) -> None:
        if not self.principal.can(permission):
            raise denied(self.principal, permission, detail)

    def require_protected(self) -> None:
        """Only the protected first Admin (3.x ``require_owner``)."""
        if not self.principal.is_protected:
            raise denied(self.principal, "protected_admin")

    def can_use_tool(self, tool_id: str) -> bool:
        """Blanket ``use_tools`` or an explicit ``use_tools:<id>`` grant (Admins only in 4.0:
        tool panels are never in a User's or Basic profile's column)."""
        return self.principal.can(tool_permission(tool_id))


def tool_permission(tool_id: str) -> str:
    return f"{TOOL_PREFIX}{tool_id}"


def denied(principal: Principal, required: Permission | str, detail: str | None = None) -> HTTPException:
    req = required.value if isinstance(required, Permission) else required
    exc = HTTPException(403, detail or DENIED_DETAIL)
    exc.required_permission = req          # type: ignore[attr-defined]
    return exc


def of(request: Request) -> Policy:
    """The Policy for ``request``. Derived from the gate's verdict when the
    middleware ran; otherwise re-derived from the cookies alone (a router mounted
    on a bare app must still fail closed)."""
    state = request.state
    pol = getattr(state, "policy", None)
    if pol is not None:
        return pol
    # No gate ran (a router on a bare app, a unit test handing over a stub request):
    # honour the 2.x flags if something set them, else derive from the cookies.
    if getattr(state, "machine", False):
        pol = Policy(machine_principal("state"))
    else:
        cfg = auth.load()
        if not claimed(cfg):
            pol = Policy(open_principal())
        else:
            sess = getattr(state, "session", None) or auth.get_session(
                request.cookies.get(SESSION_COOKIE))
            pol = Policy(for_session(sess) or unsigned(cfg) or nobody())
    try:
        state.policy = pol
    except Exception:
        pass
    return pol


def connection_principal(conn: Any, cfg: auth.SecurityConfig | None = None) -> Principal | None:
    """Who a connection the HTTP gate never saw (an app's WebSocket) is: by its session
    cookie ONLY. Never a machine (no API key is read), never the lock-target default
    profile (a socket that acts as somebody needs that somebody's session).

    On an install nobody has claimed yet: the open principal, but only for this computer by
    a loopback Host name (``local_setup_of``, the predicate ``/ws`` uses); else None.
    None = refuse the connection."""
    cfg = cfg or auth.load()
    if not claimed(cfg):
        return open_principal() if local_setup_of(conn, method="WS") else None
    dev_tok = conn.cookies.get(DEVICE_COOKIE)
    device_id = auth.device_hash(dev_tok) if dev_tok and 16 <= len(dev_tok) <= 128 else None
    return for_session(auth.get_session(conn.cookies.get(SESSION_COOKIE)), device_id)


def require_permission(permission: Permission | str):
    """FastAPI dependency: ``Depends(require_permission(Permission.MANAGE_SETTINGS))``.

    The gate already enforced the declared requirement before the handler ran; this
    is the same sentence stated a second time at the handler (defence in depth, and
    the way a router mounted on a bare app declares its own lock)."""
    perm = permission

    def dependency(request: Request) -> None:
        of(request).require(perm)
    dependency.required_permission = perm.value if isinstance(perm, Permission) else perm  # type: ignore[attr-defined]
    return dependency


# --------------------------------------------------------------------------- #
# Installation state
# --------------------------------------------------------------------------- #


def claimed(cfg: auth.SecurityConfig | None = None) -> bool:
    """Has this installation been claimed - a PIN, or an owner with a password?

    An owner row alone does not claim it: for a PIN-only install the row is just a
    mirror of security.yaml's PIN, so deleting that file (the documented "remove the
    lock" recovery) must open the install again."""
    cfg = cfg or auth.load()
    if cfg.pin_set:
        return True
    owner = accounts.get_owner()
    return bool(owner is not None and owner.has_password)


def allow_open_install() -> bool:
    """``DISPATCH_ALLOW_OPEN_INSTALL=1``: keep the 2.x "no PIN means open to the LAN"
    behaviour on an unclaimed install. Off by default."""
    return str(config.env("ALLOW_OPEN_INSTALL", "") or "").strip().lower() in ("1", "true", "yes", "on")


def is_loopback_origin(request_client_host: str | None, proxied: bool) -> bool:
    """A request from a process on THIS machine (a browser on the host, curl): the
    peer is loopback and no proxy stands between us and the real client."""
    return ip_is_loopback(request_client_host or "") and not proxied


def _host_name(host_header: str | None) -> str:
    """The name part of a Host header (no port, no IPv6 brackets), lower case."""
    host = (host_header or "").strip().lower()
    if host.startswith("["):
        return host[1:].split("]", 1)[0]
    return host.rsplit(":", 1)[0] if host.count(":") == 1 else host


def loopback_host(host_header: str | None) -> bool:
    """Did the client address us by a loopback name - ``localhost``, ``127.x``, ``[::1]``,
    any port? A DNS-rebinding page (``evil.example`` re-pointed at 127.0.0.1) still sends
    its own name, which is how it is told apart from a browser on this machine."""
    name = _host_name(host_header)
    return name == "localhost" or name == "::1" or ip_is_loopback(name)


_SAFE = frozenset({"GET", "HEAD", "OPTIONS"})


def local_setup_request(host_header: str | None, origin: str | None, sec_fetch_site: str | None,
                        peer: str | None, proxied: bool, *, method: str = "POST") -> bool:
    """May this request act on an install nobody has claimed yet? (4.3, #2)

    The one predicate the HTTP gate, ``/ws`` and the extension socket share. Without
    ``DISPATCH_ALLOW_OPEN_INSTALL`` the caller must be this machine - a loopback peer with no
    proxy in front - AND have addressed us by a loopback Host name. With the switch on the
    Host is not checked (an open LAN install, by the owner's choice). Either way a request
    that is not a plain read (``method`` other than GET/HEAD/OPTIONS; a WebSocket handshake
    passes ``"WS"``) needs an Origin that is absent or equal to the Host, and a
    ``Sec-Fetch-Site`` that is not ``cross-site`` / ``same-site``: another site's page must
    never drive the open install."""
    if not allow_open_install():
        if not is_loopback_origin(peer, proxied):
            return False
        if not loopback_host(host_header):
            return False
    if (method or "").upper() not in _SAFE:
        if origin is not None:
            from urllib.parse import urlparse
            o = urlparse(origin).netloc.lower()
            h = (host_header or "").strip().lower()
            if not o or not h or o != h:
                return False
        if (sec_fetch_site or "").strip().lower() in ("cross-site", "same-site"):
            return False
    return True


def local_setup_of(request: Any, *, method: str | None = None) -> bool:
    """:func:`local_setup_request` for a Starlette Request or WebSocket."""
    headers = request.headers
    client = getattr(request, "client", None)
    return local_setup_request(
        headers.get("host"), headers.get("origin"), headers.get("sec-fetch-site"),
        client.host if client else "",
        any(headers.get(h) for h in PROXY_MARKER_HEADERS),
        method=method or getattr(request, "method", "GET"))


# --------------------------------------------------------------------------- #
# Route lookup
# --------------------------------------------------------------------------- #

_lookup_lock = threading.Lock()


class RouteIndex:
    """Resolves (method, concrete path) -> (route path template, Requirement)."""

    def __init__(self, app: Any) -> None:
        self.app = app
        self._cache: OrderedDict[tuple[str, str], tuple[str | None, Requirement | None]] = OrderedDict()

    def match(self, method: str, path: str) -> tuple[str | None, Requirement | None]:
        key = (method, path)
        with _lookup_lock:
            hit = self._cache.get(key)
            if hit is not None:
                self._cache.move_to_end(key)
                return hit
        out = self._match(method, path)
        from . import extensions
        if extensions.owns_path(path):
            # An add-on route's requirement depends on what the add-on declared (4.0: the
            # voice_lab tier while it registers owned clones): never cached.
            return out
        with _lookup_lock:
            self._cache[key] = out
            while len(self._cache) > 4096:
                self._cache.popitem(last=False)
        return out

    def _match(self, method: str, path: str) -> tuple[str | None, Requirement | None]:
        from . import route_policy
        scope = {"type": "http", "path": path, "method": method, "root_path": "", "headers": []}
        partial = None
        for route in self.app.router.routes:
            m, _ = route.matches(scope)
            if m is Match.FULL:
                if isinstance(route, Mount):
                    return route.path, route_policy.requirement_for_mount(route.path, path)
                tmpl = getattr(route, "path", None)
                return tmpl, route_policy.requirement_for(method, tmpl, path)
            if m is Match.PARTIAL and partial is None:
                partial = route
        if partial is not None and not isinstance(partial, Mount):
            # The path exists but not for this method (the app will answer 405). Apply
            # the requirement the route declares for its OTHER methods, so a stranger
            # is refused the same way and learns nothing from the status code.
            tmpl = getattr(partial, "path", None)
            for other in sorted(getattr(partial, "methods", None) or ()):
                req = route_policy.requirement_for(other, tmpl, path)
                if req is not None:
                    return tmpl, req
            return tmpl, None
        # No route at all. App-shaped paths (/apps, /api/apps, a mounted app's legacy
        # prefix) are still refused to a caller who may not use apps, rather than 404'd.
        req = route_policy.requirement_for_unmatched(method, path)
        return (None, req) if req is not None else (None, None)


# --------------------------------------------------------------------------- #
# Small helpers shared by the gate
# --------------------------------------------------------------------------- #



# --------------------------------------------------------------------------- #
# Where a request came from (shared by the gate, the sign-in routes and the quotas)
# --------------------------------------------------------------------------- #

#: Every header a reverse proxy in front of us is known to stamp. Presence is all that
#: is read: a proxy (a TLS terminator, tailnet Serve) makes a REMOTE caller's socket
#: peer look like 127.0.0.1, so "the peer is loopback" only means "on this box" once
#: no forwarding header is present. Forging one on a genuine local call can only
#: tighten a check, never loosen one.
PROXY_MARKER_HEADERS = (
    "x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-host",
    "x-forwarded-proto", "via", "tailscale-headers-info",
    "tailscale-user-login", "tailscale-user-name", "tailscale-user-profile-pic",
)


def proxied_request(request: Request) -> bool:
    return any(request.headers.get(h) for h in PROXY_MARKER_HEADERS)


def ip_is_loopback(host: str) -> bool:
    """Is ``host`` a loopback ADDRESS (127.0.0.0/8, ::1, an IPv4-mapped 127.x)? Parsed, never
    prefix-matched: a DNS name such as ``127.0.0.1.nip.io`` is a name, not loopback (4.3 INT-3:
    the prefix test let a rebinding page claim an unclaimed install)."""
    import ipaddress
    if not host:
        return False
    try:
        addr = ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        return False
    mapped = getattr(addr, "ipv4_mapped", None)
    return bool(addr.is_loopback or (mapped is not None and mapped.is_loopback))


@functools.lru_cache(maxsize=32)
def _proxy_networks(spec: tuple[str, ...]) -> tuple:
    import ipaddress
    import logging
    nets = []
    for item in spec:
        try:
            nets.append(ipaddress.ip_network(item.strip(), strict=False))
        except ValueError:
            logging.getLogger("dispatch.policy").warning(
                "trusted_proxies: %r is not an address or CIDR range; ignored", item)
    return tuple(nets)


def trusted_proxy_specs() -> tuple[str, ...]:
    """The configured proxy ranges: security.yaml ``trusted_proxies`` plus the env
    ``DISPATCH_TRUSTED_PROXIES`` (comma separated). Loopback is implied, not listed."""
    env = str(config.env("TRUSTED_PROXIES", "") or "")
    items = [x.strip() for x in env.split(",") if x.strip()]
    try:
        items += [str(x).strip() for x in (auth.load().trusted_proxies or []) if str(x).strip()]
    except Exception:
        pass
    return tuple(items)


def trusted_proxy_peer(peer: str | None) -> bool:
    """Is the socket peer a proxy whose forwarding headers we believe? (4.3, #5)

    Loopback always (Tailscale Serve connects from there), plus the configured ranges. The
    ONE predicate behind :func:`quota_ip` and :func:`request_is_https`."""
    if ip_is_loopback(peer or ""):
        return True
    specs = trusted_proxy_specs()
    if not specs:
        return False
    import ipaddress
    try:
        ip = ipaddress.ip_address((peer or "").strip().split("%", 1)[0])
    except ValueError:
        return False
    if ip.version == 6 and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return any(ip.version == n.version and ip in n for n in _proxy_networks(specs))


def quota_ip(headers, peer: str) -> str:
    """The identity an unsigned device's throttle is charged to.

    The socket peer, and ONLY the socket peer, unless the peer is a trusted proxy
    (:func:`trusted_proxy_peer`: loopback, or a configured range): a bucket is a fresh
    ALLOWANCE, so honouring a caller-writable ``X-Forwarded-For`` would let one device mint
    as many allowances as it likes. Behind a trusted proxy the RIGHTMOST forwarded value -
    the one the proxy itself appended - is believed."""
    import ipaddress
    if trusted_proxy_peer(peer):
        last = (headers.get("x-forwarded-for") or "").split(",")[-1].strip()
        if last.startswith("[") and "]" in last:
            last = last[1:last.index("]")]
        elif last.count(":") == 1 and "." in last:
            last = last.rsplit(":", 1)[0]
        try:
            return str(ipaddress.ip_address(last))
        except ValueError:
            pass
    return peer or "?"


def request_quota_ip(request: Request) -> str:
    client = getattr(request, "client", None)
    return quota_ip(getattr(request, "headers", None) or {}, client.host if client else "?")


# --------------------------------------------------------------------------- #
# Host allow-list (4.3 Fable): DNS rebinding against a CLAIMED install
# --------------------------------------------------------------------------- #
#
# A rebinding page (``evil.example`` re-pointed at this machine's LAN, tailnet or loopback
# address) reaches DisPatch with its OWN name in the Host header. On a claimed install it would
# land on the PIN-less default profile, and CSRF would not stop it (its Origin equals its own
# Host). So the Host's name is compared with the names this machine answers to. ``log`` (the
# default) counts and logs a stranger and lets it through; ``enforce`` refuses it (421, a
# WebSocket is closed). The gate is ``main._HostAllowList``; the predicate is
# :func:`host_allowed`.

HOST_CHECK_MODES = ("log", "enforce")
#: How long the machine's names and interface addresses are trusted before a re-read.
HOST_FACTS_TTL = 60.0
UNEXPECTED_HOSTS_MAX = 50
UNEXPECTED_LOG_EVERY = 3600.0
_HOST_MAX_LEN = 255
_HOST_ENTRY_RE = None    # compiled lazily (see _valid_host_entry)
_SIOCGIFADDR = 0x8915


def _now() -> float:
    import time
    return time.time()


def _canon_ip(name: str) -> str | None:
    """``name`` as a canonical address string (an IPv4-mapped v6 as its v4), else None."""
    import ipaddress
    try:
        ip = ipaddress.ip_address((name or "").strip().strip("[]").split("%", 1)[0])
    except ValueError:
        return None
    mapped = getattr(ip, "ipv4_mapped", None)
    return str(mapped if mapped is not None else ip)


def _hostnames() -> set[str]:
    """This machine's own names, lower case: ``socket.gethostname()`` and its FQDN."""
    import socket
    out: set[str] = set()
    h = (socket.gethostname() or "").strip().lower().rstrip(".")
    if h:
        out.add(h)
        try:
            fq = (socket.getfqdn(h) or "").strip().lower().rstrip(".")
        except OSError:
            fq = ""
        # getfqdn answers "localhost"-ish names on a box whose hosts file maps the name to
        # 127.0.1.1; those are allowed anyway and never a useful FQDN.
        if fq and not fq.startswith("localhost"):
            out.add(fq)
    return out


def _real_interface_addresses() -> set[str]:
    """Every address of this machine's interfaces, standard library only (never a shell).

    Linux: IPv6 from ``/proc/net/if_inet6``, IPv4 per interface with SIOCGIFADDR. Anywhere
    else (or when that finds no IPv4): ``getaddrinfo(gethostname())``."""
    import ipaddress
    import socket
    out: set[str] = set()
    try:
        with open("/proc/net/if_inet6", encoding="ascii") as f:
            for line in f:
                hexaddr = (line.split() or [""])[0]
                if len(hexaddr) == 32:
                    out.add(str(ipaddress.IPv6Address(bytes.fromhex(hexaddr))))
    except (OSError, ValueError):
        pass
    v4 = False
    try:
        import fcntl
        import struct
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            for _idx, ifname in socket.if_nameindex():
                try:
                    res = fcntl.ioctl(s.fileno(), _SIOCGIFADDR,
                                      struct.pack("256s", ifname.encode("utf-8", "replace")[:15]))
                except OSError:
                    continue                      # an interface with no IPv4 address
                out.add(socket.inet_ntoa(res[20:24]))
                v4 = True
        finally:
            s.close()
    except (ImportError, OSError, AttributeError):
        pass
    if not v4:
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None):
                c = _canon_ip(str(info[4][0]))
                if c:
                    out.add(c)
        except (OSError, UnicodeError):
            pass
    return out


def _interface_addresses() -> set[str]:
    """The enumerator the allow-list uses (tests replace it)."""
    return _real_interface_addresses()


_facts_lock = threading.Lock()
_facts: dict[str, Any] = {"ts": None, "names": frozenset(), "addrs": frozenset(), "gen": 0,
                          "thread": None}


def refresh_host_facts() -> None:
    """Re-read this machine's names and interface addresses now. On any error the part that
    failed keeps what it had (a Wi-Fi drop must never empty the list)."""
    import logging
    lg = logging.getLogger("dispatch.policy")
    names, addrs = _facts["names"], _facts["addrs"]
    try:
        names = frozenset(n for n in _hostnames() if n)
    except Exception as e:
        lg.warning("host check: reading this machine's name failed (%s); keeping the last one", e)
    try:
        addrs = frozenset(c for a in _interface_addresses() if (c := _canon_ip(str(a))))
    except Exception as e:
        lg.warning("host check: reading this machine's addresses failed (%s); keeping the last ones", e)
    with _facts_lock:
        _facts.update(ts=_now(), names=names, addrs=addrs, gen=_facts["gen"] + 1)


def _ensure_host_facts() -> None:
    """First use reads synchronously; after HOST_FACTS_TTL a background thread re-reads while
    requests keep using the previous answer."""
    if _facts["ts"] is None:
        refresh_host_facts()
        return
    if _now() - _facts["ts"] < HOST_FACTS_TTL:
        return
    with _facts_lock:
        t = _facts["thread"]
        if t is not None and t.is_alive():
            return
        _facts["ts"] = _now()                   # one refresh per period, even if it is slow
        t = threading.Thread(target=refresh_host_facts, name="host-facts", daemon=True)
        _facts["thread"] = t
    t.start()


def _wait_host_refresh(timeout: float = 5.0) -> None:
    t = _facts["thread"]
    if t is not None:
        t.join(timeout)


def host_check_mode() -> str:
    """``log`` (default) or ``enforce``: ``DISPATCH_HOST_CHECK`` wins over security.yaml
    ``host_check``; a value that is neither is ignored (a typo never loosens the file)."""
    env = str(config.env("HOST_CHECK", "") or "").strip().lower()
    if env in HOST_CHECK_MODES:
        return env
    try:
        mode = str(auth.load().host_check or "log").strip().lower()
    except Exception:
        mode = "log"
    return mode if mode in HOST_CHECK_MODES else "log"


def _valid_host_entry(entry: str) -> bool:
    """An ``allowed_hosts`` entry: an address, a DNS name, or ``*.`` + a DNS name."""
    import re
    global _HOST_ENTRY_RE
    if _HOST_ENTRY_RE is None:
        _HOST_ENTRY_RE = re.compile(r"^(\*\.)?[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$")
    e = (entry or "").strip().lower().rstrip(".")
    if not e or len(e) > _HOST_MAX_LEN:
        return False
    if _canon_ip(e) is not None:
        return True
    return bool(_HOST_ENTRY_RE.match(e))


def normalize_host_entries(raw: Iterable[Any]) -> list[str]:
    """Clean an ``allowed_hosts`` list; ValueError names the first entry that is not a name,
    an address or ``*.name``."""
    out: list[str] = []
    for item in raw or []:
        e = str(item).strip()
        if not e:
            continue
        if not _valid_host_entry(e):
            raise ValueError(f"{e!r} is not a host name, an address or *.name")
        if e not in out:
            out.append(e)
    return out


def _extra_host_entries() -> list[str]:
    env = str(config.env("ALLOWED_HOSTS", "") or "")
    items = [x.strip() for x in env.split(",") if x.strip()]
    try:
        items += [str(x).strip() for x in (auth.load().allowed_hosts or []) if str(x).strip()]
    except Exception:
        pass
    return items


def _url_host(url: str) -> str:
    from urllib.parse import urlparse
    try:
        return (urlparse((url or "").strip()).hostname or "").lower().rstrip(".")
    except ValueError:
        return ""


@dataclass(frozen=True)
class _HostRules:
    names: frozenset          # exact names and canonical addresses
    suffixes: tuple           # ".example.com" from "*.example.com"
    ts_prefixes: tuple        # "<hostname>." (matches its Tailscale Serve name)
    shorts: tuple             # this machine's short names, for the report


_rules_cache: dict[str, Any] = {"key": None, "rules": None}


def _host_rules() -> _HostRules:
    import ipaddress
    _ensure_host_facts()
    extra = tuple(_extra_host_entries())
    proxies = trusted_proxy_specs()
    public = str(config.env("PUBLIC_URL", "") or "")
    callback = str(config.env("CALLBACK_BASE", "") or "")
    key = (_facts["gen"], extra, proxies, public, callback)
    if _rules_cache["key"] == key:
        return _rules_cache["rules"]
    names: set[str] = {"localhost"}
    shorts: set[str] = set()
    for n in _facts["names"]:
        names.add(n)
        short = n.split(".", 1)[0]
        if short:
            shorts.add(short)
    for s in shorts:
        names.add(s)
        names.add(f"{s}.local")
    names |= set(_facts["addrs"])
    for url in (public, callback):
        h = _url_host(url)
        if h:
            names.add(_canon_ip(h) or h)
    for spec in proxies:
        try:
            net = ipaddress.ip_network(spec.strip(), strict=False)
        except ValueError:
            continue
        if net.prefixlen == net.max_prefixlen:
            names.add(_canon_ip(str(net.network_address)) or str(net.network_address))
    suffixes: list[str] = []
    for e in extra:
        e = e.strip().lower().rstrip(".")
        if e.startswith("*."):
            if len(e) > 2 and _valid_host_entry(e):
                suffixes.append(e[1:])
            continue
        e = e.strip("[]")
        c = _canon_ip(e)
        if c is not None:
            names.add(c)
        elif _valid_host_entry(e):
            names.add(e)
    rules = _HostRules(frozenset(names), tuple(suffixes), tuple(f"{s}." for s in sorted(shorts)),
                       tuple(sorted(shorts)))
    _rules_cache.update(key=key, rules=rules)
    return rules


def host_allowed(host_header: str | None) -> bool:
    """Does the Host header name this machine? Loopback names and addresses, this machine's
    hostname (short, FQDN, ``.local``, its Tailscale Serve name ``<hostname>.<tailnet>``), every interface
    address, the public URL / callback base, a trusted proxy written as one address, and the
    configured ``allowed_hosts`` (``*.name`` = any name under it). Port and case are ignored;
    an empty Host (HTTP/1.0) is not allowed."""
    name = _host_name(host_header).rstrip(".")
    if not name or len(name) > _HOST_MAX_LEN:
        return False
    if name == "localhost" or ip_is_loopback(name):
        return True
    rules = _host_rules()
    ip = _canon_ip(name)
    if ip is not None:
        return ip in rules.names
    if name in rules.names:
        return True
    if any(name.endswith(s) and len(name) > len(s) for s in rules.suffixes):
        return True
    for p in rules.ts_prefixes:
        if name.startswith(p):
            rest = name[len(p):]
            if rest.endswith(".ts.net") and len(rest) > len(".ts.net"):  # scrub-ok: Tailscale's own domain suffix
                return True
    return False


def host_is_exactly_ours(host: str | None) -> bool:
    """Is ``host`` (no port) EXACTLY a name or address of this machine: its hostname (short,
    FQDN, ``.local``), an interface address, the public URL / callback host, or an exact
    ``allowed_hosts`` entry? Unlike :func:`host_allowed` there is no pattern here: no
    ``*.name`` suffix and no ``<hostname>.<any tailnet>`` match, and loopback is the caller's
    own question. For decisions that SEND something to the name (a launch ticket), where
    "might be us" is not good enough."""
    name = (host or "").strip().strip("[]").lower().rstrip(".")
    if not name or len(name) > _HOST_MAX_LEN:
        return False
    rules = _host_rules()
    return (_canon_ip(name) or name) in rules.names and name != "localhost"


_unexpected_lock = threading.Lock()
_unexpected: OrderedDict = OrderedDict()   # name -> {"count", "last_seen", "logged"}


def _shown_name(host_header: str | None) -> str:
    name = _host_name(host_header).rstrip(".")[:_HOST_MAX_LEN]
    return "".join(ch for ch in name if ch.isprintable())


def note_unexpected_host(host_header: str | None) -> None:
    """Count a Host this machine does not answer to (the last UNEXPECTED_HOSTS_MAX names) and
    log it at most once per name per hour."""
    import logging
    name = _shown_name(host_header)
    now = _now()
    with _unexpected_lock:
        row = _unexpected.pop(name, None) or {"count": 0, "last_seen": 0.0, "logged": None}
        row["count"] += 1
        row["last_seen"] = now
        _unexpected[name] = row
        while len(_unexpected) > UNEXPECTED_HOSTS_MAX:
            _unexpected.popitem(last=False)
        due = row["logged"] is None or now - row["logged"] >= UNEXPECTED_LOG_EVERY
        if due:
            row["logged"] = now
    if due:
        logging.getLogger("dispatch.policy").warning(
            "host check (%s): a request named this server %r, which is not one of its own "
            "addresses. If that is how people reach DisPatch, add it to allowed_hosts in "
            "security.yaml (Settings > System > Network).", host_check_mode(), name or "(no Host)")


def unexpected_hosts() -> list[dict]:
    """Most recent first: ``{name, count, last_seen}`` (epoch seconds)."""
    with _unexpected_lock:
        rows = [{"name": n, "count": r["count"], "last_seen": r["last_seen"]}
                for n, r in _unexpected.items()]
    rows.reverse()
    return rows


def host_check_report() -> dict:
    """What Settings > System shows: the mode, the names this machine answers to, and the
    strangers seen since the server started."""
    rules = _host_rules()
    # fe80:: link-local addresses are allowed but never typed into a browser: not shown.
    answers = sorted(n for n in rules.names if not n.startswith("fe80:"))
    answers += [f"*{s}" for s in rules.suffixes]
    answers += [f"{p}<tailnet>.ts.net" for p in rules.ts_prefixes]  # scrub-ok: Tailscale's own domain suffix
    env = str(config.env("HOST_CHECK", "") or "").strip().lower()
    return {"mode": host_check_mode(), "mode_from_env": env in HOST_CHECK_MODES,
            "answers_to": answers, "unexpected": unexpected_hosts()}


def reset_host_check_state() -> None:
    """Tests: forget the counters and the cached facts."""
    with _unexpected_lock:
        _unexpected.clear()
    _wait_host_refresh()
    with _facts_lock:
        _facts.update(ts=None, names=frozenset(), addrs=frozenset(), gen=_facts["gen"] + 1,
                      thread=None)
    _rules_cache.update(key=None, rules=None)


def request_is_https(request: Request | None) -> bool:
    """Did this request arrive over TLS, directly or through our proxy?

    ``X-Forwarded-Proto`` is believed only when the socket peer is a trusted proxy
    (:func:`trusted_proxy_peer`) and a forwarding header proves the request came through
    it; otherwise a client could set it on a plain-http call and pin ``Secure`` on a
    cookie the browser would then refuse to send back."""
    if request is None:
        return False
    if request.url.scheme == "https":
        return True
    client = getattr(request, "client", None)
    if not trusted_proxy_peer(client.host if client else ""):
        return False
    proxied = bool(request.headers.get("x-forwarded-for") or request.headers.get("forwarded")
                   or request.headers.get("tailscale-headers-info"))
    if not proxied:
        return False
    proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip()
    return proto.lower() == "https"
