// Trailing-edge debounce with argument forwarding, this binding, cancel and flush.
export function debounce(fn, wait = 0) {
  if (typeof fn !== "function") {
    throw new TypeError("debounce expects a function");
  }
  let timer = null;
  let lastArgs;
  let lastThis;

  function invoke() {
    const args = lastArgs;
    const ctx = lastThis;
    lastArgs = undefined;
    lastThis = undefined;
    return fn.apply(ctx, args);
  }

  function debounced(...args) {
    lastArgs = args;
    lastThis = this;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      invoke();
    }, wait);
  }

  debounced.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    lastArgs = undefined;
    lastThis = undefined;
  };

  debounced.flush = () => {
    if (!timer) return undefined;
    clearTimeout(timer);
    timer = null;
    return invoke();
  };

  debounced.pending = () => timer !== null;

  return debounced;
}
