let cached = "";
let cachedAt = -Infinity;
let cachedOffset = NaN;

/**
 * The IANA zone of the computer running this code, written next to timed tasks.
 * Looking it up is slow enough to matter when parsing thousands of tasks, so it
 * is reused for a second unless the clock's offset changed.
 */
export function deviceTimeZone(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  const age = now.getTime() - cachedAt;
  if (!(age >= 0 && age < 1000) || offset !== cachedOffset) {
    cached = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    cachedAt = now.getTime();
    cachedOffset = offset;
  }
  return cached;
}
