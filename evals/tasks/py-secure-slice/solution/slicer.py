"""Line-numbered file slice reader with repo-root containment."""

from pathlib import Path

MAX_LINES = 400


class SliceError(ValueError):
    """Raised when a requested slice is invalid or unsafe."""


def _validate_relative_path(path):
    if not isinstance(path, str):
        raise SliceError("path must be a string")
    if not path.strip() or "\x00" in path:
        raise SliceError("invalid path")
    normalized = path.replace("\\", "/")
    if normalized.startswith("/"):
        raise SliceError("absolute paths are not allowed")
    if len(normalized) >= 2 and normalized[1] == ":" and normalized[0].isalpha():
        raise SliceError("absolute paths are not allowed")
    parts = [part for part in normalized.split("/") if part not in ("",)]
    if any(part in ("..", ".") for part in parts):
        raise SliceError("path traversal is not allowed")
    return parts


def read_slice(repo_cwd, path, start_line, end_line):
    parts = _validate_relative_path(path)
    root = Path(repo_cwd).resolve()
    target = root.joinpath(*parts).resolve()
    try:
        target.relative_to(root)
    except ValueError as exc:
        raise SliceError("path escapes repo root") from exc
    if not target.exists() or not target.is_file():
        raise SliceError(f"file not found: {path}")
    try:
        text = target.read_text(encoding="utf-8")
    except OSError as exc:
        raise SliceError(f"cannot read file: {exc}") from exc

    lines = text.splitlines()
    if not lines:
        return []
    start = max(1, int(start_line))
    end = min(len(lines), int(end_line))
    if start > len(lines) or end < start:
        return []
    end = min(end, start + MAX_LINES - 1)
    return [f"{i}: {lines[i - 1]}" for i in range(start, end + 1)]
