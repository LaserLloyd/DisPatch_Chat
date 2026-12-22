"""The marker patterns stay cheap on a message made to be slow.

They run on the event loop for every message a person sends. An opening marker with no end
(``[[media:`` a few thousand times) made each one scan the rest of the text, so one 64 KB
message, which any profile may send, stopped the whole app for up to 20 s.
Run: cd backend && uv run pytest tests/test_message_regex_cost.py
"""
from __future__ import annotations

import time

import pytest

from app import image_jobs, main
from app.models import MESSAGE_MAX_CHARS


@pytest.mark.parametrize("fn", [main._keep_uploaded_media_only, main._title_from, main._strip_media_text,
                                main._model_only_text, main._ingest_content_media,
                                image_jobs.strip_pic_markers], ids=lambda f: f.__name__)
@pytest.mark.parametrize("unit", ["![", "![x](", "[[", "[[media:", "[[doc:", "[[pic:", "/a.", "MEDIA:/a."])
def test_a_full_size_message_of_unfinished_markers(fn, unit):
    text = (unit * MESSAGE_MAX_CHARS)[:MESSAGE_MAX_CHARS]
    t = time.perf_counter()
    fn(text)
    assert time.perf_counter() - t < 2.5


def test_real_markers_read_as_before():
    keep = main._keep_uploaded_media_only
    assert keep("a [[media:/media/x.png|cap [1]]] b") == "a [[media:/media/x.png|cap [1]]] b"
    assert keep("![me [2](/media/x.png) ![y](/home/x/y.png)") == "![me [2](/media/x.png) "
    assert keep("[[media:/home/x/a.png|c]][[media:/media/b.png]]") == "[[media:/media/b.png]]"
    assert main._strip_media_text("q ![a](b) [[doc:1|n.md]] [[media:/media/c.png]]!") == "q   !"
    assert main._title_from("![a.png](/media/a.png) [[doc:1|n]] Hello there") == "Hello there"
    assert main._salvage_media_refs("MEDIA:/tmp/a b.png MEDIA:/tmp/c.png") == \
        "MEDIA:/tmp/a b.png [[media:/tmp/c.png]]"
    long = "/media/" + "x" * 900 + ".png"
    assert keep(f"[[media:{long}]]") == f"[[media:{long}]]"


def test_picture_markers_are_found_exactly_as_the_pattern_finds_them():
    import random
    rng = random.Random(7)
    parts = ["[[pic:", "[[ PIC :", "[[\npic:", "]]", "]", "\n", "a cat", "|", "[[", "`", " "]
    for _ in range(3000):
        text = "".join(rng.choices(parts, k=rng.randrange(1, 14)))
        assert image_jobs._sub_markers(lambda m: f"<{m.group(1)}>", text) == \
            image_jobs.PIC_MARKER_RE.sub(lambda m: f"<{m.group(1)}>", text), text
