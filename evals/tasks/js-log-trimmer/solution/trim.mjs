// ANSI-aware log trimmer with duplicate collapsing and diagnostics prioritization.
const ANSI_OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const IMPORTANT = /\b(error|warn|warning|fail|failed|panic|exception)\b/i;

export function trimOutput(raw, options = {}) {
  const requested = Number(options?.maxLines);
  const maxLines = Number.isFinite(requested) ? Math.max(1, Math.trunc(requested)) : 60;

  const text = String(raw ?? "")
    .replace(ANSI_OSC, "")
    .replace(ANSI_CSI, "")
    .replace(/\r\n?/g, "\n");

  const collapsed = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\s+$/u, "");
    if (!line.trim()) continue;
    const previous = collapsed[collapsed.length - 1];
    if (previous && previous.text === line) {
      previous.count += 1;
    } else {
      collapsed.push({ text: line, count: 1 });
    }
  }

  const rendered = collapsed.map(({ text: line, count }) =>
    count > 1 ? `${line} [x${count}]` : line
  );
  if (rendered.length <= maxLines) {
    return rendered.join("\n");
  }

  const important = rendered.filter((line) => IMPORTANT.test(line));
  const others = rendered.filter((line) => !IMPORTANT.test(line));
  const pickedImportant = important.slice(0, maxLines);
  const remainingSlots = maxLines - pickedImportant.length;
  const pickedOthers = remainingSlots > 0 ? others.slice(0, remainingSlots) : [];
  const included = pickedImportant.length + pickedOthers.length;
  const omitted = rendered.length - included;

  const out = [...pickedImportant];
  if (pickedOthers.length > 0) {
    if (pickedImportant.length > 0) {
      out.push("--- other lines ---");
    }
    out.push(...pickedOthers);
  }
  out.push(`... (${omitted} more lines omitted)`);
  return out.join("\n");
}
