"""Starter implementation for the KOVA patch-version bump helper."""

from __future__ import annotations

import json
from pathlib import Path


def bump_patch(version: str) -> str:
    """Return the version with its patch number incremented by 1."""
    return version


def bump_package_json(path) -> dict:
    """Bump the `version` field in a package.json-style file and return it."""
    return json.loads(Path(path).read_text(encoding="utf-8"))
