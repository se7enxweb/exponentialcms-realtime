/**
 * TanStack Query (React, Vue, Solid, Svelte, Angular Query alike): invalidate the queries whose cache tags an event
 * names, through `queryClient.invalidateQueries({ predicate })`. A query says its tags in `meta.cacheTags`, or by
 * returning the client's `ClientResult` (which has `cacheTags`) from its `queryFn`.
 */
import type { Realtime } from './realtime.js';
import type { InvalidationBatch } from './registry.js';
import type { RealtimeEvent } from './subscription.js';

/**
 * The part of a TanStack query the binding reads.
 *
 * @example
 * ```ts
 * import { TanStackQueryLike } from '@exponentialcms/realtime/tanstack';
 *
 * const query: TanStackQueryLike = { queryKey: ['article', 'news'], meta: { cacheTags: ['c312'] }, state: { data: undefined } };
 * ```
 */
export interface TanStackQueryLike {
  queryKey: readonly unknown[];
  meta?: Record<string, unknown> | undefined;
  state: { data: unknown };
}

/**
 * The part of a TanStack QueryClient the binding uses.
 *
 * @example
 * ```ts
 * import { TanStackQueryClientLike } from '@exponentialcms/realtime/tanstack';
 *
 * const client: TanStackQueryClientLike = queryClient;
 * ```
 */
export interface TanStackQueryClientLike {
  invalidateQueries(filters: { predicate: (query: TanStackQueryLike) => boolean; refetchType?: 'active' | 'inactive' | 'all' | 'none' }): Promise<void> | void;
}

/**
 * Options of {@link bindTanStackQuery}.
 *
 * @example
 * ```ts
 * import { TanStackBindingOptions } from '@exponentialcms/realtime/tanstack';
 *
 * const options: TanStackBindingOptions = { refetchType: 'active' };
 * ```
 */
export interface TanStackBindingOptions {
  /** The tags of a query (default: `meta.cacheTags`, else `state.data.cacheTags`). Undefined: not a query of the site. */
  tagsOf?: (query: TanStackQueryLike) => readonly string[] | undefined;
  /** Which matching queries refetch now (TanStack's default: active ones; the others are marked stale). */
  refetchType?: 'active' | 'inactive' | 'all' | 'none';
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : undefined;
}

/**
 * The cache tags of a TanStack query: `meta.cacheTags`, else the `cacheTags` of its data (a `ClientResult`).
 *
 * @param query - A query of the QueryClient's cache.
 *
 * @example
 * ```ts
 * import { tanStackTagsOf } from '@exponentialcms/realtime/tanstack';
 *
 * tanStackTagsOf({ queryKey: ['a'], state: { data: { data: {}, cacheTags: ['c1'] } } }); // ['c1']
 * ```
 */
export function tanStackTagsOf(query: TanStackQueryLike): readonly string[] | undefined {
  const fromMeta = stringList(query.meta?.['cacheTags']);
  if (fromMeta) {
    return fromMeta;
  }
  const data = query.state.data;
  return typeof data === 'object' && data !== null ? stringList((data as { cacheTags?: unknown }).cacheTags) : undefined;
}

/**
 * Invalidates the TanStack queries an event made stale: one `invalidateQueries` per batch, with a predicate that
 * matches the queries whose tags the batch names (every query of the site after a gap or a cache clear). Queries
 * without tags (not of the site) are never touched. Returns a function that stops it.
 *
 * @param realtime - The connection.
 * @param queryClient - The QueryClient.
 * @param options - See {@link TanStackBindingOptions}.
 *
 * @example
 * ```ts
 * import { QueryClient, useQuery } from '@tanstack/react-query';
 * import { bindTanStackQuery } from '@exponentialcms/realtime/tanstack';
 *
 * const queryClient = new QueryClient();
 * bindTanStackQuery(realtime, queryClient);
 *
 * // a query: return the ClientResult, so its cacheTags are in the data
 * useQuery({ queryKey: ['news'], queryFn: () => client.execute('{ node(urlAlias: "news") { name } }') });
 * ```
 */
export function bindTanStackQuery(realtime: Realtime, queryClient: TanStackQueryClientLike, options: TanStackBindingOptions = {}): () => void {
  const tagsOf = options.tagsOf ?? tanStackTagsOf;
  return realtime.onInvalidate((batch: InvalidationBatch<RealtimeEvent>) => {
    const filters: { predicate: (query: TanStackQueryLike) => boolean; refetchType?: 'active' | 'inactive' | 'all' | 'none' } = {
      predicate: (query) => {
        const tags = tagsOf(query);
        return tags !== undefined && batch.matches(tags);
      },
    };
    if (options.refetchType !== undefined) {
      filters.refetchType = options.refetchType;
    }
    void Promise.resolve(queryClient.invalidateQueries(filters)).catch(() => undefined);
  });
}
