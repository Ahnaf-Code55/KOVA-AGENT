// Latest-request gate: only the newest issued token is current.
export function createLatestGate() {
  let latest = 0;
  return {
    next() {
      latest += 1;
      return latest;
    },
    isCurrent(token) {
      return typeof token === "number" && Number.isInteger(token) && token === latest;
    },
    invalidate() {
      latest += 1;
      return undefined;
    },
  };
}
