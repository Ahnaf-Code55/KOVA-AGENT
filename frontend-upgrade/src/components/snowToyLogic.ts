export interface SnowBall {
  id: number;
  x: number;
  y: number;
  r: number;
  vy: number;
  parentId: number | null;
}

export const DRIFT_COLS = 72;
export const MAX_DRIFT_HEIGHT = 22;
export const MIN_BALL_R = 6;
export const MAX_BALL_R = 20;

export function createInitialDrift(cols = DRIFT_COLS): number[] {
  const out: number[] = [];
  for (let i = 0; i < cols; i += 1) {
    const t = i / Math.max(1, cols - 1);
    const edgeTaper = Math.sin(t * Math.PI);
    const wave =
      0.55 +
      0.28 * Math.sin(t * Math.PI * 3.1 + 0.4) +
      0.17 * Math.cos(t * Math.PI * 5.7 + 1.1);
    out.push(Math.max(1.2, edgeTaper * (4 + wave * 8)));
  }
  return out;
}

export function stackDepthOf(ball: SnowBall, all: readonly SnowBall[]): number {
  let depth = 1;
  let cur: SnowBall | undefined = ball;
  const seen = new Set<number>([ball.id]);
  while (cur && cur.parentId !== null) {
    if (seen.has(cur.parentId)) break;
    seen.add(cur.parentId);
    const parent = all.find(b => b.id === cur!.parentId);
    if (!parent) break;
    depth += 1;
    cur = parent;
  }
  return depth;
}

export function childrenOf(id: number, all: readonly SnowBall[]): SnowBall[] {
  return all.filter(b => b.parentId === id);
}

/**
 * Returns the top-most stack target ball that `dragged` can snap onto, if close enough.
 */
export function findStackTarget(
  dragged: SnowBall,
  all: readonly SnowBall[],
  canvasHeight: number,
): SnowBall | null {
  let best: SnowBall | null = null;
  let bestDist = Infinity;
  for (const candidate of all) {
    if (candidate.id === dragged.id) continue;
    // Ignore balls that already have something sitting on top of them
    if (all.some(b => b.parentId === candidate.id && b.id !== dragged.id)) continue;
    const depth = stackDepthOf(candidate, all);
    if (depth >= 4) continue;
    const dx = Math.abs(dragged.x - candidate.x);
    const snapX = (candidate.r + dragged.r) * 0.78;
    const dy = dragged.y - candidate.y;
    if (dx <= snapX && dy <= candidate.r * 0.8 && dy >= -(candidate.r + dragged.r + 36)) {
      const dist = dx + Math.abs(dragged.y - (candidate.y - candidate.r - dragged.r * 0.72));
      if (dist < bestDist && candidate.y - candidate.r - dragged.r * 1.4 > -canvasHeight) {
        bestDist = dist;
        best = candidate;
      }
    }
  }
  return best;
}

export function clearDriftAt(
  heights: number[],
  normX: number,
  spread = 0.045,
  amount = 1.9,
): number {
  let removed = 0;
  for (let i = 0; i < heights.length; i += 1) {
    const colX = i / Math.max(1, heights.length - 1);
    const dist = Math.abs(colX - normX);
    if (dist < spread) {
      const factor = 1 - dist / spread;
      const take = Math.min(heights[i], amount * factor);
      heights[i] = Math.max(0, heights[i] - take);
      removed += take;
    }
  }
  return removed;
}
