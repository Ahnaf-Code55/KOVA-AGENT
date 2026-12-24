// Starter implementation: every token is treated as current.
export function createLatestGate() {
  let latest = 0;
  return {
    next() {
      latest += 1;
      return latest;
    },
    isCurrent(token) {
      return token !== undefined;
    },
    invalidate() {
      // TODO: make outstanding tokens stale.
    },
  };
}
