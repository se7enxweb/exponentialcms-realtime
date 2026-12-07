/**
 * One connection per browser instead of one per tab: a leader tab holds the connection and passes every event to
 * the other tabs over a BroadcastChannel. The leader is chosen with the Web Locks API where the browser has it, and
 * otherwise by heartbeats over the channel.
 */
import type { RealtimeEvent } from './subscription.js';

/**
 * A message between tabs: an event (with its position, so a new leader resumes there), a gap (everything is stale),
 * or the leader's heartbeat.
 *
 * @example
 * ```ts
 * import { CoordinatorMessage } from '@exponentialcms/realtime';
 *
 * const message: CoordinatorMessage = { type: 'gap', reason: 'gap' };
 * ```
 */
export type CoordinatorMessage =
  | { type: 'event'; event: RealtimeEvent }
  | { type: 'position'; id: string }
  | { type: 'gap'; reason: 'gap' | 'reset' }
  | { type: 'failed'; code: string; message: string; status: number | null };

/**
 * What a coordinator tells the realtime connection: lead (open the connection), follow (close it, listen), and the
 * messages of the leader.
 *
 * @example
 * ```ts
 * import type { CoordinatorHandlers } from '@exponentialcms/realtime';
 *
 * const handlers: CoordinatorHandlers = {
 *   lead: () => realtime.connect(),
 *   follow: () => realtime.disconnect(),
 *   message: (m) => console.log(m.type),
 * };
 * coordinator.start(handlers);
 * ```
 */
export interface CoordinatorHandlers {
  lead(): void;
  follow(): void;
  message(message: CoordinatorMessage): void;
}

/**
 * A coordinator of tabs (see {@link createTabCoordinator}); a SharedWorker based one can implement the same.
 *
 * @example
 * ```ts
 * import { TabCoordinator, createTabCoordinator } from '@exponentialcms/realtime';
 *
 * const coordinator: TabCoordinator = createTabCoordinator();
 * ```
 */
export interface TabCoordinator {
  /** Starts; `scope` (the realtime connection passes a hash of its end point and subscription) keeps tabs with
   * different subscriptions apart. */
  start(handlers: CoordinatorHandlers, scope?: string): void;
  /** Sends a message to the other tabs (the leader does). */
  publish(message: CoordinatorMessage): void;
  /** Leaves: a leader gives the lead to another tab. */
  stop(): void;
  readonly leading: boolean;
}

/**
 * The part of a BroadcastChannel the coordinator uses.
 *
 * @example
 * ```ts
 * import { BroadcastChannelLike } from '@exponentialcms/realtime';
 *
 * // the browser's BroadcastChannel, or one of a library in a runtime without it
 * const channel = new BroadcastChannel('exponential-realtime') as unknown as BroadcastChannelLike;
 * ```
 */
export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

/**
 * The part of the Web Locks API the coordinator uses (`navigator.locks`).
 *
 * @example
 * ```ts
 * import { LockManagerLike } from '@exponentialcms/realtime';
 *
 * const locks: LockManagerLike | undefined = (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks;
 * ```
 */
export interface LockManagerLike {
  request(name: string, options: { mode?: 'exclusive'; signal?: AbortSignal }, callback: () => Promise<void>): Promise<unknown>;
}

/**
 * Options of {@link createTabCoordinator}.
 *
 * @example
 * ```ts
 * import { TabCoordinatorOptions } from '@exponentialcms/realtime';
 *
 * const options: TabCoordinatorOptions = { name: 'shop-realtime' };
 * ```
 */
export interface TabCoordinatorOptions {
  /** The name of the channel and the lock (default `exponential-realtime`); the realtime connection adds a hash of
   * its end point and subscription, so only tabs with the same subscription share a connection. */
  name?: string;
  /** The BroadcastChannel constructor (default the global one). */
  BroadcastChannel?: new (name: string) => BroadcastChannelLike;
  /** The lock manager (default `navigator.locks`; null: heartbeats even where locks exist). */
  locks?: LockManagerLike | null;
  /** Milliseconds between heartbeats without locks (default 1000); a follower takes over after three missed ones. */
  heartbeatMs?: number;
  /** This tab's id (default random). */
  id?: string;
}

interface Envelope {
  ns: 'exponential-realtime';
  from: string;
  kind: 'message' | 'beat' | 'hello' | 'bye';
  message?: CoordinatorMessage;
}

function isEnvelope(value: unknown): value is Envelope {
  return typeof value === 'object' && value !== null && (value as { ns?: unknown }).ns === 'exponential-realtime' && typeof (value as { from?: unknown }).from === 'string';
}

function randomId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Makes a coordinator of the tabs of one browser: the leader holds the connection, the others get its events over a
 * BroadcastChannel. With the Web Locks API the leader holds a lock for its life and the browser hands it to the next
 * tab when the leader closes; without it, the leader sends a heartbeat every `heartbeatMs` and a follower takes over
 * after three missed ones (the lower tab id wins when two claim at once). Without BroadcastChannel (a server, an old
 * browser) every tab leads on its own.
 *
 * @param options - See {@link TabCoordinatorOptions}.
 *
 * @example
 * ```ts
 * import { createRealtime, createTabCoordinator, sseTransport } from '@exponentialcms/realtime';
 *
 * const realtime = createRealtime({
 *   transport: sseTransport({ url: 'https://www.example.com/api/graphql/subscribe' }),
 *   coordinator: createTabCoordinator({ name: 'exponential-realtime:www.example.com' }),
 * });
 * ```
 */
export function createTabCoordinator(options: TabCoordinatorOptions = {}): TabCoordinator {
  const name = options.name ?? 'exponential-realtime';
  const id = options.id ?? randomId();
  const Channel = options.BroadcastChannel ?? (globalThis as { BroadcastChannel?: new (name: string) => BroadcastChannelLike }).BroadcastChannel;
  const locks = options.locks === undefined ? (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator?.locks : (options.locks ?? undefined);
  const heartbeatMs = Math.max(10, options.heartbeatMs ?? 1000);
  let channel: BroadcastChannelLike | undefined;
  let handlers: CoordinatorHandlers | undefined;
  let leading = false;
  let started = false;
  let release: (() => void) | undefined;
  let lockAbort: AbortController | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastBeat = 0;

  const post = (kind: Envelope['kind'], message?: CoordinatorMessage): void => {
    const envelope: Envelope = message === undefined ? { ns: 'exponential-realtime', from: id, kind } : { ns: 'exponential-realtime', from: id, kind, message };
    try {
      channel?.postMessage(envelope);
    } catch {
      // a closed channel
    }
  };
  const lead = (): void => {
    if (!leading && started) {
      leading = true;
      handlers?.lead();
    }
  };
  const onMessage = (event: { data: unknown }): void => {
    const data = event.data;
    if (!started || !isEnvelope(data) || data.from === id) {
      return;
    }
    if (data.kind === 'message' && data.message) {
      // a refusal concerns every tab, also one that just took the lead
      if (!leading || data.message.type === 'failed') {
        handlers?.message(data.message);
      }
      return;
    }
    if (locks) {
      return;
    }
    if (data.kind === 'beat') {
      if (leading && data.from < id) {
        leading = false;
        handlers?.follow();
      }
      if (!leading) {
        lastBeat = Date.now();
      }
    } else if (data.kind === 'hello' && leading) {
      post('beat');
    } else if (data.kind === 'bye') {
      lastBeat = 0;
      tick();
    }
  };

  const tick = (): void => {
    if (!started) {
      return;
    }
    if (leading) {
      post('beat');
    } else if (Date.now() - lastBeat > heartbeatMs * 3) {
      lead();
      post('beat');
    }
  };

  return {
    get leading() {
      return leading;
    },
    start(next, scope) {
      if (started) {
        return;
      }
      started = true;
      handlers = next;
      const channelName = scope ? `${name}:${scope}` : name;
      if (!Channel) {
        lead();
        return;
      }
      channel = new Channel(channelName);
      channel.onmessage = onMessage;
      handlers.follow();
      if (locks) {
        lockAbort = new AbortController();
        locks
          .request(`${channelName}:leader`, { mode: 'exclusive', signal: lockAbort.signal }, () => {
            if (!started) {
              return Promise.resolve();
            }
            lead();
            return new Promise<void>((resolve) => {
              release = resolve;
            });
          })
          .catch(() => undefined);
        return;
      }
      // no locks: ask who leads, and claim after a heartbeat and a half without an answer
      lastBeat = Date.now() - heartbeatMs * 1.5;
      post('hello');
      timer = setInterval(tick, heartbeatMs);
    },
    publish(message) {
      if (leading) {
        post('message', message);
      }
    },
    stop() {
      if (!started) {
        return;
      }
      const wasLeading = leading;
      started = false;
      leading = false;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      lockAbort?.abort();
      lockAbort = undefined;
      release?.();
      release = undefined;
      if (wasLeading && !locks) {
        post('bye');
      }
      if (channel) {
        channel.onmessage = null;
        channel.close();
        channel = undefined;
      }
      handlers = undefined;
    },
  };
}
