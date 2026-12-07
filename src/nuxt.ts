/**
 * Nuxt: refresh `useAsyncData` / `useFetch` entries by key when an event names one of their tags, with
 * `refreshNuxtData(keys)`, once per batch. No import of `nuxt`: pass `refreshNuxtData` in.
 */
import type { Realtime } from './realtime.js';
import type { Registration } from './registry.js';

/**
 * `refreshNuxtData` of `#app` (or `#imports`).
 *
 * @example
 * ```ts
 * import { RefreshNuxtDataLike } from '@exponentialcms/realtime/nuxt';
 *
 * const refresh: RefreshNuxtDataLike = refreshNuxtData;
 * ```
 */
export type RefreshNuxtDataLike = (keys?: string | string[]) => Promise<void>;

/**
 * The binding of {@link bindNuxtData}: say which tags a key's data has (`track`), forget a key (`untrack`), stop.
 *
 * @example
 * ```ts
 * nuxtData.track('article-news', result.cacheTags);
 * ```
 */
export interface NuxtDataBinding {
  track(key: string, tags: readonly string[] | null | undefined): void;
  untrack(key: string): void;
  /** The keys tracked. */
  readonly keys: readonly string[];
  stop(): void;
}

/**
 * Refreshes Nuxt's async data by key: `track(key, tags)` after each fetch; when a batch names one of the tags (or
 * after a gap) the keys go to one `refreshNuxtData(keys)` call.
 *
 * @param realtime - The connection (made in a client-only plugin).
 * @param refreshNuxtData - `refreshNuxtData` of `#app`.
 *
 * @example
 * ```ts
 * // plugins/realtime.client.ts
 * import { createRealtime, sseTransport } from '@exponentialcms/realtime';
 * import { bindNuxtData } from '@exponentialcms/realtime/nuxt';
 *
 * export default defineNuxtPlugin((nuxtApp) => {
 *   const realtime = createRealtime({ transport: sseTransport({ url: '/api/realtime' }) });
 *   // the refresh runs from an event, outside Nuxt's context: runWithContext gives it the app
 *   return { provide: { nuxtData: bindNuxtData(realtime, (keys) => nuxtApp.runWithContext(() => refreshNuxtData(keys))) } };
 * });
 *
 * // a page
 * const { data } = await useAsyncData('news', () => client.execute('{ node(urlAlias: "news") { name } }'));
 * if (typeof window !== 'undefined') useNuxtApp().$nuxtData.track('news', data.value?.cacheTags);
 * ```
 */
export function bindNuxtData(realtime: Realtime, refreshNuxtData: RefreshNuxtDataLike, options: { onError?: (error: unknown) => void } = {}): NuxtDataBinding {
  const registrations = new Map<string, Registration>();
  let due = new Set<string>();
  let scheduled = false;
  const refresh = (key: string): void => {
    due.add(key);
    if (scheduled) {
      return;
    }
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const keys = [...due];
      due = new Set();
      void refreshNuxtData(keys).catch((error: unknown) => options.onError?.(error));
    });
  };
  return {
    track(key, tags) {
      const list = tags ? [...tags] : [];
      const existing = registrations.get(key);
      if (existing) {
        existing.update(list);
        return;
      }
      registrations.set(key, realtime.register({ tags: list, invalidate: () => refresh(key) }));
    },
    untrack(key) {
      registrations.get(key)?.unregister();
      registrations.delete(key);
    },
    get keys() {
      return [...registrations.keys()];
    },
    stop() {
      for (const registration of registrations.values()) {
        registration.unregister();
      }
      registrations.clear();
    },
  };
}
