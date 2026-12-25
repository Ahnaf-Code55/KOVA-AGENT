export const SWARM_EVENT_KINDS = ['spawn', 'lease', 'handoff', 'breaker', 'done'] as const;
export type SwarmEventKind = (typeof SWARM_EVENT_KINDS)[number];

export const SWARM_ZOOM_LEVELS = [0.75, 1, 1.25, 1.5] as const;

export function clampSwarmZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1.5, Math.max(0.75, Math.round(value * 100) / 100));
}

export type SwarmEvent = {
  seq: number;
  ts: number;
  agentId: string;
  parentId: string | null;
  kind: SwarmEventKind;
  rawKind: string;
  severity: 'info' | 'warn' | 'critical';
  summary: string;
};

export type SeqGap = {
  afterSeq: number;
  beforeSeq: number;
  missingCount: number;
};

export type SwarmDagNode = {
  id: string;
  agentId: string;
  parentId: string | null;
  kind: SwarmEventKind;
  severity: 'info' | 'warn' | 'critical';
  seq: number;
  ts: number;
  summary: string;
  x: number;
  y: number;
  depth: number;
};

export type SwarmDagEdge = {
  from: string;
  to: string;
};

export type SwarmDagLayout = {
  nodes: SwarmDagNode[];
  edges: SwarmDagEdge[];
  width: number;
  height: number;
  gaps: SeqGap[];
};

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

/** Sanitizes untrusted backend labels into bounded plain text for React text nodes. */
export function sanitizeSwarmLabel(raw: unknown, maxLen = 48): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(CONTROL_CHARS, '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function mapRawKindToSwarmKind(rawKind: string): SwarmEventKind {
  const k = rawKind.toLowerCase();
  if (k === 'spawn' || k === 'task_started' || k === 'job_enqueued' || k === 'job_claimed') return 'spawn';
  if (k.includes('lease') || k.includes('worktree')) return 'lease';
  if (k.includes('handoff') || k.includes('retry')) return 'handoff';
  if (k.includes('breaker') || k.includes('alert') || k.includes('stopped')) return 'breaker';
  return 'done';
}

export function normalizeSwarmEvent(value: unknown): SwarmEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const seqRaw = r.seq ?? r.id;
  if (typeof seqRaw !== 'number' || !Number.isSafeInteger(seqRaw) || seqRaw < 0) return null;
  if (typeof r.ts !== 'number' || !Number.isFinite(r.ts)) return null;
  const rawKind = sanitizeSwarmLabel(r.kind, 64) || 'done';
  const payload = r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload)
    ? (r.payload as Record<string, unknown>)
    : {};
  const agentId = sanitizeSwarmLabel(r.agentId ?? payload.agentId ?? r.actor, 64) || 'system';
  const parentRaw = r.parentId ?? payload.parentId ?? null;
  const parentId = typeof parentRaw === 'string' && parentRaw.trim()
    ? sanitizeSwarmLabel(parentRaw, 64)
    : null;
  const sevRaw = typeof r.severity === 'string' ? r.severity.toLowerCase() : '';
  const severity: 'info' | 'warn' | 'critical' =
    sevRaw === 'critical' || sevRaw === 'tripped' ? 'critical'
      : sevRaw === 'warn' || sevRaw === 'warning' ? 'warn'
        : rawKind.includes('tripped') || rawKind.includes('failed') ? 'critical'
          : rawKind.includes('alert') || rawKind.includes('retry') ? 'warn'
            : 'info';
  const detail = sanitizeSwarmLabel(
    payload.reason ?? payload.taskId ?? payload.goal ?? rawKind.replaceAll('_', ' '),
    80,
  );
  return {
    seq: seqRaw,
    ts: r.ts,
    agentId,
    parentId,
    kind: mapRawKindToSwarmKind(rawKind),
    rawKind,
    severity,
    summary: detail || rawKind.replaceAll('_', ' '),
  };
}

export function detectSeqGaps(events: SwarmEvent[]): SeqGap[] {
  if (events.length < 2) return [];
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const gaps: SeqGap[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1].seq;
    const curr = sorted[i].seq;
    if (curr > prev + 1) {
      gaps.push({ afterSeq: prev, beforeSeq: curr, missingCount: curr - prev - 1 });
    }
  }
  return gaps;
}

/** Deterministic layered DAG layout keyed by sequence order and parent relationships. */
export function layoutSwarmDag(events: SwarmEvent[], kindFilter?: SwarmEventKind | 'all'): SwarmDagLayout {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const gaps = detectSeqGaps(ordered);
  const filtered = !kindFilter || kindFilter === 'all'
    ? ordered
    : ordered.filter(e => e.kind === kindFilter);

  const depthByAgent = new Map<string, number>();
  const latestNodeByAgent = new Map<string, string>();
  const colCounts = new Map<number, number>();
  const nodes: SwarmDagNode[] = [];
  const edges: SwarmDagEdge[] = [];

  const COL_W = 196;
  const ROW_H = 82;
  const PAD_X = 24;
  const PAD_Y = 24;

  let maxDepth = 0;
  let maxRow = 0;

  for (const ev of filtered) {
    const id = `seq-${ev.seq}`;
    const parentDepth = ev.parentId ? depthByAgent.get(ev.parentId) : undefined;
    const depth = parentDepth !== undefined ? parentDepth + 1 : (depthByAgent.get(ev.agentId) ?? 0);
    if (!depthByAgent.has(ev.agentId)) depthByAgent.set(ev.agentId, depth);
    const row = colCounts.get(depth) ?? 0;
    colCounts.set(depth, row + 1);
    if (depth > maxDepth) maxDepth = depth;
    if (row > maxRow) maxRow = row;

    nodes.push({
      id,
      agentId: ev.agentId,
      parentId: ev.parentId,
      kind: ev.kind,
      severity: ev.severity,
      seq: ev.seq,
      ts: ev.ts,
      summary: ev.summary,
      x: PAD_X + depth * COL_W,
      y: PAD_Y + row * ROW_H,
      depth,
    });

    const parentNode = ev.parentId ? latestNodeByAgent.get(ev.parentId) : undefined;
    const prevSelf = latestNodeByAgent.get(ev.agentId);
    if (parentNode && parentNode !== id) {
      edges.push({ from: parentNode, to: id });
    } else if (prevSelf && prevSelf !== id) {
      edges.push({ from: prevSelf, to: id });
    }
    latestNodeByAgent.set(ev.agentId, id);
  }

  return {
    nodes,
    edges,
    width: Math.max(420, PAD_X * 2 + (maxDepth + 1) * COL_W),
    height: Math.max(160, PAD_Y * 2 + (maxRow + 1) * ROW_H),
    gaps,
  };
}
