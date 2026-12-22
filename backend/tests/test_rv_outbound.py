"""Outbound review, December 2026: small guards that have no file of their own.

What DisPatch starts or calls must stop when it is told to, must not take a key to another host,
and a mistyped address is a sentence, never a crash.
"""
from __future__ import annotations

import os
import subprocess
import sys
import time
import urllib.request

from app import connections, openclaw, pool_guard, tools

#: Starts a grandchild that holds the output pipes open, says its pid, then waits.
PARENT = ("import subprocess, sys, time\n"
          "c = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
          "print(c.pid, flush=True)\n"
          "time.sleep(60)\n")


def _alive(pid: int) -> bool:
    if sys.platform == "win32":
        out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, text=True,
                             check=False).stdout
        return str(pid) in out.split()
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def _gone(pid: int) -> bool:
    end = time.monotonic() + 10
    while time.monotonic() < end:
        if not _alive(pid):
            return True
        time.sleep(0.1)
    return False


def test_stopping_the_agent_program_stops_what_it_started():
    """Windows has no process groups to signal: the stop raised AttributeError there, the turn
    failed with "Something went wrong" and the program kept running."""
    proc = subprocess.Popen([sys.executable, "-c", PARENT], stdout=subprocess.PIPE, text=True,
                            start_new_session=True)
    child = int(proc.stdout.readline())
    openclaw._kill_tree(proc)
    assert proc.wait(timeout=10) is not None
    assert _gone(child)


def test_a_tool_refresh_past_its_time_is_stopped_with_its_children(tmp_path):
    note = tmp_path / "pid"
    code = PARENT.replace("print(c.pid, flush=True)", f"open({str(note)!r}, 'w').write(str(c.pid))")
    tool = tools.Tool(id="bench", kind="static", root=str(tmp_path),
                      refresh=tools.Refresh(argv=(sys.executable, "-c", code), timeout_s=4))
    started = time.monotonic()
    body = tools.run_refresh(tool)
    assert body["rc"] == 124 and "timed out" in body["stderr_tail"]
    assert time.monotonic() - started < 30
    assert _gone(int(note.read_text()))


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
