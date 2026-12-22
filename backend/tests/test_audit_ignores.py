"""The dependency audit ignores one advisory because the code it is about is never used here.

CVE-2026-137940 is in Pillow's ``ImageMath``. When this fails, either drop the new use or drop
the ``--ignore-vuln`` in ``.github/workflows/ci.yml`` and ``scripts/ci-local.sh``."""
from __future__ import annotations

from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def test_nothing_uses_pillows_image_math():
    users = [str(p.relative_to(REPO)) for folder in ("backend/app", "apps", "scripts")
             for p in (REPO / folder).rglob("*.py")
             if "ImageMath" in p.read_text(encoding="utf-8", errors="replace")]
    assert users == []
