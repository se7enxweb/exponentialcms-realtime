/**
 * SWR: revalidate the keys whose cached data carries cache tags an event names, through SWR's global `mutate` with
 * a key filter. The data of a key says its tags when the fetcher returns the client's `ClientResult`.
 */
import type { Realtime } from './realtime.js';
import type { RealtimeEvent } from './subscription.js';
import type { InvalidationBatch } from './registry.js';

/**
 * The part of SWR's cache the binding reads (`useSWRConfig().cache`): its keys and the state of each.
 *
 * @example
 * ```ts
 * import { SWRCacheLike } from '@exponentialcms/realtime/swr';
 *
 * const cache: SWRCacheLike = useSWRConfig().cache;
 * ```
 */
export interface SWRCacheLike {
  keys(): IterableIterator<string>;
  get(key: string): { data?: unknown; _k?: unknown } | undefined;
}

/**
 * SWR's `mutate` with a key filter (`useSWRConfig().mutate`, or `mutate` of `swr`).
 *
 * @example
 * ```ts
 * import { SWRMutateLike } from '@exponentialcms/realtime/swr';
 *
 * const mutate: SWRMutateLike = useSWRConfig().mutate;
 * ```
 */
export type SWRMutateLike = (matcher: (key: unknown) => boolean) => Promise<unknown>;

function tagsOfData(data: unknown): readonly string[] | undefined {
  if (typeof data !== 'object' || data === null) {
    return undefined;
  }
  const tags = (data as { cacheTags?: unknown }).cacheTags;
  return Array.isArray(tags) && tags.every((t) => typeof t === 'string') ? (tags as string[]) : undefined;
}

/**
 * Revalidates the SWR keys an event made stale: per batch, the keys whose cached data has `cacheTags` the batch
 * names (every key with tags after a gap or a cache clear), with one `mutate(filter)`. Keys without tags are never
 * touched. Returns a function that stops it.
 *
 * @param realtime - The connection.
 * @param swr - `{ cache, mutate }` of `useSWRConfig()`.
 * @param options - `tagsOf(data)`: the tags of cached data (default: its `cacheTags`).
 *
 * @example
 * ```tsx
 * import useSWR, { useSWRConfig } from 'swr';
 * import { bindSWR } from '@exponentialcms/realtime/swr';
 *
 * function RealtimeSWR() {
 *   const { cache, mutate } = useSWRConfig();
 *   useEffect(() => bindSWR(realtime, { cache, mutate }), [cache, mutate]);
 *   return null;
 * }
 * // a fetcher that returns the ClientResult, so its cacheTags are in the cache
 * useSWR('news', () => client.execute('{ node(urlAlias: "news") { name } }'));
 * ```
 */
export function bindSWR(realtime: Realtime, swr: { cache: SWRCacheLike; mutate: SWRMutateLike }, options: { tagsOf?: (data: unknown) => readonly string[] | undefined } = {}): () => void {
  const tagsOf = options.tagsOf ?? tagsOfData;
  return realtime.onInvalidate((batch: InvalidationBatch<RealtimeEvent>) => {
    const keys = new Set<unknown>();
    for (const key of swr.cache.keys()) {
      const state = swr.cache.get(key);
      const tags = tagsOf(state?.data);
      if (tags !== undefined && batch.matches(tags)) {
        keys.add(key);
        if (state?._k !== undefined) {
          keys.add(state._k);
        }
      }
    }
    if (keys.size > 0) {
      void swr.mutate((key) => keys.has(key)).catch(() => undefined);
    }
  });
}
