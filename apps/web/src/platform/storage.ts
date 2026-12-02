export interface PlatformStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** Some webviews and private browsing configurations throw even while reading localStorage. */
export function safeStorage(source: () => Storage): PlatformStorage {
  const memory = new Map<string, string | null>();
  return {
    get(key) {
      if (memory.has(key)) return memory.get(key) ?? null;
      try {
        return source().getItem(key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      memory.set(key, value);
      try {
        source().setItem(key, value);
      } catch {
        /* keep the current tab usable */
      }
    },
    remove(key) {
      memory.set(key, null);
      try {
        source().removeItem(key);
      } catch {
        /* keep the current tab usable */
      }
    },
  };
}

export const browserStorage = safeStorage(() => window.localStorage);
