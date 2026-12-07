/**
 * SvelteKit: a load says which cache tags its data has (`depends(...dependencyKeys(tags))`), and the binding calls
 * `invalidate()` for the loads whose tags an event names, once per batch. No import of `@sveltejs/kit`: pass
 * `invalidate` (and `invalidateAll`) of `$app/navigation` in.
 */
import type { Realtime } from './realtime.js';
import type { InvalidationBatch } from './registry.js';
import type { RealtimeEvent } from './subscription.js';

/**
 * The scheme of the dependency keys: `exponential:c312`. A load function that `depends()` on the key of a tag is
 * invalidated when an event names that tag.
 *
 * @example
 * ```ts
 * import { DEPENDENCY_SCHEME } from '@exponentialcms/realtime/sveltekit';
 *
 * const key = `${DEPENDENCY_SCHEME}c312`; // 'exponential:c312'
 * ```
 */
export const DEPENDENCY_SCHEME = 'exponential:';

/**
 * The dependency keys of cache tags, for `depends()` in a load: `exponential:<tag>`.
 *
 * @param tags - The answer's `cacheTags`.
 *
 * @example
 * ```ts
 * // +page.ts
 * import { dependencyKeys } from '@exponentialcms/realtime/sveltekit';
 *
 * export const load = async ({ depends }: { depends: (...keys: `${string}:${string}`[]) => void }) => {
 *   const result = await client.execute('{ node(urlAlias: "news") { name } }');
 *   depends(...dependencyKeys(result.cacheTags)); // exponential:ez-all, exponential:c58 ...
 *   return { node: (result.data as { node: unknown }).node };
 * };
 * ```
 */
export function dependencyKeys(tags: readonly string[] | null | undefined): `exponential:${string}`[] {
  return (tags ?? []).filter((tag) => /^[a-z-]+\d*$/.test(tag)).map((tag) => `exponential:${tag}` as const);
}

/**
 * `invalidate` of `$app/navigation` (the function form).
 *
 * @example
 * ```ts
 * import { InvalidateLike } from '@exponentialcms/realtime/sveltekit';
 *
 * const run: InvalidateLike = invalidate;
 * ```
 */
export type InvalidateLike = (resource: (url: URL) => boolean) => Promise<void>;

/**
 * Calls `invalidate(url => ...)` once per batch, for the dependency keys of the batch's tags (every
 * `exponential:` key after a gap or a cache clear). Loads that called `depends(...dependencyKeys(tags))` run again.
 * Returns a function that stops it.
 *
 * @param realtime - The connection (in the browser: a `+layout.svelte` or `hooks.client.ts`).
 * @param invalidate - `invalidate` of `$app/navigation`.
 *
 * @example
 * ```ts
 * // +layout.svelte (script)
 * import { onMount } from 'svelte';
 * import { invalidate } from '$app/navigation';
 * import { bindSvelteKit } from '@exponentialcms/realtime/sveltekit';
 *
 * onMount(() => bindSvelteKit(realtime, invalidate));
 * ```
 */
export function bindSvelteKit(realtime: Realtime, invalidate: InvalidateLike, options: { onError?: (error: unknown) => void } = {}): () => void {
  return realtime.onInvalidate((batch: InvalidationBatch<RealtimeEvent>) => {
    void invalidate((url) => {
      if (url.protocol !== DEPENDENCY_SCHEME) {
        return false;
      }
      return batch.all || batch.tags.has(url.pathname);
    }).catch((error: unknown) => options.onError?.(error));
  });
}
