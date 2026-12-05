/**
 * The relay for a back end for front end: one upstream subscription to Exponential with the server's key, fanned out
 * to every browser as an event stream from a Web `Request -> Response` handler. Browsers get a projection of each
 * event (its kind and purge tags by default), never the key, and resume with Last-Event-ID from a replay buffer.
 */
import { createRealtime, type Realtime, type RealtimeOptions } from './realtime.js';
import type { RealtimeEvent, RealtimeTransport, SubscriptionOptions } from './subscription.js';

/**
 * Options of {@link createEventRelay}.
 *
 * @example
 * ```ts
 * const options: EventRelayOptions = {
 *   transport: clientTransport(createClient({ url: 'https://www.example.com', auth: apiKey(process.env['EXPONENTIAL_KEY'] ?? '') })),
 *   authorize: (request) => request.headers.get('Origin') === 'https://app.example.com',
 * };
 * ```
 */
export interface EventRelayOptions {
  /** The upstream (`clientTransport(client)` with a server key, or `sseTransport` with headers). */
  transport: RealtimeTransport;
  subscription?: SubscriptionOptions;
  /** What a browser gets of an event (default: `{ id, event, purgeTags }`, nothing else). */
  project?: (event: RealtimeEvent) => Record<string, unknown>;
  /** Events (and positions) kept for browsers that resume (default 1000). */
  replay?: number;
  /** Browser streams open at once (default 1000); past it: 503 with Retry-After. */
  maxConnections?: number;
  /** Milliseconds between heartbeats (default 15 000). */
  heartbeatMs?: number;
  /** Milliseconds a browser stream stays open before it ends and the browser reconnects (default 280 000). */
  maxDurationMs?: number;
  /** Refuse a browser (403) unless this says yes: check the origin, a session cookie ... */
  authorize?: (request: Request) => boolean | Promise<boolean>;
  /** More options of the upstream connection (backoff, devtools, onError). */
  upstream?: Omit<RealtimeOptions, 'transport' | 'subscription' | 'autoConnect' | 'visibility' | 'coordinator'>;
}

/**
 * The relay (see {@link createEventRelay}).
 *
 * @example
 * ```ts
 * export const GET = (request: Request) => relay.handler(request);
 * ```
 */
export interface EventRelay {
  /** Answers a browser: `text/event-stream`, or 403 / 405 / 503. */
  handler(request: Request): Promise<Response>;
  /** Browser streams open now. */
  readonly connections: number;
  /** The upstream connection (its status, its position). */
  readonly upstream: Realtime;
  /** Ends every browser stream and the upstream. */
  close(): void;
}

interface Entry {
  id: string;
  /** The `next` message, or undefined for a position without an event. */
  text: string | undefined;
}

interface Connection {
  send(text: string): boolean;
  close(): void;
}

const encoder = new TextEncoder();

function defaultProject(event: RealtimeEvent): Record<string, unknown> {
  return { id: event.event.id ?? null, event: event.kind, purgeTags: event.tags };
}

function safeId(id: string): string {
  return id.replace(/[\r\n\0]/g, '');
}

/**
 * Makes the relay. The upstream connects with the first browser and stays (its replay buffer is what lets browsers
 * resume); `close()` ends it. A browser's `Last-Event-ID` found in the buffer replays what came after; one that is
 * older than the buffer gets `event: reset` (it refetches everything once); the upstream's gaps reach browsers as
 * `reset` too. The ids are the upstream positions.
 *
 * Security: the upstream runs with the key's rights, the browsers' rights are unknown to it, so a browser gets only
 * the projection (by default the kind and the purge tags: opaque numbers that make a page refetch what it may read
 * anyway). Use a key with the Anonymous role's rights (a public key) unless `project` and `authorize` narrow it.
 *
 * @param options - See {@link EventRelayOptions}.
 *
 * @example
 * ```ts
 * // app/api/realtime/route.ts (Next.js, Node runtime), or a SvelteKit +server.ts, a Hono route, Nitro ...
 * import { apiKey, createClient } from '@exponentialcms/client';
 * import { clientTransport } from '@exponentialcms/realtime';
 * import { createEventRelay } from '@exponentialcms/realtime/server';
 *
 * const client = createClient({ url: 'https://www.example.com', auth: apiKey(process.env['EXPONENTIAL_PUBLIC_KEY'] ?? '') });
 * const relay = createEventRelay({ transport: clientTransport(client) });
 * export const GET = (request: Request) => relay.handler(request);
 *
 * // the browser
 * const realtime = createRealtime({ transport: sseTransport({ url: '/api/realtime', method: 'GET' }) });
 * ```
 */
export function createEventRelay(options: EventRelayOptions): EventRelay {
  const project = options.project ?? defaultProject;
  const replay = Math.max(1, options.replay ?? 1000);
  const maxConnections = Math.max(1, options.maxConnections ?? 1000);
  const heartbeatMs = Math.max(10, options.heartbeatMs ?? 15_000);
  const maxDurationMs = Math.max(0, options.maxDurationMs ?? 280_000);
  const buffer: Entry[] = [];
  const connections = new Set<Connection>();
  let closed = false;

  const upstream = createRealtime({
    ...(options.upstream ?? {}),
    transport: options.transport,
    ...(options.subscription ? { subscription: options.subscription } : {}),
    autoConnect: false,
    visibility: null,
    hiddenDisconnectMs: false,
    batchMs: 0,
  });

  const remember = (entry: Entry): void => {
    const last = buffer[buffer.length - 1];
    if (entry.text === undefined && last !== undefined && last.text === undefined) {
      // two positions in a row: the newer one is enough
      buffer[buffer.length - 1] = entry;
    } else {
      buffer.push(entry);
    }
    if (buffer.length > replay) {
      buffer.splice(0, buffer.length - replay);
    }
  };
  const broadcast = (text: string): void => {
    for (const connection of [...connections]) {
      if (!connection.send(text)) {
        connection.close();
      }
    }
  };

  let lastPosition = upstream.lastEventId;
  upstream.onEvent((event) => {
    const id = safeId(event.id ?? '');
    const text = `event: next\n${id ? `id: ${id}\n` : ''}data: ${JSON.stringify({ data: { contentEvents: project(event) } })}\n\n`;
    if (id) {
      lastPosition = id;
      remember({ id, text });
    }
    broadcast(text);
  });
  upstream.onInvalidate((batch) => {
    if (batch.reason === 'gap' || batch.reason === 'reset') {
      broadcast(`event: reset\ndata: ${JSON.stringify({ reason: batch.reason })}\n\n`);
    }
  });
  // positions without events (heartbeats after skipped events, the end of a stream), for browsers that resume
  const positionTimer = setInterval(() => {
    const position = upstream.lastEventId;
    if (position !== undefined && position !== lastPosition) {
      lastPosition = position;
      remember({ id: safeId(position), text: undefined });
    }
  }, Math.min(heartbeatMs, 1000));
  (positionTimer as { unref?: () => void }).unref?.();

  const replayFrom = (lastId: string | null): { texts: string[]; reset: boolean } => {
    if (!lastId) {
      return { texts: [], reset: false };
    }
    const index = buffer.findIndex((entry) => entry.id === lastId);
    if (index >= 0) {
      return { texts: buffer.slice(index + 1).flatMap((entry) => (entry.text === undefined ? [] : [entry.text])), reset: false };
    }
    if (lastId === lastPosition || lastId === upstream.lastEventId) {
      return { texts: [], reset: false };
    }
    return { texts: [], reset: true };
  };

  return {
    get connections() {
      return connections.size;
    },
    upstream,
    async handler(request) {
      if (closed) {
        return new Response('The relay is closed', { status: 503, headers: { 'Retry-After': '5' } });
      }
      if (request.method !== 'GET' && request.method !== 'POST') {
        return new Response('Use GET', { status: 405, headers: { Allow: 'GET, POST' } });
      }
      if (options.authorize && !(await options.authorize(request))) {
        return new Response('Forbidden', { status: 403 });
      }
      if (connections.size >= maxConnections) {
        return new Response('Too many open streams', { status: 503, headers: { 'Retry-After': '10' } });
      }
      upstream.connect();
      const { texts, reset } = replayFrom(request.headers.get('Last-Event-ID'));
      let connection: Connection | undefined;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          let open = true;
          const timers: ReturnType<typeof setTimeout>[] = [];
          let sentPosition = request.headers.get('Last-Event-ID') ?? undefined;
          const self: Connection = {
            send(text) {
              if (!open) {
                return false;
              }
              try {
                controller.enqueue(encoder.encode(text));
                return true;
              } catch {
                return false;
              }
            },
            close() {
              if (!open) {
                return;
              }
              open = false;
              for (const timer of timers) {
                clearTimeout(timer);
                clearInterval(timer);
              }
              connections.delete(self);
              try {
                controller.close();
              } catch {
                // the browser left already
              }
            },
          };
          connection = self;
          connections.add(self);
          self.send(': subscribed\n\n');
          if (reset) {
            self.send(`event: reset\ndata: ${JSON.stringify({ reason: 'replay-window' })}\n\n`);
          }
          for (const text of texts) {
            self.send(text);
          }
          const beat = setInterval(() => {
            const position = lastPosition;
            const idLine = position !== undefined && position !== sentPosition ? `id: ${safeId(position)}\n` : '';
            sentPosition = position ?? sentPosition;
            if (!self.send(`${idLine}: heartbeat\n\n`)) {
              self.close();
            }
          }, heartbeatMs);
          timers.push(beat);
          if (maxDurationMs > 0) {
            timers.push(
              setTimeout(() => {
                const position = lastPosition;
                self.send(`${position !== undefined ? `id: ${safeId(position)}\n` : ''}: reconnect\n\n`);
                self.close();
              }, maxDurationMs),
            );
          }
        },
        cancel() {
          connection?.close();
        },
      });
      request.signal?.addEventListener('abort', () => connection?.close(), { once: true });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=UTF-8', 'Cache-Control': 'no-cache, no-store', 'X-Accel-Buffering': 'no' },
      });
    },
    close() {
      closed = true;
      clearInterval(positionTimer);
      for (const connection of [...connections]) {
        connection.close();
      }
      upstream.close();
    },
  };
}
