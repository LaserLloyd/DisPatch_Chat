"""``/api/settings`` - read the schema, read and change values.

* ``GET  /api/settings/schema``    the versioned schema (groups, keys, types, ranges, defaults)
* ``GET  /api/settings``           every value with its ``source`` (env | store | default), the
                                   restart-pending list and the keys carried into ``settings_unknown``
* ``PATCH /api/settings``          ``{"set": {key: value}, "reset": [key]}`` - validated per key,
                                   all-or-nothing, refused for a key an environment variable sets
* ``GET  /api/settings/defaults``  the few values a device needs before anybody has signed in
                                   (default theme / language / avatar style); public on purpose

All but the last declare ``manage_settings`` in ``route_policy.py``.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Query, Request

from . import image_access, policy, settings_schema, settings_store, tool_manifests
from .api_common import actor, audit, fail
from .contracts.permissions import Permission

router = APIRouter()

_MANAGE = Depends(policy.require_permission(Permission.MANAGE_SETTINGS))

#: 4.3 host tier: settings that name a program DisPatch runs or a file/folder on the host it
#: reads or writes. Changing one is host-level (code execution or host bytes), so only the
#: Owner (``Principal.is_host``) may set or reset it; every other host-control setting
#: (``owner_only``: network, backups, retention, ...) stays with every Admin.
HOST_SETTING_KEYS: frozenset[str] = frozenset({
    "tools.openclaw_bin",          # the program every agent turn runs
    "connections.image_cli",       # the image command the picture pools run
    "connections.gpu_cli",         # the GPU status command
    "tools.harness_unit",          # the service the harness pane starts and stops
    "system.log_file",             # a file DisPatch writes
    "tools.mail_data_dir",         # MailForge's folder (its one-time key is read from it)
    "tools.practice_pin_file",     # a secret file the practice proxy reads
    "tools.practice_url",          # where the practice proxy sends that PIN (4.3 review)
    "tools.mail_remote_url",       # where the Owner's browser takes MailForge's one-time key (4.3 review)
    "people.host_check",           # whether strangers' Host names are refused (4.3 Fable)
    "people.allowed_hosts",        # the names this install answers to (4.3 Fable)
    "people.machine_loopback_trust",  # who reaches DisPatch without a key (4.3 Fable; = POST /api/auth/api-token)
    # Civitai round: who may make pictures (Civitai bills the Owner's Buzz with no limit) and
    # the Civitai key are the Owner's alone, so a second Admin cannot switch on its own row.
    "connections.image_access.standard_admin",
    "connections.image_access.standard_user",
    "connections.image_access.standard_basic",
    "connections.image_access.civitai_admin",
    "connections.image_access.civitai_user",
    "connections.image_access.civitai_basic",
    # The image server in Image Studio: the Owner, and only the names the Owner ticked.
    "connections.image_access.server_profiles",
    "connections.image_civitai_key",
    "tools.search_searxng_url",    # a server the host contacts for every web search (SearXNG)
})
#: The Civitai-round subset of HOST_SETTING_KEYS (their refusal names pictures, not programs).
IMAGE_OWNER_KEYS: frozenset[str] = frozenset(
    k for k in HOST_SETTING_KEYS if k.startswith(("connections.image_access.", "connections.image_civitai_key")))
IMAGE_OWNER_DETAIL = "Only the Owner decides who may make pictures and sets the Civitai key."

#: The SearXNG address: stored as a base address (the search code appends ``/search`` itself)
#: and checked with the connections address guard before it is stored.
SEARXNG_URL_KEY = "tools.search_searxng_url"
SEARCH_ADDRESS_DETAIL = ("That search address cannot be used. Give the http:// or https:// address of "
                         "your own SearXNG server, without a user name or password; link-local and "
                         "cloud metadata addresses are refused.")


def searxng_base(raw: str) -> str:
    """``raw`` as a base address: no query, no fragment, no trailing ``/search`` or ``/``.
    Raises :class:`connections.ConnectionError_` when the address guard refuses it.

    The guard is always the strict one (``allow_private=False``): loopback and home-network
    addresses pass, as they do for model servers, but ``connections.allow_private_targets``
    never lifts the metadata / link-local / unspecified / multicast refusals for this key."""
    from urllib.parse import urlsplit, urlunsplit

    from . import connections

    try:
        u = urlsplit(raw.strip())
    except ValueError:
        raise connections.ConnectionError_("connection_invalid_url", "That is not a valid address.") from None
    path = u.path.rstrip("/")
    if path.lower().endswith("/search"):
        path = path[: -len("/search")].rstrip("/")
    base = urlunsplit((u.scheme, u.netloc, path, "", ""))
    return connections.check_target(base, allow_private=False)


def _host_app_keys(keys: set[str]) -> list[str]:
    """The keys among ``keys`` that are a ``host: true`` app's own settings (``tools.<id>.*``,
    the values it receives as ``ctx.env``)."""
    from . import apps_loader
    host_ids = {la.manifest.id for la in apps_loader.loaded() if la.manifest.host}
    return sorted(k for k in keys
                  if k.startswith("tools.") and k.split(".", 2)[1] in host_ids)


def _with_plugins() -> None:
    """Make sure every plugin's settings fragment (tools.<id>.*) is in the schema before it is read."""
    tool_manifests.register_fragments()


@router.get("/api/settings/schema", dependencies=[_MANAGE])
async def settings_schema_get():
    _with_plugins()
    return settings_schema.schema_document(settings_schema.all_defs())


@router.get("/api/settings", dependencies=[_MANAGE])
async def settings_get(group: str | None = Query(None), level: str | None = Query(None),
                       q: str | None = Query(None, max_length=100)):
    if group and group not in settings_schema.GROUP_IDS:
        raise fail(422, "settings_invalid", "Unknown settings group")
    if level and level not in ("basic", "advanced"):
        raise fail(422, "settings_invalid", "level must be basic or advanced")
    _with_plugins()
    return settings_store.values_document(group=group, level=level, q=q)


@router.patch("/api/settings", dependencies=[_MANAGE])
async def settings_patch(request: Request, payload: dict[str, Any] = Body(...)):
    unknown_top = set(payload) - {"set", "reset"}
    if unknown_top:
        raise fail(422, "settings_invalid", "Send {\"set\": {key: value}, \"reset\": [key]}")
    _with_plugins()
    changes = payload.get("set") or {}
    reset = payload.get("reset") or []
    if not isinstance(changes, dict) or not isinstance(reset, list) \
            or not all(isinstance(k, str) for k in reset):
        raise fail(422, "settings_invalid", "Send {\"set\": {key: value}, \"reset\": [key]}")
    if not changes and not reset:
        raise fail(422, "settings_invalid", "Nothing to change")
    overlap = set(changes) & set(reset)
    if overlap:
        raise fail(422, "settings_invalid", f"{sorted(overlap)[0]} cannot be set and reset together")
    is_owner = policy.of(request).can(Permission.ADMIN_SYSTEM)
    if not policy.of(request).principal.is_host and _host_app_keys({*changes, *reset}):
        # A ``host: true`` app is the Owner's alone on every surface, so are the values it
        # receives as ``ctx.env`` (a command, an address, a path): never a second Admin's.
        raise fail(403, "host_owner_only", policy.HOST_DETAIL)
    if is_owner and not policy.of(request).principal.is_host:
        # 4.3 host tier: a setting that names a program DisPatch runs or a host file it reads
        # or writes is the Owner's alone, like the harness and the local file viewer.
        host = sorted(k for k in {*changes, *reset} if k in HOST_SETTING_KEYS)
        if host:
            detail = (IMAGE_OWNER_DETAIL if all(k in IMAGE_OWNER_KEYS for k in host)
                      else policy.HOST_DETAIL)
            raise fail(403, "host_owner_only", detail)
    if not is_owner:
        locked = [k for k in {*changes, *reset}
                  if (d := settings_schema.get_def(k)) is not None and d.owner_only]
        if locked:
            raise fail(403, "permission_denied",
                       f"Only an Admin can change {settings_schema.get_def(sorted(locked)[0]).label}.")
    # The household's picture source for reaction and avatar sets: every choice other than
    # "auto" and the picture tool needs the caller to pass the same check a single set applies
    # to that source (pool_pictures.caller_allowed: picture-service access for a service or a
    # custom host, image-server access for the image server). A reset stays with whoever may
    # change the setting; a value that is not a source is the store's own 422.
    from . import pool_pictures
    pool_src = changes.get(pool_pictures.HOUSEHOLD_KEY)
    if isinstance(pool_src, str):
        wanted = pool_src.strip().lower()
        if wanted in pool_pictures.SOURCES and wanted not in (pool_pictures.AUTO, pool_pictures.TOOL) \
                and not pool_pictures.caller_allowed(wanted, policy.of(request).principal):
            raise fail(403, "pool_source_refused",
                       "This picture source cannot be chosen for reaction and avatar sets: your "
                       "profile may not use it.")
    # The image server allowlist is sanitised before it is stored: an id that may not
    # be named (a Basic profile, the shared sign-in profile, a name that does not
    # exist) must not stick, and a hand-edited value cannot grant one either.
    # The SearXNG address is a server the host will contact: refused before it is stored
    # when the address guard says no, and stored as a base address.
    url = changes.get(SEARXNG_URL_KEY)
    if isinstance(url, str) and url.strip():
        from . import connections
        try:
            changes[SEARXNG_URL_KEY] = searxng_base(url)
        except connections.ConnectionError_:
            raise fail(400, "search_address_refused", SEARCH_ADDRESS_DETAIL) from None
    raw = changes.get(image_access.SERVER_PROFILES_KEY)
    if isinstance(raw, list) and all(isinstance(x, str) for x in raw):
        changes[image_access.SERVER_PROFILES_KEY] = image_access.sanitize_server_profiles(raw)
    res = settings_store.set_many(changes, actor=actor(request), reset=reset, owner=is_owner)
    if res.errors:
        from fastapi.responses import JSONResponse

        from .contracts import errors as _errors
        said = ("Some settings were not accepted; nothing was changed" if not res.changed else
                "Not everything was saved; these were: " + ", ".join(res.changed))
        if res.changed:
            audit(request, "settings.change", ",".join(res.changed)[:80])
        return JSONResponse(
            {"detail": said, "error": _errors.envelope("settings_invalid", message=said),
             "errors": res.errors}, status_code=422)
    audit(request, "settings.change", ",".join(res.changed)[:80])      # keys only, never values
    doc = settings_store.values_document()
    return {"ok": True, "changed": res.changed, "restart_required": res.restart_required,
            "values": {k: doc["values"][k] for k in res.changed if k in doc["values"]}}


@router.get("/api/settings/defaults")
async def settings_defaults():
    """What a brand-new device needs before it has signed in. No secrets, three values."""
    return {
        "theme": settings_store.get("appearance.default_theme"),
        "language": settings_store.get("appearance.default_language"),
        "avatar_style": settings_store.get("appearance.avatar_style"),
    }
