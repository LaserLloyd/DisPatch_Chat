"""Outbound review, December 2026: small guards that have no file of their own.

What DisPatch starts or calls must stop when it is told to, must not take a key to another host,
and a mistyped address is a sentence, never a crash.
"""
from __future__ import annotations

import urllib.request

from app import connections, pool_guard


def test_the_rig_key_stays_with_the_rig_when_the_lease_read_is_redirected(monkeypatch):
    """urllib copies ordinary headers onto the redirected request, whatever host that names."""
    sent = []

    class Answer:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return b"{}"

    monkeypatch.setattr(connections, "credential_for_url", lambda url: "rig-key")
    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=0: sent.append(req) or Answer())
    pool_guard._fetch_leases("http://rig.example:1234/api/leases")
    assert sent[0].get_header("Authorization") == "Bearer rig-key"
    onward = urllib.request.HTTPRedirectHandler().redirect_request(
        sent[0], None, 302, "Found", {}, "http://elsewhere.example/")
    assert onward.get_header("Authorization") is None
