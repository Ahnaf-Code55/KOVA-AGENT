// Buggy trailing-edge debounce. Fix it without changing the signature.
export function debounce(fn, wait = 0) {
  let timer = null;
  return (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(), wait);
  };
}
