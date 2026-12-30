// Counts what was saved today, so every platform stays far below its limits.
// The count lives in this browser, because there is no WWDB server to keep it.
import { WwdbError } from './errors.js';

export const inMemory = (value = null) => ({ get: () => value, set: v => { value = v; } });

// `platform` is a function returning the name to show.
export function dailyCap({ usage, now, limit, platform }) {
  const day = () => new Date(now()).toISOString().slice(0, 10);
  const used = () => { const u = usage.get(); return u?.day === day() ? u.bytes : 0; };
  return {
    used,
    check(bytes) {
      if (used() + bytes > limit) throw new WwdbError('limit', `The daily limit is ${limit} bytes, to go easy on ${platform()}. ${Math.max(0, limit - used())} left until midnight UTC.`);
    },
    add(bytes) { usage.set({ ...usage.get(), day: day(), bytes: used() + bytes }); },
  };
}
