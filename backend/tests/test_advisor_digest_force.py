"""``force`` on ``POST /api/advisor/digest`` (rewrite a digest: one paid call per advisor) is a
signed-in person's, never a machine's - also on an install claimed with a password and no PIN.
Run: cd backend && uv run pytest tests/test_advisor_digest_force.py
"""
from __future__ import annotations

import pytest

from app import advisor, auth


@pytest.mark.parametrize("pin", ["2468", None])
def test_a_machine_cannot_force_a_digest(world, monkeypatch, pin):
    owner = world.create_owner(world.client(), pin=pin)
    asked: list[bool] = []

    async def digest(day, *, force=False):
        asked.append(force)
        return []
    monkeypatch.setattr(advisor, "digest", digest)
    token = owner.post("/api/auth/api-token", json={"rotate": True}).json()["api_token"]
    machine = world.client(world.LAN, origin=False)
    r = machine.post("/api/advisor/digest?force=true", headers={"X-API-Key": token})
    assert r.status_code == 200, r.text
    assert owner.post("/api/advisor/digest?force=true").status_code == 200
    assert asked == [False, True] and auth.load().pin_set is (pin is not None)


def test_the_nightly_digest_is_background_work(monkeypatch, tmp_path):
    """Nobody waits for it, whatever band the bot's chat setting names."""
    import asyncio
    import json
    from datetime import UTC, datetime
    from types import SimpleNamespace

    import httpx

    from app import config, llm_api
    seen: list[dict] = []

    def handler(request):
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": "## Topics\n- tea"}}]})

    monkeypatch.setattr(llm_api, "http_client", lambda *a, **k: httpx.AsyncClient(
        transport=httpx.MockTransport(handler), follow_redirects=False))
    bot = config.Bot(id="adv", name="Adv", advisor={"knowledge_dir": str(tmp_path / "k"), "providers": [
        {"provider": "custom", "base_url": "http://127.0.0.1:9/v1", "model": "m",
         "extra_body": {"priority": 1}}]})
    (tmp_path / "k").mkdir()
    row = SimpleNamespace(role="user", content="I like tea", metadata=None,
                          created_at=datetime.now(UTC).isoformat())

    async def threads(*a):
        return [("t1", "Tea")]

    async def rows(*a):
        return [row], False

    async def yes(*a):
        return True

    monkeypatch.setattr(advisor, "advisor_bots", lambda: [bot])
    monkeypatch.setattr(advisor, "_h", lambda: SimpleNamespace(
        data_dir=tmp_path, threads_since=threads, list_messages=rows))
    monkeypatch.setattr(advisor, "_owns_corpus", yes)
    monkeypatch.setattr(advisor, "_spawn", lambda coro: coro.close())
    today = datetime.now().astimezone().date().isoformat()
    out = asyncio.run(advisor.digest(today))
    assert "path" in out[0], out
    assert [b["priority"] for b in seen] == [3]
