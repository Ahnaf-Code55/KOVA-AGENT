export const FLAME_WARN_IDENTICAL = 3;
export const FLAME_TRIPPED_IDENTICAL = 6;
export const FLAME_WARN_TPM = 100_000;
export const FLAME_TRIPPED_TPM = 250_000;
export const FLAME_RATE_MIN_SPAN_MS = 10_000;

export type UsageSample = {
  agentId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  costUsd: number;
  createdAt: number;
};

export type FlameSegment = {
  key: string;
  label: string;
  turns: number;
  tokens: number;
  costUsd: number;
  sharePct: number;
};

export type RunawayAlert = {
  severity: 'warn' | 'tripped';
  agentId: string;
  reason: 'repeated_identical_calls' | 'tokens_per_min_spike';
  tokensPerMin: number;
};

export function buildFlamegraphSegments(
  rows: Array<{ key: string; turns: number; inputTokens: number; outputTokens: number; cacheReadTokens?: number; costUsd: number }>,
): FlameSegment[] {
  const totals = new Map<string, { turns: number; tokens: number; costUsd: number }>();
  for (const row of rows) {
    const key = row.key.trim() || 'unknown';
    const prev = totals.get(key) ?? { turns: 0, tokens: 0, costUsd: 0 };
    const tokens = Math.max(0, row.inputTokens) + Math.max(0, row.outputTokens) + Math.max(0, row.cacheReadTokens ?? 0);
    const cost = Number.isFinite(row.costUsd) && row.costUsd > 0 ? row.costUsd : 0;
    totals.set(key, {
      turns: prev.turns + Math.max(0, row.turns),
      tokens: prev.tokens + tokens,
      costUsd: prev.costUsd + cost,
    });
  }
  const grandCost = [...totals.values()].reduce((acc, v) => acc + v.costUsd, 0);
  const grandTokens = [...totals.values()].reduce((acc, v) => acc + v.tokens, 0);
  return [...totals.entries()]
    .map(([key, v]) => ({
      key,
      label: key,
      turns: v.turns,
      tokens: v.tokens,
      costUsd: v.costUsd,
      sharePct: grandCost > 0
        ? Math.min(100, (v.costUsd / grandCost) * 100)
        : grandTokens > 0
          ? Math.min(100, (v.tokens / grandTokens) * 100)
          : 0,
    }))
    .sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens || a.key.localeCompare(b.key));
}

/** Deterministic client-side runaway detector matching backend thresholds (#101). */
export function detectRunawayAlerts(samples: UsageSample[]): RunawayAlert[] {
  const alerts: RunawayAlert[] = [];
  const byAgent = new Map<string, UsageSample[]>();
  for (const s of samples) {
    const list = byAgent.get(s.agentId) ?? [];
    list.push(s);
    byAgent.set(s.agentId, list);
  }
  for (const [agentId, list] of byAgent.entries()) {
    const sorted = [...list].sort((a, b) => a.createdAt - b.createdAt);
    let lastSig = '';
    let run = 0;
    let warned = false;
    let tripped = false;
    let totalTokens = 0;
    for (const s of sorted) {
      const tok = Math.max(0, s.inputTokens) + Math.max(0, s.outputTokens) + Math.max(0, s.cacheReadTokens ?? 0);
      totalTokens += tok;
      const sig = `${s.model}|${s.inputTokens}|${s.outputTokens}|${s.cacheReadTokens ?? 0}`;
      if (sig === lastSig) {
        run += 1;
      } else {
        lastSig = sig;
        run = 1;
        warned = false;
        tripped = false;
      }
      if (run === FLAME_WARN_IDENTICAL && !warned) {
        warned = true;
        alerts.push({ severity: 'warn', agentId, reason: 'repeated_identical_calls', tokensPerMin: 0 });
      }
      if (run === FLAME_TRIPPED_IDENTICAL && !tripped) {
        tripped = true;
        alerts.push({ severity: 'tripped', agentId, reason: 'repeated_identical_calls', tokensPerMin: 0 });
      }
    }
    if (sorted.length >= 2) {
      const span = sorted[sorted.length - 1].createdAt - sorted[0].createdAt;
      if (span >= FLAME_RATE_MIN_SPAN_MS) {
        const tpm = Math.round((totalTokens * 60_000) / span);
        if (tpm >= FLAME_TRIPPED_TPM) {
          alerts.push({ severity: 'tripped', agentId, reason: 'tokens_per_min_spike', tokensPerMin: tpm });
        } else if (tpm >= FLAME_WARN_TPM) {
          alerts.push({ severity: 'warn', agentId, reason: 'tokens_per_min_spike', tokensPerMin: tpm });
        }
      }
    }
  }
  return alerts;
}
