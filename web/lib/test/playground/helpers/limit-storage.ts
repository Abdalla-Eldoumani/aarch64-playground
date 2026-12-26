import { vi } from "vitest";

const characters = (text: string) => text.length;
// The browser's own, however often a test changes the limit.
const { setItem } = Storage.prototype;
/** Safari's way: a text with one character past ÿ takes two bytes for each. */
export const bytes = (text: string) => text.length * (/[^\0-\xff]/.test(text) ? 2 : 1);

/**
 * A browser whose storage holds `chars` characters, names and values together:
 * a write that would pass that is refused and leaves the old value, as a real
 * one does. `vi.restoreAllMocks()` lifts it.
 */
export function limitStorage(chars: number, weigh = characters): void {
  const store = window.localStorage;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    let used = 0;
    for (let i = 0; i < store.length; i++) {
      const other = store.key(i)!;
      if (other !== key) used += other.length + weigh(store.getItem(other)!);
    }
    if (used + key.length + weigh(value) > chars) throw new DOMException("full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
}

/** Leaves room for `spare` more characters, whatever is stored now. */
export function leaveRoomFor(spare: number, weigh = characters): void {
  const store = window.localStorage;
  let used = 0;
  for (let i = 0; i < store.length; i++) used += store.key(i)!.length + weigh(store.getItem(store.key(i)!)!);
  limitStorage(used + spare, weigh);
}
