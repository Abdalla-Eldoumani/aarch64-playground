// Exactly the IndexedDB surface lib/playground/vfs-persist and written-files
// touch (open, one store, get and put in a transaction), over a plain Map that
// stands for the browser's disk: every tab of a test opens the same one. A
// transaction runs alone and completes once its last request is answered.
// `late` holds each open back, and a write that the store `refuses` ends its
// transaction with nothing written, as a full disk does. The answer counts the
// connections made, and the ones still open.

type Handler = (() => void) | null;

export function installIdbStub(
  disk: Map<string, unknown>,
  late = () => Promise.resolve(),
  refuses = () => false,
) {
  const connections = { made: 0, open: 0 };
  let queue: Array<() => Promise<void>> = [];
  let running = false;
  const pump = async () => {
    if (running) return;
    running = true;
    for (let next = queue.shift(); next; next = queue.shift()) await next();
    running = false;
  };

  const transaction = () => {
    const requests: Array<() => void> = [];
    let isAborted = false;
    const ask = <T,>(answer: () => T) => {
      const request: { result: T | undefined; onsuccess: Handler; onerror: Handler } = {
        result: undefined,
        onsuccess: null,
        onerror: null,
      };
      requests.push(() => {
        request.result = answer();
        request.onsuccess?.();
      });
      return request;
    };
    const tx = {
      oncomplete: null as Handler,
      onerror: null as Handler,
      onabort: null as Handler,
      objectStore: () => ({
        get: (key: string) => ask(() => structuredClone(disk.get(key))),
        put: (value: unknown, key: string) => {
          const copy = structuredClone(value);
          return ask(() => {
            isAborted = refuses();
            if (!isAborted) disk.set(key, copy);
          });
        },
      }),
    };
    queue.push(async () => {
      for (let next = requests.shift(); next; next = requests.shift()) {
        next();
        await Promise.resolve();
      }
      if (isAborted) tx.onabort?.();
      else tx.oncomplete?.();
    });
    queueMicrotask(() => void pump());
    return tx;
  };

  const open = () => {
    const request = {
      result: { objectStoreNames: { contains: () => true }, transaction, close: () => void connections.open-- },
      onupgradeneeded: null as Handler,
      onsuccess: null as Handler,
      onerror: null as Handler,
      onblocked: null as Handler,
    };
    connections.made++;
    void late().then(() => {
      connections.open++;
      request.onsuccess?.();
    });
    return request;
  };
  queue = [];
  (globalThis as Record<string, unknown>).indexedDB = { open };
  return connections;
}

export function removeIdbStub(): void {
  delete (globalThis as Record<string, unknown>).indexedDB;
}
