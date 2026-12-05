/**
 * Next.js: refresh the server-rendered page in the browser when an event names one of its tags
 * (`router.refresh()`), and drop tags of the Next.js data cache on the server (`revalidateTag`) from a long-lived
 * process. No import of `next`: pass `router` and `revalidateTag` in.
 */
import type { Realtime } from './realtime.js';
import type { InvalidationBatch, Registration } from './registry.js';
import type { RealtimeEvent } from './subscription.js';

/**
 * The part of the App Router's router the binding uses (`useRouter()` of `next/navigation`).
 *
 * @example
 * ```ts
 * const router: RouterLike = useRouter();
 * ```
 */
export interface RouterLike {
  refresh(): void;
}

/**
 * Calls `router.refresh()` when an event names one of the page's tags (or after a gap): the server components render
 * again with fresh data, client state stays. Several events within the batch window refresh once. Pass the tags the
 * page was rendered with (the server can hand them to the page as a prop: the `cacheTags` of its queries). Returns
 * the registration; unregister it when the page leaves.
 *
 * @param realtime - The connection.
 * @param router - `useRouter()` of `next/navigation`.
 * @param tags - The page's cache tags (a list, or a function read at each event).
 *
 * @example
 * ```tsx
 * 'use client';
 * import { useRouter } from 'next/navigation';
 * import { refreshRouterOn } from '@exponentialcms/realtime/next';
 *
 * export function LiveRefresh({ tags }: { tags: string[] }) {
 *   const router = useRouter();
 *   useEffect(() => {
 *     const registration = refreshRouterOn(realtime, router, tags);
 *     return () => registration.unregister();
 *   }, [router, tags.join(' ')]);
 *   return null;
 * }
 * ```
 */
export function refreshRouterOn(realtime: Realtime, router: RouterLike, tags: readonly string[] | (() => readonly string[])): Registration {
  return realtime.register({ tags, invalidate: () => router.refresh() });
}

/**
 * Options of {@link bindRevalidateTag}.
 *
 * @example
 * ```ts
 * const options: RevalidateBindingOptions = { revalidateTag, prefix: 'site:' };
 * ```
 */
export interface RevalidateBindingOptions {
  /** `revalidateTag` of `next/cache`, or any function that drops a tag of your cache. */
  revalidateTag: (tag: string) => void | Promise<void>;
  /** The prefix your tags carry (`tagsOf(result, { prefix })` of `@exponentialcms/next`). */
  prefix?: string;
  /** More tags than this in one batch become `ez-all` (default 128). */
  max?: number;
  onError?: (error: unknown) => void;
}

/**
 * Drops the tags of every batch from the Next.js cache (`revalidateTag(prefix + tag)`), and `ez-all` after a gap or
 * a cache clear. Use it in a long-lived Node process next to the app (a custom server, a worker with a server's
 * client): serverless functions cannot hold a connection, and there the signed webhook route of
 * `@exponentialcms/next` (`createRevalidateHandler`) does the same job. Returns a function that stops it.
 *
 * @param realtime - The connection (on a server: `clientTransport(client)` with a key).
 * @param options - See {@link RevalidateBindingOptions}.
 *
 * @example
 * ```ts
 * import { revalidateTag } from 'next/cache';
 * import { bindRevalidateTag } from '@exponentialcms/realtime/next';
 *
 * bindRevalidateTag(realtime, { revalidateTag });
 * ```
 */
export function bindRevalidateTag(realtime: Realtime, options: RevalidateBindingOptions): () => void {
  const prefix = options.prefix ?? '';
  const max = Math.max(1, options.max ?? 128);
  return realtime.onInvalidate((batch: InvalidationBatch<RealtimeEvent>) => {
    const tags = batch.all || batch.tags.size > max ? ['ez-all'] : [...batch.tags];
    for (const tag of tags) {
      void Promise.resolve()
        .then(() => options.revalidateTag(prefix + tag))
        .catch((error: unknown) => options.onError?.(error));
    }
  });
}
