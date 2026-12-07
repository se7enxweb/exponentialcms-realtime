/**
 * React: a provider for the app's realtime connection, and hooks that refetch a query when an event names one of
 * its cache tags (`useQuery` of `@exponentialcms/react`, or any fetch of yours that knows its tags).
 *
 *   <RealtimeProvider realtime={realtime}><App /></RealtimeProvider>
 *   const { data, result, refetch } = useQuery(Article, { alias });
 *   useInvalidate(result?.cacheTags, refetch);
 */
import { createContext, createElement, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { Realtime, RealtimeStatus } from './realtime.js';
import type { InvalidationBatch } from './registry.js';
import type { RealtimeEvent } from './subscription.js';

const RealtimeContext = createContext<Realtime | undefined>(undefined);

/**
 * Gives the components below the app's realtime connection.
 *
 * @example
 * ```tsx
 * import { createRealtime, sseTransport } from '@exponentialcms/realtime';
 * import { RealtimeProvider } from '@exponentialcms/realtime/react';
 *
 * const realtime = createRealtime({ transport: sseTransport({ url: '/api/realtime' }) });
 * root.render(<RealtimeProvider realtime={realtime}><App /></RealtimeProvider>);
 * ```
 */
export function RealtimeProvider(props: { realtime: Realtime; children?: ReactNode }): ReactNode {
  return createElement(RealtimeContext.Provider, { value: props.realtime }, props.children);
}

/**
 * The realtime connection of the nearest {@link RealtimeProvider}; throws without one.
 *
 * @example
 * ```tsx
 * import { useRealtime } from '@exponentialcms/realtime/react';
 *
 * function LiveBadge() {
 *   const realtime = useRealtime();
 *   return <span>{realtime.transportName}</span>;
 * }
 * ```
 */
export function useRealtime(): Realtime {
  const realtime = useContext(RealtimeContext);
  if (!realtime) {
    throw new Error('useRealtime() needs a <RealtimeProvider realtime={...}> above it');
  }
  return realtime;
}

/**
 * Options of {@link useInvalidate}.
 *
 * @example
 * ```tsx
 * import { useInvalidate } from '@exponentialcms/realtime/react';
 *
 * useInvalidate(result?.cacheTags, refetch, { enabled: !preview });
 * ```
 */
export interface UseInvalidateOptions {
  /** The connection (default: the provider's). */
  realtime?: Realtime;
  /** false: no registration (a preview, a draft). Default true. */
  enabled?: boolean;
}

/**
 * Refetches when an event names one of these cache tags (or after a gap). Register the tags of the last answer;
 * while they are undefined (the first load) nothing is registered. The latest `refetch` is called, so an inline
 * function is fine.
 *
 * @param tags - The answer's `cacheTags` (`result?.cacheTags` of `useQuery`).
 * @param refetch - What to do when they are stale.
 * @param options - See {@link UseInvalidateOptions}.
 *
 * @example
 * ```tsx
 * import { useQuery } from '@exponentialcms/react';
 * import { useInvalidate } from '@exponentialcms/realtime/react';
 *
 * function Article({ alias }: { alias: string }) {
 *   const { data, result, refetch } = useQuery<{ node: { name: string } }>('query($a: String!) { node(urlAlias: $a) { name } }', { a: alias });
 *   useInvalidate(result?.cacheTags, refetch);
 *   return <h1>{data?.node.name}</h1>;
 * }
 * ```
 */
export function useInvalidate(tags: readonly string[] | null | undefined, refetch: () => unknown, options: UseInvalidateOptions = {}): void {
  const fromContext = useContext(RealtimeContext);
  const realtime = options.realtime ?? fromContext;
  if (!realtime) {
    throw new Error('useInvalidate() needs a <RealtimeProvider realtime={...}> above it, or options.realtime');
  }
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;
  const key = tags ? [...tags].sort().join(' ') : undefined;
  const enabled = options.enabled !== false && key !== undefined;
  useEffect(() => {
    if (!enabled || key === undefined) {
      return undefined;
    }
    const registration = realtime.register({
      tags: key === '' ? [] : key.split(' '),
      invalidate: () => {
        void refetchRef.current();
      },
    });
    return () => registration.unregister();
  }, [realtime, key, enabled]);
}

/**
 * The status of the connection, kept up to date (`open`, `reconnecting`, `failed` ...).
 *
 * @example
 * ```tsx
 * import { useRealtimeStatus } from '@exponentialcms/realtime/react';
 *
 * function LiveDot() {
 *   const status = useRealtimeStatus();
 *   return <span title={status} className={status === 'open' ? 'live' : 'offline'} />;
 * }
 * ```
 */
export function useRealtimeStatus(realtime?: Realtime): RealtimeStatus {
  const fromContext = useContext(RealtimeContext);
  const target = realtime ?? fromContext;
  if (!target) {
    throw new Error('useRealtimeStatus() needs a <RealtimeProvider realtime={...}> above it');
  }
  return useSyncExternalStore(
    (notify) => target.onStatus(notify),
    () => target.status,
    () => target.status,
  );
}

/**
 * Calls a listener for every event while the component is mounted (a toast "the page was updated", a log).
 *
 * @example
 * ```tsx
 * import { useRealtimeEvents } from '@exponentialcms/realtime/react';
 *
 * useRealtimeEvents((event) => {
 *   if (event.kind === 'publish') setNotice(`${event.event.objectId} was published`);
 * });
 * ```
 */
export function useRealtimeEvents(listener: (event: RealtimeEvent) => void, realtime?: Realtime): void {
  const fromContext = useContext(RealtimeContext);
  const target = realtime ?? fromContext;
  if (!target) {
    throw new Error('useRealtimeEvents() needs a <RealtimeProvider realtime={...}> above it');
  }
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => target.onEvent((event) => ref.current(event)), [target]);
}

/**
 * Calls a listener for every batch of invalidation while the component is mounted (a page that refreshes itself
 * when its own tags are named: `batch.matches(pageTags)`).
 *
 * @example
 * ```tsx
 * import { useRealtimeInvalidations } from '@exponentialcms/realtime/react';
 *
 * useRealtimeInvalidations((batch) => {
 *   if (batch.matches(pageTags)) router.refresh();
 * });
 * ```
 */
export function useRealtimeInvalidations(listener: (batch: InvalidationBatch<RealtimeEvent>) => void, realtime?: Realtime): void {
  const fromContext = useContext(RealtimeContext);
  const target = realtime ?? fromContext;
  if (!target) {
    throw new Error('useRealtimeInvalidations() needs a <RealtimeProvider realtime={...}> above it');
  }
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => target.onInvalidate((batch) => ref.current(batch)), [target]);
}
