"""KOVA patch-version bump helper (always +0.0.1)."""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
from pathlib import Path

_SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")


def bump_patch(version: str) -> str:
    """Return the version with its patch number incremented by 1."""
    if not isinstance(version, str):
        raise ValueError("version must be a string")
    match = _SEMVER.fullmatch(version)
    if not match:
        raise ValueError(f"invalid version: {version!r}")
    major, minor, patch = (int(part) for part in match.groups())
    return f"{major}.{minor}.{patch + 1}"


def bump_package_json(path) -> dict:
    """Bump the `version` field in a package.json-style file and return it."""
    target = Path(path)
    try:
        raw = target.read_text(encoding="utf-8")
        doc = json.loads(raw)
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read package json: {exc}") from exc
    if not isinstance(doc, dict):
        raise ValueError("package json root must be an object")
    old_version = doc.get("version")
    if not isinstance(old_version, str):
        raise ValueError("package json is missing a string 'version' field")
    doc["version"] = bump_patch(old_version)

    serialized = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
    fd, tmp_name = tempfile.mkstemp(dir=str(target.parent), prefix=".bump-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(serialized)
        os.replace(tmp_name, target)
    except OSError as exc:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise ValueError(f"cannot write package json: {exc}") from exc
    return doc


def main(argv=None) -> int:
    args = sys.argv[1:] if argv is None else list(argv)
    if len(args) != 1:
        print("usage: python bump.py <package.json>", file=sys.stderr)
        return 2
    try:
        updated = bump_package_json(args[0])
    except ValueError as exc:
        print(f"bump error: {exc}", file=sys.stderr)
        return 1
    print(updated["version"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
