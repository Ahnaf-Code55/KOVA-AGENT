"""File-ownership lease pattern matching for KOVA AGENT."""

from fnmatch import fnmatchcase
import posixpath
import re

_DRIVE_PREFIX = re.compile(r"^[A-Za-z]:")


def normalize_pattern(pattern: str) -> str:
    """Normalize a lease pattern for comparison.

    Raises ValueError for empty, absolute, or repo-escaping patterns.
    """
    if not isinstance(pattern, str):
        raise ValueError("lease pattern must be a string")
    raw = pattern.strip().replace("\\", "/")
    if not raw:
        raise ValueError("lease pattern must not be empty")
    if raw.startswith("/") or _DRIVE_PREFIX.match(raw):
        raise ValueError(f"lease pattern must be repo-relative: {pattern!r}")

    is_dir = raw.endswith("/")
    norm = posixpath.normpath(raw)
    if norm in ("", ".", "..") or norm.startswith("../"):
        raise ValueError(f"lease pattern escapes repo root: {pattern!r}")
    if is_dir and not norm.endswith("/**"):
        norm = f"{norm}/**"
    return norm


def _has_wildcard(pattern: str) -> bool:
    return any(ch in pattern for ch in "*?[")


def _overlaps(a: str, b: str) -> bool:
    if fnmatchcase(a, b) or fnmatchcase(b, a):
        return True
    if not _has_wildcard(a) and (b == a or b.startswith(a + "/")):
        return True
    if not _has_wildcard(b) and (a == b or a.startswith(b + "/")):
        return True
    return False


def conflicts(requested, held):
    """Return requested patterns that overlap any held pattern.

    Each requested pattern is returned at most once, in original order.
    """
    normalized_held = [normalize_pattern(h) for h in held]
    out = []
    seen = set()
    for req in requested:
        if req in seen:
            continue
        r = normalize_pattern(req)
        if any(_overlaps(r, hn) for hn in normalized_held):
            seen.add(req)
            out.append(req)
    return out
