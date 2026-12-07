/**
 * The realtime connection: one per app (per tab, or per browser with a coordinator), opened while something listens,
 * resumed with Last-Event-ID after every drop, and the invalidation of registered queries by the tags of events.
 */
import { backoffDelay } from '@exponentialcms/client';
import type { TabCoordinator, CoordinatorMessage } from './coordinator.js';
import { RealtimeError } from './errors.js';
import { createBatch, createInvalidationRegistry, type InvalidationBatch, type InvalidationEntry, type InvalidationReason, type Registration } from './registry.js';
import { buildSubscription, type RealtimeEvent, type RealtimeTransport, type SubscriptionOptions } from './subscription.js';

/**
 * Where the connection is: `idle` (nothing listens), `connecting`, `open`, `reconnecting` (waiting to try again),
 * `paused` (a hidden tab), `follower` (another tab holds the connection), `failed` (a refusal; see `error`),
 * `closed`.
 *
 * @example
 * ```ts
 * import { RealtimeStatus } from '@exponentialcms/realtime';
 *
 * realtime.onStatus((status: RealtimeStatus) => badge.textContent = status === 'open' ? 'live' : '');
 * ```
 */
export type RealtimeStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'paused' | 'follower' | 'failed' | 'closed';

/**
 * The part of `document` the connection uses to pause in hidden tabs.
 *
 * @example
 * ```ts
 * import { VisibilityLike } from '@exponentialcms/realtime';
 *
 * const visibility: VisibilityLike = document;
 * ```
 */
export interface VisibilityLike {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/**
 * Where the connection reports what it does (the store of `@exponentialcms/devtools` fits).
 *
 * @example
 * ```ts
 * import { DevtoolsSink } from '@exponentialcms/realtime';
 *
 * const devtools: DevtoolsSink = { addEvent: (event) => console.debug(event.type, event.message) };
 * ```
 */
export interface DevtoolsSink {
  addEvent(event: { level: 'info' | 'warning'; type: string; message: string }): void;
}

/**
 * Options of {@link createRealtime}.
 *
 * @example
 * ```ts
 * import { RealtimeOptions, sseTransport } from '@exponentialcms/realtime';
 *
 * const options: RealtimeOptions = {
 *   transport: sseTransport({ url: '/api/realtime' }),
 *   subscription: { extraKinds: ['layout.publish'] },
 *   hiddenDisconnectMs: 60_000,
 * };
 * ```
 */
export interface RealtimeOptions {
  transport: RealtimeTransport;
  /** What to subscribe to (default: every core kind and clear, with purgeTags). */
  subscription?: SubscriptionOptions;
  /** Start after this position (one kept from an earlier page). */
  lastEventId?: string | undefined;
  /** Backoff between tries: full jitter up to `min(maxDelayMs, baseDelayMs * 2^(n-1))` (500 ms, 30 s). */
  backoff?: { baseDelayMs?: number; maxDelayMs?: number };
  /** A connection open this long resets the backoff and reconnects at once when it ends (default 10 000 ms). */
  stableAfterMs?: number;
  /** The least wait before opening again a connection that lasted less than stableAfterMs (default 1000 ms). */
  minReconnectDelayMs?: number;
  /** What a reconnect that cannot resume does: invalidate every query (default) or nothing. */
  onGap?: 'invalidate-all' | 'ignore';
  /** Treat the first connection as a gap too (for pages rendered long before they connect). Default false. */
  invalidateOnFirstConnect?: boolean;
  /** Events within this many milliseconds invalidate each query once (default 16; 0: at the next microtask). */
  batchMs?: number;
  /** Milliseconds the connection stays after the last listener left (default 5000). */
  lingerMs?: number;
  /**
   * Connect when the first query registers or a listener is added. Default: true where a `document` exists (a
   * browser), false elsewhere (server rendering never opens a stream by accident); pass true on a server that should.
   */
  autoConnect?: boolean;
  /** Close the connection of a tab hidden this long (default 60 000; false: never); it resumes when shown. */
  hiddenDisconnectMs?: number | false;
  /** The document to watch for hidden tabs (default: the global document, if any; null: none). */
  visibility?: VisibilityLike | null;
  /** One connection per browser: the leader tab connects, the others follow (see createTabCoordinator). */
  coordinator?: TabCoordinator;
  devtools?: DevtoolsSink;
  /** Errors that do not stop the connection (a listener that threw, a dropped stream before a retry). */
  onError?: (error: unknown) => void;
  /** A random source for the backoff (tests). */
  random?: () => number;
}

/**
 * The realtime connection (see {@link createRealtime}).
 *
 * @example
 * ```ts
 * const stop = realtime.onEvent((event) => console.log(event.kind, event.tags));
 * ```
 */
export interface Realtime {
  readonly status: RealtimeStatus;
  /** The error that made the status `failed`. */
  readonly error: RealtimeError | undefined;
  /** The position to resume from (keep it in sessionStorage to resume on the next page). */
  readonly lastEventId: string | undefined;
  /** The transport's name (`sse`, `ws`, `client`; the auto transport says which it uses). */
  readonly transportName: string;
  /** Registers a query: its cache tags and what to do when they are stale. */
  register(entry: InvalidationEntry): Registration;
  /** Every event, as it arrives. */
  onEvent(listener: (event: RealtimeEvent) => void): () => void;
  /** Every batch of invalidation (events by tags, or everything after a gap). */
  onInvalidate(listener: (batch: InvalidationBatch<RealtimeEvent>) => void): () => void;
  onStatus(listener: (status: RealtimeStatus) => void): () => void;
  /** Invalidates the queries with these tags now. */
  invalidate(tags: Iterable<string>): void;
  /** Invalidates every query now. */
  invalidateAll(): void;
  /** Connects now, also with nothing listening, and after `failed`. */
  connect(): void;
  /** Closes the connection; the position stays, the next connect() resumes. */
  disconnect(): void;
  /** Closes for good. */
  close(): void;
}

interface Pending {
  tags: Set<string>;
  events: RealtimeEvent[];
  reason: InvalidationReason;
}

function toRealtimeError(error: unknown): RealtimeError {
  return error instanceof RealtimeError ? error : new RealtimeError('NETWORK', error instanceof Error ? error.message : String(error), { retryable: true, cause: error });
}

/** A short, stable hash of a text (FNV-1a, 32 bits, hex). */
function scopeHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      signal.removeEventListener('abort', done);
      clearTimeout(timer);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Makes the realtime connection of an app. Make one per app and share it (the framework adapters take it from a
 * provider). It connects when the first query registers, keeps one connection however many components listen,
 * reconnects with backoff and resumes with Last-Event-ID, pauses in a hidden tab, and invalidates exactly the
 * registered queries whose cache tags an event names (all of them after a gap it could not resume over).
 *
 * @param options - See {@link RealtimeOptions}.
 *
 * @example
 * ```ts
 * import { createClient } from '@exponentialcms/client';
 * import { createRealtime, sseTransport } from '@exponentialcms/realtime';
 *
 * const client = createClient({ url: 'https://www.example.com' });
 * const realtime = createRealtime({ transport: sseTransport({ url: 'https://www.example.com/api/graphql/subscribe' }) });
 *
 * const result = await client.execute('{ node(urlAlias: "news") { name } }');
 * const registration = realtime.register({ tags: result.cacheTags, invalidate: () => void render() });
 * ```
 */
export function createRealtime(options: RealtimeOptions): Realtime {
  const transport = options.transport;
  const request = buildSubscription(options.subscription);
  const backoff = { attempts: Number.MAX_SAFE_INTEGER, baseDelayMs: options.backoff?.baseDelayMs ?? 500, maxDelayMs: options.backoff?.maxDelayMs ?? 30_000, retryMutations: false };
  const stableAfterMs = options.stableAfterMs ?? 10_000;
  const batchMs = Math.max(0, options.batchMs ?? 16);
  const lingerMs = Math.max(0, options.lingerMs ?? 5000);
  const autoConnect = options.autoConnect ?? typeof (globalThis as { document?: unknown }).document !== 'undefined';
  const minReconnectDelayMs = Math.max(0, options.minReconnectDelayMs ?? 1000);
  const hiddenDisconnectMs = options.hiddenDisconnectMs ?? 60_000;
  const coordinator = options.coordinator;
  const visibility =
    options.visibility === null ? undefined : (options.visibility ?? ((globalThis as { document?: VisibilityLike }).document as VisibilityLike | undefined));
  const report = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      // the handler of errors failed: nothing more to do
    }
  };
  const registry = createInvalidationRegistry(report);
  // tabs share a connection only for the same end point and the same subscription
  const coordinatorScope = scopeHash(`${transport.scope ?? transport.name}\n${request.document}\n${JSON.stringify(request.variables)}`);
  const eventListeners = new Set<(event: RealtimeEvent) => void>();
  const invalidateListeners = new Set<(batch: InvalidationBatch<RealtimeEvent>) => void>();
  const statusListeners = new Set<(status: RealtimeStatus) => void>();

  let status: RealtimeStatus = 'idle';
  let error: RealtimeError | undefined;
  let lastEventId = options.lastEventId;
  let everOpened = false;
  let manual = false;
  let closed = false;
  let active = false;
  let paused = false;
  let following = false;
  let run: AbortController | undefined;
  let lingerTimer: ReturnType<typeof setTimeout> | undefined;
  let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
  let pending: Pending | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  const devtools = (level: 'info' | 'warning', type: string, message: string): void => {
    try {
      options.devtools?.addEvent({ level, type, message });
    } catch {
      // devtools are optional
    }
  };

  const setStatus = (next: RealtimeStatus): void => {
    if (status === next) {
      return;
    }
    status = next;
    devtools(next === 'failed' ? 'warning' : 'info', 'realtime.status', `${transport.name}: ${next}${next === 'failed' && error ? ` (${error.code})` : ''}`);
    for (const listener of [...statusListeners]) {
      try {
        listener(next);
      } catch (e) {
        report(e);
      }
    }
  };

  const flush = (): void => {
    flushTimer = undefined;
    const current = pending;
    pending = undefined;
    if (!current) {
      return;
    }
    const batch = createBatch(current.tags, current.reason, current.events);
    const count = registry.invalidate(batch);
    devtools('info', 'realtime.invalidate', `${batch.reason}: ${count} ${count === 1 ? 'query' : 'queries'}${batch.all ? ' (all)' : ` for ${[...batch.tags].join(' ')}`}`);
    for (const listener of [...invalidateListeners]) {
      try {
        listener(batch);
      } catch (e) {
        report(e);
      }
    }
  };
  const schedule = (tags: Iterable<string>, reason: InvalidationReason, event?: RealtimeEvent): void => {
    if (!pending) {
      pending = { tags: new Set(), events: [], reason };
    }
    for (const tag of tags) {
      pending.tags.add(tag);
    }
    if (event) {
      pending.events.push(event);
    }
    if (reason !== 'event' && pending.reason !== 'gap' && pending.reason !== 'reset') {
      pending.reason = reason;
    }
    if (flushTimer === undefined) {
      flushTimer = setTimeout(flush, batchMs);
    }
  };

  const setPosition = (id: string | undefined, share: boolean): void => {
    if (id === undefined || id === lastEventId) {
      return;
    }
    lastEventId = id;
    if (share && coordinator?.leading) {
      coordinator.publish({ type: 'position', id });
    }
  };
  const dispatch = (event: RealtimeEvent, share: boolean): void => {
    if (event.id === undefined) {
      // the position after this event is unknown: resuming from the old one would replay, or skip, events
      lastEventId = undefined;
    } else {
      setPosition(event.id, false);
    }
    if (share && coordinator?.leading) {
      coordinator.publish({ type: 'event', event });
    }
    for (const listener of [...eventListeners]) {
      try {
        listener(event);
      } catch (e) {
        report(e);
      }
    }
    if (event.tags.length > 0) {
      schedule(event.tags, 'event', event);
    }
  };
  const gap = (reason: 'gap' | 'reset', share: boolean): void => {
    if (share && coordinator?.leading) {
      coordinator.publish({ type: 'gap', reason });
    }
    if (reason === 'reset' || options.onGap !== 'ignore') {
      schedule([], reason);
    }
  };

  async function loop(signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      const resumeFrom = lastEventId;
      setStatus(everOpened || attempt > 0 ? 'reconnecting' : 'connecting');
      let openedAt: number | undefined;
      let delivered = false;
      let failure: RealtimeError | undefined;
      try {
        for await (const message of transport.connect({ ...request, lastEventId: resumeFrom, signal, onPosition: (id) => { if (!signal.aborted) setPosition(id, true); } })) {
          if (signal.aborted) {
            break;
          }
          if (message.type === 'open') {
            openedAt = Date.now();
            error = undefined;
            const isGap = resumeFrom === undefined && (everOpened || options.invalidateOnFirstConnect === true);
            everOpened = true;
            setStatus('open');
            if (isGap) {
              gap('gap', true);
            }
          } else if (message.type === 'event') {
            delivered = true;
            attempt = 0;
            dispatch(message.event, true);
          } else {
            gap('reset', true);
          }
        }
      } catch (e) {
        failure = toRealtimeError(e);
      }
      if (signal.aborted) {
        return;
      }
      if (failure && !failure.retryable) {
        run = undefined;
        if (coordinator?.leading) {
          coordinator.publish({ type: 'failed', code: failure.code, message: failure.message, status: failure.status ?? null });
        }
        fail(failure);
        return;
      }
      if (failure) {
        report(failure);
      }
      const stable = openedAt !== undefined && Date.now() - openedAt >= stableAfterMs;
      if (stable || delivered) {
        attempt = 0;
      }
      if (stable && !failure) {
        continue;
      }
      attempt++;
      const wait = Math.max(failure?.retryAfterMs ?? 0, minReconnectDelayMs, backoffDelay(attempt, backoff, options.random));
      setStatus('reconnecting');
      await sleep(wait, signal);
    }
  }

  /** A refusal: stop here and, with a coordinator, leave the lead so no other tab tries the same in a loop. */
  function fail(failure: RealtimeError): void {
    error = failure;
    devtools('warning', 'realtime.error', `${failure.code}: ${failure.message}`);
    if (coordinator) {
      active = false;
      following = false;
      coordinator.stop();
    }
    setStatus('failed');
  }

  const startLoop = (): void => {
    if (run || closed) {
      return;
    }
    const controller = new AbortController();
    run = controller;
    void loop(controller.signal).catch(report);
  };
  const stopLoop = (): void => {
    run?.abort();
    run = undefined;
  };

  const consumers = (): number => registry.size + eventListeners.size + invalidateListeners.size;
  const wanted = (): boolean => !closed && (manual || (autoConnect && consumers() > 0));

  const handlers = {
    lead(): void {
      following = false;
      if (!paused) {
        startLoop();
      }
    },
    follow(): void {
      following = true;
      stopLoop();
      setStatus('follower');
    },
    message(message: CoordinatorMessage): void {
      if (message.type === 'event') {
        dispatch(message.event, false);
      } else if (message.type === 'position') {
        setPosition(message.id, false);
      } else if (message.type === 'failed') {
        stopLoop();
        fail(new RealtimeError(message.code, message.message, { status: message.status ?? undefined }));
      } else {
        gap(message.reason, false);
      }
    },
  };

  const activate = (): void => {
    if (lingerTimer !== undefined) {
      clearTimeout(lingerTimer);
      lingerTimer = undefined;
    }
    if (active) {
      return;
    }
    active = true;
    if (coordinator) {
      coordinator.start(handlers, coordinatorScope);
    } else if (!paused) {
      startLoop();
    }
  };
  const deactivate = (next: RealtimeStatus): void => {
    if (lingerTimer !== undefined) {
      clearTimeout(lingerTimer);
      lingerTimer = undefined;
    }
    active = false;
    following = false;
    stopLoop();
    coordinator?.stop();
    setStatus(next);
  };
  const evaluate = (): void => {
    if (wanted()) {
      if (status === 'failed' && !manual) {
        return;
      }
      activate();
    } else if (active && lingerTimer === undefined) {
      lingerTimer = setTimeout(() => {
        lingerTimer = undefined;
        if (!wanted()) {
          deactivate(closed ? 'closed' : 'idle');
        }
      }, lingerMs);
    }
  };

  const onVisibility = (): void => {
    if (!visibility || hiddenDisconnectMs === false || coordinator) {
      return;
    }
    if (visibility.visibilityState === 'hidden') {
      if (hiddenTimer === undefined && !paused) {
        hiddenTimer = setTimeout(() => {
          hiddenTimer = undefined;
          if (visibility.visibilityState === 'hidden' && active) {
            paused = true;
            stopLoop();
            setStatus('paused');
          }
        }, hiddenDisconnectMs);
      }
    } else {
      if (hiddenTimer !== undefined) {
        clearTimeout(hiddenTimer);
        hiddenTimer = undefined;
      }
      if (paused) {
        paused = false;
        if (active && !following) {
          startLoop();
        }
      }
    }
  };
  visibility?.addEventListener('visibilitychange', onVisibility);

  const listen = <T>(set: Set<T>, listener: T): (() => void) => {
    set.add(listener);
    evaluate();
    return () => {
      if (set.delete(listener)) {
        evaluate();
      }
    };
  };

  return {
    get status() {
      return status;
    },
    get error() {
      return error;
    },
    get lastEventId() {
      return lastEventId;
    },
    get transportName() {
      return transport.name;
    },
    register(entry) {
      const registration = registry.register(entry);
      evaluate();
      let left = false;
      return {
        update: (tags) => registration.update(tags),
        unregister: () => {
          if (left) {
            return;
          }
          left = true;
          registration.unregister();
          evaluate();
        },
      };
    },
    onEvent(listener) {
      return listen(eventListeners, listener);
    },
    onInvalidate(listener) {
      return listen(invalidateListeners, listener);
    },
    onStatus(listener) {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    invalidate(tags) {
      schedule(tags, 'manual');
    },
    invalidateAll() {
      schedule(['ez-all'], 'manual');
    },
    connect() {
      if (closed) {
        return;
      }
      manual = true;
      if (status === 'failed') {
        error = undefined;
        active = false;
        coordinator?.stop();
      }
      evaluate();
    },
    disconnect() {
      manual = false;
      deactivate('idle');
    },
    close() {
      closed = true;
      manual = false;
      visibility?.removeEventListener('visibilitychange', onVisibility);
      if (hiddenTimer !== undefined) {
        clearTimeout(hiddenTimer);
      }
      deactivate('closed');
      if (flushTimer !== undefined) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      pending = undefined;
    },
  };
}
