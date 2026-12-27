/** A remote owner's eligibility window, measured on its monotonic clock. */
export function createOwnerIdleWindow({ idleMs, now = () => performance.now() }) {
  if (!Number.isSafeInteger(idleMs) || idleMs < 1) throw new TypeError('Expected a positive idle window');
  let since = null;
  return {
    reset() { since = null; },
    ready(eligible) {
      if (!eligible) { since = null; return false; }
      const at = now();
      since ??= at;
      return at - since >= idleMs;
    },
  };
}
