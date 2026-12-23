"""Line-numbered file slice reader (insecure starter implementation)."""

from pathlib import Path


class SliceError(ValueError):
    """Raised when a requested slice is invalid or unsafe."""


def read_slice(repo_cwd, path, start_line, end_line):
    root = Path(repo_cwd)
    target = root / path
    lines = target.read_text(encoding="utf-8").splitlines()
    start = max(1, start_line)
    end = min(len(lines), end_line)
    return [f"{i}: {lines[i - 1]}" for i in range(start, end + 1)]
