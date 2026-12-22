"""Openings with no end cost nothing, and what matches is unchanged."""
from __future__ import annotations

import random
import re
import time

import pytest

from app import advisor, main, openclaw_text
from app.closed_re import ClosedPattern

PATTERNS = [main._MEDIA_DIRECTIVE_RE, main._DOC_REF_RE, main._IMG_MD_RE, main._IMG_MD_URL_RE,
            openclaw_text._REASONING_TAG_RE, advisor._THINK_BLOCK_RE]


@pytest.mark.parametrize("p", PATTERNS, ids=lambda p: p.pattern.pattern[:20])
def test_the_matches_are_those_of_the_plain_pattern(p):
    rnd = random.Random(7)
    bits = ["[[media:", "[[doc:", "]]", "|", "a", "/x.png", "![", "](", ")", "<think>", "</think>", " ", "\n",
            "<thinking a=1>", "</thinking >", "[", "]", "<", ">"]
    for _ in range(4000):
        text = "".join(rnd.choice(bits) for _ in range(rnd.randint(1, 14)))
        assert isinstance(p, ClosedPattern) and isinstance(p.pattern, re.Pattern)
        assert p.sub("#", text) == p.pattern.sub("#", text), text
        assert p.findall(text) == p.pattern.findall(text), text
        assert [m.span() for m in p.finditer(text)] == [m.span() for m in p.pattern.finditer(text)], text


@pytest.mark.parametrize("bit", ["<think>", "<thinking>", "![a](/", "![](", "[[media:", "[[doc:a|", "[[pic:"])
def test_a_text_of_openings_is_quick(bit):
    text = (bit * 65536)[:65536]
    for fn in (main._sanitize_delta, main._canon_msg, main._title_from, main._quote_excerpt,
               main._keep_uploaded_media_only, advisor.strip_reasoning):
        t = time.process_time()
        fn(text)
        assert time.process_time() - t < 1.5, (fn.__name__, bit)       # it was up to 5 s a call
