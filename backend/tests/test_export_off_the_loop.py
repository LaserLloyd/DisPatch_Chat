"""Writing out an export happens off the event loop.

A long history takes seconds to turn into one JSON, Markdown or HTML text; done on the loop,
nobody else's request, message or live reply moved until it was finished.
Run: cd backend && uv run pytest tests/test_export_off_the_loop.py
"""
from __future__ import annotations

import threading

import pytest

from app import main


@pytest.mark.parametrize("fmt", ["json", "md", "html"])
def test_the_export_text_is_built_in_a_worker_thread(world, monkeypatch, fmt):
    owner = world.create_owner(world.client())
    loop_thread = owner.portal.call(threading.get_ident)
    where: list[int] = []
    real = main._export_body

    def spy(*a, **kw):
        where.append(threading.get_ident())
        return real(*a, **kw)
    monkeypatch.setattr(main, "_export_body", spy)
    r = owner.get("/api/export", params={"format": fmt})
    assert r.status_code == 200 and r.headers["content-disposition"].endswith(f'.{fmt}"')
    assert where and where[0] != loop_thread
