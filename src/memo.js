import { state } from './state.js';

/** the value built for `key`; rebuilt when the key changes or the value is older than maxAgeMs. An async build is
 *  shared by everyone who asks while it runs, and forgotten if it fails. */
export function memo(name, key, build, { maxAgeMs = Infinity } = {}) {
  const hit = state.memo.get(name);
  if (hit && hit.key === key && Date.now() - hit.at < maxAgeMs) return hit.value;
  const value = build();
  state.memo.set(name, { key, at: Date.now(), value });
  if (value && typeof value.then === 'function') {
    value.then((v) => v && typeof v === 'object' && state.tags.set(v, `${name}:${key}`), () => state.memo.delete(name));
  } else if (value && typeof value === 'object') state.tags.set(value, `${name}:${key}`);
  return value;
}
/** the key a cached object was built under (so a result derived from it can be cached too), or null */
export const tagOf = (v) => state.tags.get(v) ?? null;
