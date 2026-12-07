// Ambient modules for the documentation's code blocks (scripts/check-doc-blocks.mjs type-checks every block with
// this file): the frameworks and sibling packages the examples import but this package does not install. Each is
// declared with the part of its API the examples use, not with its full types.
declare module '@exponentialcms/react' {
  import type { ClientResult } from '@exponentialcms/client';
  export function useQuery<T = unknown>(query: string, variables?: Record<string, unknown>): { data: T | undefined; result: ClientResult<T> | undefined; refetch(): Promise<void> };
}
declare module '@exponentialcms/vue' {
  import type { Ref } from 'vue';
  export function useExponentialQuery<T = unknown>(query: string, variables?: Record<string, unknown>): { data: Ref<T | undefined>; cacheTags: Ref<readonly string[] | undefined>; refresh(): Promise<void> };
}
declare module '@tanstack/react-query' {
  export class QueryClient {
    invalidateQueries(filters: { predicate(query: { queryKey: readonly unknown[]; meta?: Record<string, unknown>; state: { data: unknown } }): boolean }): Promise<void>;
  }
  export function useQuery(options: { queryKey: readonly unknown[]; queryFn: () => Promise<unknown>; meta?: Record<string, unknown> }): { data: unknown };
}
declare module 'swr' {
  export interface Cache {
    keys(): IterableIterator<string>;
    get(key: string): { data?: unknown } | undefined;
  }
  export function useSWRConfig(): { cache: Cache; mutate(matcher: (key: unknown) => boolean): Promise<unknown> };
  export default function useSWR(key: string, fetcher: () => Promise<unknown>): { data: unknown };
}
declare module 'next/navigation' {
  export function useRouter(): { refresh(): void };
}
declare module 'next/cache' {
  export function revalidateTag(tag: string, profile?: string | { expire?: number; revalidate?: number; stale?: number }): void;
}
declare module 'svelte' {
  export function onMount(fn: () => (() => void) | undefined): void;
}
declare module '$app/navigation' {
  export function invalidate(resource: string | URL | ((url: URL) => boolean)): Promise<void>;
}
