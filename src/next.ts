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
 * import { RouterLike } from '@exponentialcms/realtime/next';
 *
 * import { useRouter } from 'next/navigation';
 *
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
 * A cache-life profile of Next.js 16 (`'max'`, `'hours'`, or `{ expire: seconds }`).
 *
 * @example
 * ```ts
 * import { RevalidateProfile } from '@exponentialcms/realtime/next';
 *
 * const profile: RevalidateProfile = 'max';
 * ```
 */
export type RevalidateProfile = string | { expire?: number; revalidate?: number; stale?: number };

/**
 * `revalidateTag` of `next/cache`: one argument (Next.js 14 and 15) or two (Next.js 16: the tag and a profile).
 *
 * @example
 * ```ts
 * import { RevalidateTagLike } from '@exponentialcms/realtime/next';
 * import { revalidateTag } from 'next/cache';
 * const drop: RevalidateTagLike = revalidateTag;
 * ```
 */
export type RevalidateTagLike = ((tag: string) => unknown) | ((tag: string, profile: RevalidateProfile) => unknown);

/**
 * Options of {@link bindRevalidateTag}.
 *
 * @example
 * ```ts
 * import { revalidateTag } from 'next/cache';
 * import { RevalidateBindingOptions } from '@exponentialcms/realtime/next';
 *
 * const options: RevalidateBindingOptions = { revalidateTag, prefix: 'site:', profile: 'max' };
 * ```
 */
export interface RevalidateBindingOptions {
  /** `revalidateTag` of `next/cache`, or any function that drops a tag of your cache. */
  revalidateTag: RevalidateTagLike;
  /** The profile Next.js 16 asks for as the second argument (`'max'` there); left out: one argument. */
  profile?: RevalidateProfile;
  /** The prefix your tags carry (`tagsOf(result, { prefix })` of `@exponentialcms/next`). */
  prefix?: string;
  /** More tags than this in one batch become `ez-all` (default 128). */
  max?: number;
  onError?: (error: unknown) => void;
}

/**
 * Drops the tags of every batch from the Next.js cache (`revalidateTag(prefix + tag)`), and `ez-all` after a gap or
 * a cache clear. Next.js accepts `revalidateTag` only inside a request scope (a route handler, a server action);
 * called from a background listener it throws, which `onError` receives. So this binding suits a custom server that
 * runs the listener inside its own request handling, or a cache of your own. For a Next.js deployment the
 * recommended way is the signed webhook route of `@exponentialcms/next` (`createRevalidateHandler`): the kernel
 * calls it, inside a request, and retries until delivered. Pass `profile` on Next.js 16 (`'max'`). Returns a function
 * that stops it.
 *
 * @param realtime - The connection (on a server: `clientTransport(client)` with a key).
 * @param options - See {@link RevalidateBindingOptions}.
 *
 * @example
 * ```ts
 * import { revalidateTag } from 'next/cache';
 * import { bindRevalidateTag } from '@exponentialcms/realtime/next';
 *
 * bindRevalidateTag(realtime, { revalidateTag, profile: 'max' }); // Next.js 16; leave profile out on 14 and 15
 * ```
 */
export function bindRevalidateTag(realtime: Realtime, options: RevalidateBindingOptions): () => void {
  const prefix = options.prefix ?? '';
  const max = Math.max(1, options.max ?? 128);
  return realtime.onInvalidate((batch: InvalidationBatch<RealtimeEvent>) => {
    const tags = batch.all || batch.tags.size > max ? ['ez-all'] : [...batch.tags];
    for (const tag of tags) {
      void Promise.resolve()
        .then(() =>
          options.profile === undefined
            ? (options.revalidateTag as (tag: string) => unknown)(prefix + tag)
            : (options.revalidateTag as (tag: string, profile: RevalidateProfile) => unknown)(prefix + tag, options.profile),
        )
        .catch((error: unknown) => options.onError?.(error));
    }
  });
}
