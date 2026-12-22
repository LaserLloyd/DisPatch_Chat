"""A compressed answer is inflated a bounded piece at a time, whoever reads it."""
from __future__ import annotations

import asyncio
import gzip
import tracemalloc
import zlib

import httpx
import pytest

from app import http_body, image_jobs, image_providers, llm_api


class _Wire(httpx.AsyncByteStream):
    def __init__(self, *chunks):
        self.chunks = chunks

    async def __aiter__(self):
        for c in self.chunks:
            yield c


def _resp(body, encoding, *, pieces=1):
    n = max(1, len(body) // pieces)
    chunks = [body[i:i + n] for i in range(0, len(body), n)]
    return httpx.Response(200, headers={"content-encoding": encoding} if encoding else {}, stream=_Wire(*chunks))


async def _all(resp):
    return [c async for c in http_body.decoded(resp)]


@pytest.mark.parametrize("encoding,pack", [
    ("gzip", gzip.compress), ("deflate", zlib.compress), ("", bytes),
    ("deflate", lambda b: zlib.compress(b)[2:-4])])                     # without the zlib header
@pytest.mark.parametrize("pieces", [1, 7])
def test_what_was_sent_is_what_is_read(encoding, pack, pieces):
    body = ("Grüße, " * 90_000).encode()
    got = asyncio.run(_all(_resp(pack(body), encoding, pieces=pieces)))
    assert b"".join(got) == body
    assert not encoding or max(map(len, got)) <= http_body.PIECE


def test_a_bomb_is_stopped_at_the_readers_cap_not_after_inflating():
    bomb = gzip.compress(b"\0" * (300 * 1024 * 1024))                   # 300 KB on the wire
    tracemalloc.start()
    try:
        with pytest.raises(llm_api.ApiError, match="far too much"):
            asyncio.run(llm_api._read_capped(_resp(bomb, "gzip")))

        async def lines():
            return [x async for x in llm_api._stream_lines(_resp(bomb, "gzip"))]
        with pytest.raises(llm_api.ApiError, match="far too much"):
            asyncio.run(lines())
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < 60 * 1024 * 1024, peak


@pytest.mark.parametrize("encoding", ["gzip, gzip", "br"])
def test_layers_and_unknown_encodings_are_refused_in_words(encoding):
    with pytest.raises(llm_api.ApiError) as e:
        asyncio.run(llm_api._read_capped(_resp(gzip.compress(b"x"), encoding)))
    assert "not supported" in e.value.detail


def test_bytes_after_the_end_are_not_read():
    got = asyncio.run(_all(_resp(gzip.compress(b"page") + b"\0" * 1000, "gzip", pieces=20)))
    assert b"".join(got) == b"page"


def test_a_compressed_event_stream_keeps_characters_cut_between_chunks():
    raw = 'data: {"t":"häß 日本"}\n\ndata: [DONE]\n'.encode()

    async def lines(resp):
        return [x async for x in llm_api._stream_lines(resp)]
    for resp in (_resp(gzip.compress(raw), "gzip", pieces=30), _resp(raw, "", pieces=len(raw))):
        assert asyncio.run(lines(resp))[0] == 'data: {"t":"häß 日本"}'


def test_a_picture_link_is_read_the_same_way(monkeypatch):
    monkeypatch.setattr(image_providers, "_check_picture_address", lambda *a: None)
    monkeypatch.setattr(image_jobs, "FETCH_MAX_BYTES", 1024 * 1024)
    bomb = gzip.compress(b"\0" * (50 * 1024 * 1024))

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: _resp(bomb, "gzip"))) as c:
            await image_providers._download(c, "https://pics.example/a.png", "https://pics.example")
    with pytest.raises(image_jobs.ImageJobError, match="implausibly large"):
        asyncio.run(go())


def test_every_reader_of_somebody_elses_answer_uses_it():
    """httpx's own decoding looks at no cap: a new reader belongs in app/http_body.py."""
    import re
    from pathlib import Path
    repo = Path(http_body.__file__).resolve().parents[2]
    reads = re.compile(r"async for .* in .*\.aiter_(?:bytes|text|lines|raw)\(")
    found = [p.name for folder in ("backend/app", "apps") for p in (repo / folder).rglob("*.py")
             if "tests" not in p.parts and reads.search(p.read_text(encoding="utf-8"))]
    assert found == ["http_body.py"]


def test_a_picture_providers_answer_has_a_ceiling(monkeypatch):
    monkeypatch.setattr(image_providers, "ANSWER_MAX_BYTES", 1024 * 1024)
    answers = {"/ok": _resp(gzip.compress(b'{"a": "\xc3\xa9"}'), "gzip"),
               "/bomb": _resp(gzip.compress(b"\0" * (200 * 1024 * 1024)), "gzip")}
    monkeypatch.setattr(image_providers, "transport", httpx.MockTransport(lambda r: answers[r.url.path]))

    async def go():
        async with image_providers._client() as c:
            assert (await c.post("https://p.example/ok", json={})).json() == {"a": "é"}
            tracemalloc.start()
            try:
                with pytest.raises(httpx.HTTPError):
                    await c.get("https://p.example/bomb")
                return tracemalloc.get_traced_memory()[1]
            finally:
                tracemalloc.stop()
    assert asyncio.run(go()) < 20 * 1024 * 1024
