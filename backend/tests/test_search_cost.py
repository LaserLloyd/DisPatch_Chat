"""A search costs a bounded amount of work, whatever is pasted into the box.

Every request and every message goes through one database connection, so a search that takes
a minute stops the whole app for everybody. Each word is a prefix match over the index; a
query of a few hundred one-letter words took 20 s on 60,000 messages.
Run: cd backend && uv run pytest tests/test_search_cost.py
"""
from __future__ import annotations

from app.database import SEARCH_TERMS_MAX, Database


def test_the_query_uses_a_bounded_number_of_distinct_words():
    letters = " ".join("abcdefghijklmnopqrstuvwxyz" * 200)
    assert len(Database._fts_query(letters).split()) == SEARCH_TERMS_MAX
    assert Database._fts_query("a A a a") == '"a"*'


def test_an_ordinary_search_is_what_it_was():
    assert Database._fts_query('the "red" car!') == '"the"* "red"* "car"*'
    assert Database._fts_query("...") == ""


async def test_a_pasted_paragraph_still_finds_its_message(tmp_path):
    db = Database(tmp_path / "chats.db")
    await db.connect()
    try:
        t = await db.create_thread("alpha", owner_profile_id=None)
        text = " ".join(f"word{i} of the plan" for i in range(40))
        msg = await db.add_message(t.id, "user", text)
        await db.add_message(t.id, "user", "something else of the plan")
        assert [r["id"] for r in await db.search_messages(text)] == [msg.id]
    finally:
        await db.close()
