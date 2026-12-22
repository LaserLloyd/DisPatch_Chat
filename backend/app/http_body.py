"""Reading an answer from somebody else's server without letting it take the memory.

httpx inflates a whole network chunk before it hands it over, and once per listed
``Content-Encoding``: about a kilobyte of twice-compressed zeros became more than a gigabyte
before any cap on what it yields was looked at. Compressed answers are inflated here instead, a
bounded piece at a time, so the caller's own cap is reached first."""

from __future__ import annotations

import zlib
from collections.abc import AsyncIterator

import httpx

#: The most one step inflates.
PIECE = 256 * 1024


class BadEncoding(httpx.DecodingError):
    """The answer is compressed in a way that is not read, or damaged. The message is for people.
    One of httpx's own errors, so whoever handles those handles this."""


async def decoded(response: httpx.Response) -> AsyncIterator[bytes]:
    """The decoded body in pieces of at most :data:`PIECE` when it is compressed. The caller counts
    what it gets and stops when it has enough."""
    listed = response.headers.get("content-encoding", "").lower().split(",")
    encodings = [e for e in (part.strip() for part in listed) if e and e != "identity"]
    if not encodings:
        async for chunk in response.aiter_bytes():
            yield chunk
        return
    if len(encodings) > 1 or encodings[0] not in ("gzip", "x-gzip", "deflate"):
        raise BadEncoding("compressed in a way that is not supported")
    # +32: a gzip or a zlib header, whichever is there. Some servers send "deflate" with no
    # header at all, which the first bytes show.
    inflate = zlib.decompressobj(zlib.MAX_WBITS | 32)
    started = False
    try:
        async for chunk in response.aiter_raw():
            try:
                piece = inflate.decompress(chunk, PIECE)
            except zlib.error:
                if started or encodings[0] != "deflate":
                    raise
                inflate = zlib.decompressobj(-zlib.MAX_WBITS)
                piece = inflate.decompress(chunk, PIECE)
            started = True
            while piece:
                yield piece
                piece = inflate.decompress(inflate.unconsumed_tail, PIECE) if not inflate.eof else b""
            if inflate.eof:
                return                       # whatever follows is not part of the answer
    except zlib.error:
        raise BadEncoding("compressed, and the compressed data is damaged") from None
