"""Image Studio's edits: one part of a picture drawn anew (``app/image_edits.py`` does the pictures).

An edit can wait for hours behind other work on the image server, so it is not one long
request like Generate. It is a job with a folder of its own,
``<data>/apps-data/imagestudio/edits/<id>/``::

    job.json      whose it is, the words, who draws it, how it stands
    picture.*     the picture as it came
    mask.png      the painted part, white, in the picture's size

``queued`` and ``running`` jobs have a task here; after a restart :meth:`Edits.adopt` gives each
one a new task that goes on where the old one stopped (the image server keeps its jobs, and the
start carries our own id as its key, so nothing is drawn twice). ``failed`` and ``cancelled``
jobs keep their folder, for Retry, until they are dismissed. A finished one becomes a row of the
ledger with ``edit_id``; its folder goes, except the picture of one that began with an upload:
that is the only copy of the "before".
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import random
import re
import shutil
import time
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app import image_edits, image_jobs, image_providers, image_server_api, image_spend

log = logging.getLogger("local-chat.app.imagestudio.edits")

ID_RE = re.compile(r"\A[0-9a-f]{32}\Z")
OPEN = ("queued", "running")
#: The longest a job waits for a card in the image server's own queue.
MAX_WAIT_S = 6 * 3600
#: The pause before the image server is asked again after it did not answer.
AWAY_S = 5.0
#: The shortest time between two looks at one job.
LOOK_S = 1.0
#: How long the list of what the image server can do is good for.
WAYS_TTL_S = 30.0
#: How long a refusal counts when nothing says whether its cause is gone. Then the next edit tries again.
REFUSAL_LASTS_S = 3600.0


class Refused(Exception):
    """This edit cannot be started; ``status`` is the HTTP status for it."""

    def __init__(self, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.message, self.status = message, status


class Edits:
    def __init__(self, *, folder: Callable[[], Path], base: Callable[[], str], client: str,
                 fetch: Callable[[str], Awaitable[bytes]],
                 resolve: Callable[[str, str], image_providers.Resolved | None],
                 store: Callable[[dict, bytes], None], stored: Callable[[str], bool],
                 take_slot: Callable[[str | None], str | None],
                 free_slot: Callable[[str | None], None]) -> None:
        self._folder, self._base, self._client = folder, base, client
        self._fetch, self._resolve, self._store, self._stored = fetch, resolve, store, stored
        self._take, self._free = take_slot, free_slot
        self._jobs: dict[str, dict] = {}
        self._tasks: dict[str, asyncio.Task] = {}
        self._known: dict[str, Any] = {"base": None, "at": 0.0, "rows": {}, "files": {}, "ways": []}
        self._refusals: dict[str, float] = {}       # the server's id of a refused job -> when it was first seen

    # ---------------------------------------------------- what the image server can do

    async def ways(self, *, fresh: bool = False) -> list[dict]:
        """The image server's workflows for this ([] when it has none or does not answer)."""
        k, base = self._known, self._base()
        if not base:
            return []
        if k["base"] == base and not fresh and time.monotonic() - k["at"] < WAYS_TTL_S:
            return k["ways"]
        rows: list[dict] = []
        jobs: list[dict] = []
        files: dict[str, list[str]] = {}
        try:
            rows = await image_server_api.workflows(base) or []
            if rows:
                jobs = await image_server_api.recent_jobs(base)
                files = await image_server_api.model_files(base)
        except image_server_api.ServerError:
            rows = []
        k.update(base=base, at=time.monotonic(), rows={str(r.get("id")): r for r in rows},
                 files=files, ways=image_edits.ways(rows, self._still_counting(jobs), files))
        return k["ways"]

    def _still_counting(self, jobs: list[dict]) -> list[dict]:
        now, refused = time.monotonic(), {str(j.get("job_id")) for j in jobs if j.get("state") == "failed"}
        self._refusals = {i: self._refusals.get(i, now) for i in refused}
        return [j for j in jobs if now - self._refusals.get(str(j.get("job_id")), now) < REFUSAL_LASTS_S]

    def works(self) -> bool:
        """Whether the image server could do it when it was last asked."""
        return self._known["base"] == self._base() and any(w["works"] for w in self._known["ways"])

    def asked(self) -> bool:
        return self._known["base"] == self._base() and time.monotonic() - self._known["at"] < WAYS_TTL_S

    # ---------------------------------------------------- the jobs

    def dir_of(self, job_id: str) -> Path:
        return self._folder() / job_id

    def picture_of(self, job_id: str) -> Path | None:
        """The "before" kept for a finished edit of an upload."""
        return next(iter(sorted(self.dir_of(job_id).glob("picture.*"))), None) if ID_RE.match(job_id) else None

    def all(self) -> list[dict]:
        return [j for j in self._jobs.values() if j["state"] != "done"]

    def get(self, job_id: str) -> dict | None:
        j = self._jobs.get(job_id)
        return j if j is not None and j["state"] != "done" else None

    @staticmethod
    def public(j: dict) -> dict:
        return {k: j.get(k) for k in ("id", "state", "provider", "way", "way_name", "asked", "prompt", "created_at",
                                      "percent", "position", "away", "error", "instead_of")}

    def _save(self, j: dict) -> None:
        dest = self.dir_of(j["id"]) / "job.json"
        tmp = dest.with_name(f"job.{uuid.uuid4().hex}.tmp")
        tmp.write_text(json.dumps(j, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, dest)

    async def start(self, *, owner: str | None, provider: str, asked: str, prompt: str, seed: int | None,
                    picture: bytes, mask: bytes, before: str, style: str) -> dict:
        """Take an edit in and begin. Raises Refused, or EditError for a picture or mask that
        cannot be used."""
        def pictures() -> bytes:
            _im, m = image_edits.prepare(picture, mask)
            return image_edits.png(m)

        ready = await asyncio.to_thread(pictures)
        j: dict[str, Any] = {
            "id": uuid.uuid4().hex, "owner": owner, "provider": provider, "asked": asked, "way": "", "way_name": "",
            "prompt": prompt, "style": style, "asked_seed": seed, "seed": None, "tries": 0, "before": before,
            "created_at": datetime.now(UTC).isoformat(timespec="seconds"), "state": "queued", "remote": ""}
        await self._pick(j)
        refusal = self._take(owner)
        if refusal:
            raise Refused(refusal, 429)
        try:
            folder = self.dir_of(j["id"])

            def write() -> None:
                folder.mkdir(parents=True)
                (folder / f"picture{image_jobs.image_suffix(picture)}").write_bytes(picture)
                (folder / "mask.png").write_bytes(ready)
            await asyncio.to_thread(write)
            self._begin(j)
        except BaseException:
            self._free(owner)
            raise
        return j

    async def retry(self, j: dict) -> None:
        """The same picture, mask and words once more, with whoever draws it best now."""
        if j["state"] in OPEN:
            return
        await self._pick(j)
        refusal = self._take(j["owner"])
        if refusal:
            raise Refused(refusal, 429)
        self._begin(j)

    async def _pick(self, j: dict) -> None:
        """Who draws it: the workflow the person asked for, or the best that works now."""
        j.update(refused=[], instead_of="")
        if j["provider"] != "workflows":
            res = self._resolve(j["provider"], j["asked"])
            if res is None or not image_providers.supports(res).get("mask"):
                raise Refused("This provider cannot draw a part of a picture anew")
            j.update(way=res.model, way_name="")
            return
        offered = await self.ways(fresh=True)
        way = (next((w for w in offered if w["id"] == j["asked"]), None) if j["asked"]
               else image_edits.choose(offered, j["style"]))
        if way is None:
            raise Refused("The image server cannot draw a part of a picture anew right now", 409)
        j.update(way=way["id"], way_name=way["name"])

    def _begin(self, j: dict) -> None:
        """A new try, with its slot taken."""
        j.update(state="queued", tries=j["tries"] + 1, remote="", error="", percent=None, position=None, away=False,
                 seed=j["asked_seed"] if j["asked_seed"] is not None else random.randrange(2**31))
        self._save(j)
        self._spawn(j, slot=True)

    async def _with_another(self, j: dict) -> bool:
        """The workflow was refused because something is not installed: the same job goes on with
        the best other one that works. False when there is none."""
        j["refused"].append(j["way"])
        way = image_edits.choose([w for w in await self.ways(fresh=True) if w["id"] not in j["refused"]], j["style"])
        if way is None or not self._mine(j):
            return False
        j.update(state="queued", tries=j["tries"] + 1, remote="", percent=None, position=None,
                 instead_of=j["instead_of"] or j["way_name"], way=way["id"], way_name=way["name"])
        self._save(j)
        return True

    def _spawn(self, j: dict, *, slot: bool) -> None:
        self._jobs[j["id"]] = j
        task = asyncio.get_running_loop().create_task(self._run(j))
        self._tasks[j["id"]] = task

        def over(done: asyncio.Task) -> None:
            if slot:
                self._free(j["owner"])
            if self._tasks.get(j["id"]) is done:
                del self._tasks[j["id"]]
        task.add_done_callback(over)

    async def cancel(self, j: dict) -> None:
        """Stop it, here and on the image server."""
        if j["state"] not in OPEN:
            return
        remote, task = j["remote"], self._tasks.get(j["id"])
        j.update(state="cancelled", percent=None, position=None, away=False)
        self._save(j)
        if j["provider"] != "workflows" or remote:
            if task is not None:
                task.cancel()
        # Without the server's id yet, the task is just sending: it withdraws the job when it has it.
        if remote:
            with contextlib.suppress(image_server_api.ServerError):
                await image_server_api.cancel_job(self._base(), remote)

    def forget(self, job_id: str) -> None:
        """Drop a job that is over, or what is kept of a finished one."""
        self._jobs.pop(job_id, None)
        if ID_RE.match(job_id):
            shutil.rmtree(self.dir_of(job_id), ignore_errors=True)

    async def adopt(self) -> None:
        """After a start: every job on disk is known again, and the open ones go on."""
        self._jobs, self._tasks = {}, {}
        for path in sorted(self._folder().glob("*/job.json")):
            try:
                j = json.loads(path.read_text(encoding="utf-8"))
                known = ID_RE.match(j["id"]) and j["id"] == path.parent.name
            except (OSError, ValueError, KeyError, TypeError):
                known = False
            if not known or j["state"] == "done":
                continue
            self._jobs[j["id"]] = j
            if j["state"] not in OPEN:
                continue
            if self._stored(j["id"]):           # stopped between the row and the tidying up
                self._finished(j)
            elif j["provider"] == "workflows":
                self._spawn(j, slot=self._take(j["owner"]) is None)
            else:
                self._fail(j, "DisPatch was restarted while this was being drawn. The service may have "
                              "charged for it all the same.")

    # ---------------------------------------------------- one job

    async def _run(self, j: dict) -> None:
        try:
            picture, mask = await asyncio.to_thread(self._read, j)
            await (self._on_server if j["provider"] == "workflows" else self._at_provider)(j, picture, mask)
        except asyncio.CancelledError:          # cancelled by the person, or DisPatch stops: then it is adopted again
            raise
        except (image_server_api.ServerError, image_jobs.ImageJobError, image_edits.EditError) as e:
            why = str(e)
        except Exception as e:
            log.exception("an edit failed")
            why = f"Something went wrong on this computer ({type(e).__name__})"
        else:
            return
        if self._mine(j):
            self._fail(j, why)

    def _read(self, j: dict):
        return image_edits.prepare(self.picture_of(j["id"]).read_bytes(),
                                   (self.dir_of(j["id"]) / "mask.png").read_bytes())

    def _mine(self, j: dict) -> bool:
        """Whether this task still has the job: it was not cancelled, nor begun again since."""
        return j["state"] in OPEN and self._tasks.get(j["id"]) is asyncio.current_task()

    def _fail(self, j: dict, why: str) -> None:
        if not self.dir_of(j["id"]).is_dir():       # its profile was cleared
            self._jobs.pop(j["id"], None)
            return
        j.update(state="failed", error=why, percent=None, position=None, away=False)
        self._save(j)
        log.info("image studio: an edit with %s failed", j["way"] or j["provider"])

    async def _done(self, j: dict, frame: image_edits.Frame, picture, mask, drawn: bytes) -> None:
        out = await asyncio.to_thread(frame.put_back, picture, mask, drawn)
        if self._mine(j) and self.dir_of(j["id"]).is_dir():      # not cancelled, its profile not cleared
            await asyncio.to_thread(self._store, j, out)
            self._finished(j)

    def _finished(self, j: dict) -> None:
        j["state"] = "done"
        self._jobs.pop(j["id"], None)
        if j["before"]:
            self.forget(j["id"])
            return
        (self.dir_of(j["id"]) / "mask.png").unlink(missing_ok=True)
        self._save(j)

    async def _until_heard(self, j: dict, ask: Callable[[], Awaitable[dict]]) -> dict:
        """One question to the image server, again and again while it does not answer or is busy."""
        while True:
            try:
                doc = await ask()
                j["away"] = False
                return doc
            except image_server_api.ServerError as e:
                if e.status not in (0, 408, 429, 502, 503, 504):
                    raise
                j["away"] = True
                await asyncio.sleep(max(AWAY_S, e.retry_after_s))
                if not self._mine(j):
                    raise

    async def _on_server(self, j: dict, picture, mask) -> None:
        while True:
            try:
                return await self._one_try(j, picture, mask)
            except (_NotInstalled, image_server_api.ServerError) as e:
                if getattr(e, "code", "") not in image_edits.NOT_INSTALLED or not await self._with_another(j):
                    raise

    async def _one_try(self, j: dict, picture, mask) -> None:
        base = self._base()
        await self.ways()
        row = self._known["rows"].get(j["way"])
        while row is None:                      # away since the restart, or the workflow is gone
            if self._known["rows"]:
                raise image_edits.EditError("The image server no longer has this workflow")
            j["away"] = True
            await asyncio.sleep(AWAY_S)
            if not self._mine(j):
                return
            await self.ways(fresh=True)
            row = self._known["rows"].get(j["way"])
        frame = image_edits.frame_for(row, mask)
        if not j["remote"]:
            inputs = await asyncio.to_thread(image_edits.job_inputs, row, frame, picture, mask, j["prompt"], j["seed"],
                                             self._known["files"])
            body = {"workflow": j["way"], "inputs": inputs, "priority": 1, "client": self._client,
                    "when_busy": "queue", "max_wait_s": MAX_WAIT_S, "idempotency_key": f"{j['id']}-{j['tries']}"}
            doc = await self._until_heard(j, lambda: image_server_api.start_job(base, body))
            if not self._mine(j):
                with contextlib.suppress(image_server_api.ServerError):
                    await image_server_api.cancel_job(base, doc["job_id"])
                return
            j["remote"] = doc["job_id"]
            self._save(j)
        while True:
            asked = time.monotonic()
            doc = await self._until_heard(j, lambda: image_server_api.job(base, j["remote"]))
            state = doc.get("state")
            if state in ("done", "failed", "cancelled"):
                break
            self._note(j, doc)
            await asyncio.sleep(max(0.0, LOOK_S - (time.monotonic() - asked)))
        files = [o.get("files_rel") for o in doc.get("outputs") or [] if isinstance(o, dict)]
        if state != "done" or not files or not isinstance(files[0], str):
            raise _NotInstalled(doc) if doc.get("error_code") in image_edits.NOT_INSTALLED else image_edits.EditError(_reason(doc))
        while True:
            try:
                drawn = await self._fetch(files[0])
                break
            except image_jobs.ImageJobError as e:
                if not e.retryable:
                    raise
                j["away"] = True
                await asyncio.sleep(AWAY_S)
        await self._done(j, frame, picture, mask, drawn)

    def _note(self, j: dict, doc: dict) -> None:
        """How far it is, for the page. Only the change from waiting to drawing is written down."""
        progress = doc.get("progress") if isinstance(doc.get("progress"), dict) else {}
        waiting = doc.get("waiting") if isinstance(doc.get("waiting"), dict) else {}
        percent = progress.get("overall_percent", progress.get("percent"))
        place = waiting.get("position") or doc.get("queue_position")
        j["percent"] = round(percent) if isinstance(percent, (int, float)) else None
        j["position"] = place if isinstance(place, int) else None
        if doc.get("state") in OPEN and doc["state"] != j["state"] and self._mine(j):
            j["state"] = doc["state"]
            self._save(j)

    async def _at_provider(self, j: dict, picture, mask) -> None:
        res = self._resolve(j["provider"], j["way"])
        if res is None:
            raise image_edits.EditError("That provider has no API key any more")
        size = image_providers.openai_size("", *picture.size, res.model)
        frame = image_edits.shaped_frame(picture.size, tuple(int(v) for v in size.split("x")))
        try:
            held = await asyncio.to_thread(image_spend.reserve, j["owner"],
                                           image_spend.cost_of(res.preset.id, res.model, 1))
        except image_spend.SpendRefused as e:
            raise image_edits.EditError(e.message) from None
        try:
            im, m = await asyncio.to_thread(frame.cut, picture, mask)
            j["state"] = "running"
            self._save(j)
            drawn = await image_providers.edit_masked(
                res, image_edits.png(im), image_edits.png(image_edits.clear_mask(m)), j["prompt"], size)
        except image_jobs.ImageJobError as e:
            if held is not None and getattr(e, "unbilled", False):
                held.release()
            raise
        finally:
            if held is not None:
                held.commit()                   # anything but a plain refusal may have been billed
        await self._done(j, frame, picture, mask, drawn)


class _NotInstalled(image_edits.EditError):
    """The image server took the job and then could not run the workflow as it is installed."""

    def __init__(self, doc: dict) -> None:
        super().__init__(_reason(doc))
        self.code = str(doc["error_code"])


def _reason(doc: dict) -> str:
    """Why a job of the image server gave no picture, in its own words without its code."""
    if doc.get("state") == "cancelled":
        return "The image server stopped this picture"
    said = image_server_api.plain_error(doc.get("error"))
    if str(doc.get("error_code") or "") in image_edits.NOT_INSTALLED:
        return "This workflow cannot run on the image server: something it needs is not installed there. " + said
    return said or "The image server made no picture"
