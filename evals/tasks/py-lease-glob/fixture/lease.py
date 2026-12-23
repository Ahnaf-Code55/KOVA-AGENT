"""File-ownership lease pattern matching for KOVA AGENT."""

from fnmatch import fnmatch


def normalize_pattern(pattern: str) -> str:
    """Normalize a lease pattern for comparison."""
    p = pattern.strip().replace("\\", "/")
    while p.startswith("./"):
        p = p[2:]
    return p


def conflicts(requested, held):
    """Return requested patterns that overlap any held pattern.

    Each requested pattern should be returned at most once, in original order.
    """
    out = []
    for req in requested:
        r = normalize_pattern(req)
        for h in held:
            hn = normalize_pattern(h)
            if fnmatch(r, hn) or fnmatch(hn, r):
                out.append(req)
                break
    return out
