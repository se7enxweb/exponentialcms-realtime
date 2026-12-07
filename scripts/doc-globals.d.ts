// Ambient names the documentation's code blocks may use without setting them up first (scripts/check-doc-blocks.mjs
// type-checks every block with this file). Each stands for something your own application or your framework has;
// the framework functions are declared with the shape this package needs of them, not with their full types.
import type { ClientResult, ExponentialClient } from '@exponentialcms/client';
import type { Realtime, RealtimeTransport, InvalidationRegistry, DevtoolsSink, TabCoordinator } from '@exponentialcms/realtime';
import type { EventRelay } from '@exponentialcms/realtime/server';
import type { TanStackQueryClientLike } from '@exponentialcms/realtime/tanstack';
import type { SWRCacheLike, SWRMutateLike } from '@exponentialcms/realtime/swr';
import type { RefreshNuxtDataLike, NuxtDataBinding } from '@exponentialcms/realtime/nuxt';
import type { InvalidateLike } from '@exponentialcms/realtime/sveltekit';
import type { RouterLike } from '@exponentialcms/realtime/next';
import type { App as VueApp } from 'vue';

declare global {
  /** A client of your site, as `createClient({ url })` makes it. */
  const client: ExponentialClient;
  /** The realtime connection of your app, as `createRealtime()` makes it. */
  const realtime: Realtime;
  /** A transport, as `sseTransport({ url })` makes it. */
  const transport: RealtimeTransport;
  /** An invalidation registry, as `createInvalidationRegistry()` makes it. */
  const registry: InvalidationRegistry;
  /** The answer of a query of your page. */
  const result: ClientResult<{ node: { name: string } }>;
  /** Fetches the query of `result` again. */
  function refetch(): Promise<void>;
  /** Shows a value on your page. */
  function render(data?: unknown): void;
  /** An element of your page that shows the connection's status. */
  const badge: HTMLElement;
  /** The page being shown, with the cache tags it was rendered with. */
  const page: { cacheTags: readonly string[] };
  /** Reloads what your page shows. */
  function reload(): void;
  /** Shows a short notice (a React state setter, for example). */
  function setNotice(text: string): void;
  /** Whether the page is a preview of a draft. */
  const preview: boolean;
  /** The root of your React app (`createRoot(element)`) and its top component. */
  const root: { render(node: unknown): void };
  function App(): null;
  /** A tab coordinator, as `createTabCoordinator()` makes it. */
  const coordinator: TabCoordinator;
  /** The relay of your back end, as `createEventRelay()` makes it. */
  const relay: EventRelay;
  /** The Nuxt binding, as `bindNuxtData()` makes it. */
  const nuxtData: NuxtDataBinding;
  /** A signed-in user's session of `@exponentialcms/auth`. */
  const auth: { accessToken(): Promise<string> };
  /** Shows a banner that live updates are off. */
  function showOfflineBanner(): void;
  /** A signed-in user's OAuth session of your application (`@exponentialcms/auth`). */
  const session: { accessToken: string };
  /** The access token of the signed-in user, refreshed when needed (`@exponentialcms/auth`). */
  function accessToken(): Promise<string>;
  /** Whether a request carries a session of your application. */
  function hasSession(request: Request): boolean;
  /** An AbortSignal of your code. */
  const signal: AbortSignal;
  /** Queries of your app (strings, or documents from `gql`). */
  const ArticleQuery: string;
  const NewsQuery: string;
  /** The store of `@exponentialcms/devtools`. */
  const devtools: { store: DevtoolsSink };
  /** The Vue app (`createApp(App)`). */
  const app: VueApp;
  /** `@exponentialcms/vue`: a query whose `cacheTags` and `refresh()` the composables use. */
  function useExponentialQuery(query: string, variables: Record<string, unknown>): { cacheTags: readonly string[] | undefined; refresh(): Promise<void> };
  /** `@exponentialcms/react`: a query hook. */
  function useQuery<T = { node: { name: string } }>(query: string, variables: Record<string, unknown>): { data: T | undefined; result: ClientResult<T> | undefined; refetch(): Promise<void> };
  /** TanStack Query's QueryClient and its `useQuery`. */
  const queryClient: TanStackQueryClientLike;
  function useTanStackQuery(options: { queryKey: unknown[]; queryFn: () => Promise<unknown> }): unknown;
  /** SWR: `useSWRConfig()` and `useSWR()`. */
  function useSWRConfig(): { cache: SWRCacheLike; mutate: SWRMutateLike };
  function useSWR(key: string, fetcher: () => Promise<unknown>): unknown;
  /** React's `useEffect`. */
  function useEffect(effect: () => (() => void) | undefined, deps?: unknown[]): void;
  /** Next.js `useRouter()` of next/navigation, and the tags the server rendered the page with. */
  const router: RouterLike;
  const pageTags: readonly string[];
  /** Nuxt: `defineNuxtPlugin`, `refreshNuxtData`, `useAsyncData`, `useNuxtApp`. */
  function defineNuxtPlugin(setup: (nuxtApp: { runWithContext<T>(fn: () => T): T }) => unknown): unknown;
  const refreshNuxtData: RefreshNuxtDataLike;
  function useAsyncData<T>(key: string, handler: () => Promise<T>): Promise<{ data: { value: T | undefined } }>;
  function useNuxtApp(): { $nuxtData: NuxtDataBinding };
  /** SvelteKit: `invalidate` of $app/navigation and Svelte's `onMount`. */
  const invalidate: InvalidateLike;
  function onMount(fn: () => (() => void) | undefined): void;
}

export {};
