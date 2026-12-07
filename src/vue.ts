/**
 * Vue: provide the app's realtime connection, and composables that refresh a query when an event names one of its
 * cache tags (`useExponentialQuery` of `@exponentialcms/vue`, or any data of yours that knows its tags).
 *
 *   app.use(createRealtimePlugin(realtime));
 *   const query = useExponentialQuery(Article, { alias });
 *   useInvalidate(query.cacheTags, () => query.refresh());
 */
import { getCurrentInstance, getCurrentScope, inject, onMounted, onScopeDispose, provide, shallowRef, toValue, watch, type App, type InjectionKey, type MaybeRefOrGetter, type Ref } from 'vue';
import type { Realtime, RealtimeStatus } from './realtime.js';
import type { InvalidationBatch, Registration } from './registry.js';
import type { RealtimeEvent } from './subscription.js';

/**
 * The injection key of the realtime connection.
 *
 * @example
 * ```ts
 * import { inject } from 'vue';
 * import { REALTIME_KEY } from '@exponentialcms/realtime/vue';
 *
 * const realtime = inject(REALTIME_KEY);
 * ```
 */
export const REALTIME_KEY: InjectionKey<Realtime> = Symbol('exponential-realtime');

/**
 * A plugin that provides the connection to the whole app.
 *
 * @example
 * ```ts
 * import { createApp } from 'vue';
 * import { createRealtime, sseTransport } from '@exponentialcms/realtime';
 * import { createRealtimePlugin } from '@exponentialcms/realtime/vue';
 *
 * createApp(App).use(createRealtimePlugin(createRealtime({ transport: sseTransport({ url: '/api/realtime' }) }))).mount('#app');
 * ```
 */
export function createRealtimePlugin(realtime: Realtime): { install(app: App): void } {
  return {
    install(app) {
      app.provide(REALTIME_KEY, realtime);
    },
  };
}

/**
 * Provides the connection to the components below the current one (inside `setup()`).
 *
 * @example
 * ```ts
 * import { provideRealtime } from '@exponentialcms/realtime/vue';
 *
 * import { defineComponent } from 'vue';
 *
 * export default defineComponent({
 *   setup() {
 *     provideRealtime(realtime);
 *   },
 * });
 * ```
 */
export function provideRealtime(realtime: Realtime): void {
  provide(REALTIME_KEY, realtime);
}

/**
 * The provided connection (inside `setup()`); throws when none was provided.
 *
 * @example
 * ```ts
 * import { useRealtime } from '@exponentialcms/realtime/vue';
 *
 * const realtime = useRealtime();
 * ```
 */
export function useRealtime(): Realtime {
  const realtime = inject(REALTIME_KEY, undefined);
  if (!realtime) {
    throw new Error('useRealtime() needs provideRealtime() or createRealtimePlugin() first');
  }
  return realtime;
}

function resolve(realtime: Realtime | undefined): Realtime {
  return realtime ?? useRealtime();
}

function dispose(stop: () => void): void {
  if (getCurrentScope()) {
    onScopeDispose(stop);
  }
}

/**
 * Starts something in the browser only: in a component after it is mounted (never during server rendering, where
 * onMounted does not run, so nothing registers, connects or leaks), outside a component (an effect scope of yours)
 * at once. Stops with the scope.
 */
function inClient(start: () => () => void): () => void {
  let stop: (() => void) | undefined;
  let stopped = false;
  const end = (): void => {
    stopped = true;
    stop?.();
    stop = undefined;
  };
  if (getCurrentInstance()) {
    onMounted(() => {
      if (!stopped) {
        stop = start();
      }
    });
  } else {
    stop = start();
  }
  dispose(end);
  return end;
}

/**
 * Refreshes when an event names one of these cache tags (or after a gap). The tags may be a ref or a getter; while
 * they are undefined nothing is registered. In a component it starts when mounted (so server rendering opens no
 * connection), and stops with the component (the current effect scope).
 *
 * @param tags - The answer's `cacheTags`, as a ref or getter.
 * @param refresh - What to do when they are stale.
 * @param options - `realtime` (default: the provided one).
 *
 * @example
 * ```ts
 * import { useExponentialQuery } from '@exponentialcms/vue';
 * import { useInvalidate } from '@exponentialcms/realtime/vue';
 *
 * const query = useExponentialQuery<{ node: { name: string } }>('query($a: String!) { node(urlAlias: $a) { name } }', { a: 'news' });
 * useInvalidate(query.cacheTags, () => query.refresh());
 * ```
 */
export function useInvalidate(tags: MaybeRefOrGetter<readonly string[] | null | undefined>, refresh: () => unknown, options: { realtime?: Realtime } = {}): void {
  const realtime = resolve(options.realtime);
  inClient(() => {
    let registration: Registration | undefined;
    const stopWatch = watch(
      () => {
        const value = toValue(tags);
        return value ? [...value].sort().join(' ') : undefined;
      },
      (key) => {
        if (key === undefined) {
          registration?.unregister();
          registration = undefined;
          return;
        }
        const list = key === '' ? [] : key.split(' ');
        if (registration) {
          registration.update(list);
        } else {
          registration = realtime.register({ tags: list, invalidate: () => void refresh() });
        }
      },
      { immediate: true },
    );
    return () => {
      stopWatch();
      registration?.unregister();
      registration = undefined;
    };
  });
}

/**
 * The status of the connection as a read-only ref.
 *
 * @example
 * ```ts
 * import { computed } from 'vue';
 * import { useRealtimeStatus } from '@exponentialcms/realtime/vue';
 *
 * const status = useRealtimeStatus();
 * const live = computed(() => status.value === 'open');
 * ```
 */
export function useRealtimeStatus(realtime?: Realtime): Readonly<Ref<RealtimeStatus>> {
  const target = resolve(realtime);
  const status = shallowRef<RealtimeStatus>(target.status);
  inClient(() => {
    status.value = target.status;
    return target.onStatus((next) => (status.value = next));
  });
  return status;
}

/**
 * Calls a listener for every event while the component lives.
 *
 * @example
 * ```ts
 * import { useRealtimeEvents } from '@exponentialcms/realtime/vue';
 *
 * useRealtimeEvents((event) => console.log(event.kind, event.tags));
 * ```
 */
export function useRealtimeEvents(listener: (event: RealtimeEvent) => void, realtime?: Realtime): () => void {
  const target = resolve(realtime);
  return inClient(() => target.onEvent(listener));
}

/**
 * Calls a listener for every batch of invalidation while the component lives.
 *
 * @example
 * ```ts
 * import { useRealtimeInvalidations } from '@exponentialcms/realtime/vue';
 *
 * useRealtimeInvalidations((batch) => { if (batch.matches(pageTags)) reload(); });
 * ```
 */
export function useRealtimeInvalidations(listener: (batch: InvalidationBatch<RealtimeEvent>) => void, realtime?: Realtime): () => void {
  const target = resolve(realtime);
  return inClient(() => target.onInvalidate(listener));
}
