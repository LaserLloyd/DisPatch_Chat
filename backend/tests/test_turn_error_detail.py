"""A turn error's ``detail`` (the provider's address and what it said, llm_api.ApiError) is the
Admin's to read: the frame scoper drops it for every other profile, the shared landing
included, and keeps the short message (SPEC §5: connections and keys are the Admin's)."""
from __future__ import annotations

import re
from pathlib import Path

from app import llm_api, main, ownership, policy


def _who(role: str, pid: str):
    return policy.Principal(kind="profile", role=role, profile_id=pid, name=pid,
                            permissions=frozenset({"use_chat"}))


def test_a_turn_error_reaches_a_non_admin_without_its_detail():
    frame = {"type": "error", "thread_id": "t-err-1", "message": "Could not reach the provider",
             "detail": "Nothing answered at http://192.0.2.44:1234/v1/chat/completions."}
    for role in ("user", "basic"):
        ownership.remember("t-err-1", f"{role}-1")
        out = main.scope_frame_for_principal(frame, _who(role, f"{role}-1"))
        assert out is not None and "can't be reached" in out["message"], role
        assert "detail" not in out and "192.0.2.44" not in str(out), role
    ownership.remember("t-err-1", "admin-1")
    out = main.scope_frame_for_principal(frame, _who("admin", "admin-1"))
    assert out["detail"] == frame["detail"]                   # an Admin's own chat: the detail
    assert "detail" in frame                                   # the shared frame is not edited


def test_every_provider_failure_has_words_for_somebody_without_the_key():
    """A child reads "The provider rejected the API key" and can do nothing with it."""
    src = Path(llm_api.__file__).read_text(encoding="utf-8")
    body = src[src.index("def _status_error("):src.index("# Anthropic (official SDK")]
    written = set(re.findall(r'ApiError\(\s*"([^"]+)"', body))
    assert len(written) >= 8 and written <= set(llm_api.PLAIN_MESSAGES)
    for plain in llm_api.PLAIN_MESSAGES.values():
        assert "API key" not in plain and "provider" not in plain.lower()


def test_an_admin_reads_the_technical_message_and_others_the_plain_one():
    frame = {"type": "error", "thread_id": "t-err-2", "message": "The provider rejected the API key", "detail": "x"}
    ownership.remember("t-err-2", "p-1")
    child = main.scope_frame_for_principal(frame, _who("basic", "p-1"))
    assert "person who looks after DisPatch" in child["message"]
    assert main.scope_frame_for_principal(frame, _who("admin", "p-1"))["message"] == frame["message"]
    other = {**frame, "message": "Something went wrong."}
    assert main.scope_frame_for_principal(other, _who("basic", "p-1"))["message"] == "Something went wrong."
