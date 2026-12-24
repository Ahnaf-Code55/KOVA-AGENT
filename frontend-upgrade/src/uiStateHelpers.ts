export type SkeletonVariant = 'line' | 'row' | 'card' | 'bubble';

/** Bounded, deterministic skeleton item count so bad props cannot flood the DOM. */
export function skeletonKeys(count: number): number[] {
  const safe = Number.isFinite(count) ? Math.max(1, Math.min(12, Math.floor(count))) : 1;
  return Array.from({ length: safe }, (_, index) => index);
}
