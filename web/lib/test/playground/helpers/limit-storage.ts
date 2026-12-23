import { vi } from "vitest";

/**
 * A browser whose storage holds `chars` characters, names and values together:
 * a write that would pass that is refused and leaves the old value, as a real
 * one does. `vi.restoreAllMocks()` lifts it.
 */
export function limitStorage(chars: number): void {
  const store = window.localStorage;
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    let used = 0;
    for (let i = 0; i < store.length; i++) {
      const other = store.key(i)!;
      if (other !== key) used += other.length + store.getItem(other)!.length;
    }
    if (used + key.length + value.length > chars) throw new DOMException("full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
}

/** Leaves room for `spare` more characters, whatever is stored now. */
export function leaveRoomFor(spare: number): void {
  const store = window.localStorage;
  let used = 0;
  for (let i = 0; i < store.length; i++) used += store.key(i)!.length + store.getItem(store.key(i)!)!.length;
  limitStorage(used + spare);
}
