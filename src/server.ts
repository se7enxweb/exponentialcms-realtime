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
 * import { apiKey, createClient } from '@exponentialcms/client';
 * import { clientTransport } from '@exponentialcms/realtime';
 * import { EventRelayOptions } from '@exponentialcms/realtime/server';
 *
 * const options: EventRelayOptions = {
 *   transport: clientTransport(createClient({ url: 'https://www.example.com', auth: apiKey(process.env['EXPONENTIAL_KEY'] ?? '') })),
 *   // a same-origin GET carries no Origin header: check what the browser says about the request, or a session
 *   authorize: (request) => request.headers.get('Sec-Fetch-Site') === 'same-origin' || hasSession(request),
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
  /** Streams open at once per client, as `clientKey` names it (default 10); past it: 429 with Retry-After. */
  maxPerClient?: number;
  /**
   * The key of a client for `maxPerClient`, usually its address: a Web Request does not carry the socket's, so take
   * it from your platform (Node: `req.socket.remoteAddress`; behind Cloudflare: `CF-Connecting-IP`). Undefined: no
   * limit per client. Trust a forwarded header only when your own proxy sets it.
   */
  clientKey?: (request: Request) => string | undefined;
  /** Milliseconds between heartbeats (default 15 000). */
  heartbeatMs?: number;
  /** Milliseconds a browser stream stays open before it ends and the browser reconnects (default 280 000; at least
   * two heartbeats). */
  maxDurationMs?: number;
  /** Chunks queued for a browser that does not read before it is dropped (default 256); it resumes when it returns. */
  maxQueuedChunks?: number;
  /** Refuse a browser (403) unless this says yes: `Sec-Fetch-Site`, a session cookie, a token of your app ... */
  authorize?: (request: Request) => boolean | Promise<boolean>;
  /** Without `authorize`, say `'public'` to confirm that anybody may listen (otherwise the relay warns at start). */
  audience?: 'public';
  /** Cross-origin browsers: the origins allowed (CORS, with the OPTIONS preflight); others get 403. Default: none
   * (same origin only). */
  cors?: { origin: string | readonly string[] };
  /** Milliseconds between two tries of an upstream that was refused (a bad key): browsers get 503 meanwhile
   * (default 30 000). */
  upstreamRetryMs?: number;
  /** Where the startup warning goes (default console.warn). */
  warn?: (message: string) => void;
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
  /** Answers a browser: `text/event-stream`, 204 for a CORS preflight, or 403 / 405 / 429 / 503. */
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
  key: string | undefined;
  send(text: string): boolean;
  close(): void;
  drop(): void;
}

const encoder = new TextEncoder();

function defaultProject(event: RealtimeEvent): Record<string, unknown> {
  return { id: event.event.id ?? null, event: event.kind, purgeTags: event.tags };
}

function safeId(id: string): string {
  return id.replace(/[\r\n\0]/g, '');
}

/** A journal position (`<generation>.<offset>`) as two numbers, or undefined for another id. */
function parsePosition(id: string): [number, number] | undefined {
  const match = /^(\d{1,9})\.(\d{1,15})$/.exec(id);
  return match ? [Number(match[1]), Number(match[2])] : undefined;
}

/**
 * Compares two journal positions (`<generation>.<offset>`) as numbers: negative, zero or positive; undefined when one
 * of them is not a position.
 *
 * @example
 * ```ts
 * import { comparePositions } from '@exponentialcms/realtime/server';
 *
 * comparePositions('3.900', '3.1045'); // < 0 (a plain string sort says the opposite)
 * comparePositions('4.0', '3.1045');   // > 0
 * ```
 */
export function comparePositions(a: string, b: string): number | undefined {
  const x = parsePosition(a);
  const y = parsePosition(b);
  if (!x || !y) {
    return undefined;
  }
  return x[0] !== y[0] ? x[0] - y[0] : x[1] - y[1];
}

/**
 * Makes the relay. The upstream connects with the first browser and stays (its replay buffer is what lets browsers
 * resume); `close()` ends it. A browser's `Last-Event-ID` at or after the oldest buffered position replays what came
 * after it; one older than the buffer gets `event: reset` (it refetches everything once); the upstream's gaps reach
 * browsers as `reset` too. The ids are the upstream positions.
 *
 * Security: the upstream runs with the key's rights, the browsers' rights are unknown to it, so a browser gets only
 * the projection (by default the kind and the purge tags: opaque numbers that make a page refetch what it may read
 * anyway). Use a key with the Anonymous role's rights (a public key) unless `project` and `authorize` narrow it. A
 * relay without `authorize` warns at start unless `audience: 'public'` says that is intended. Cross-origin browsers
 * need `cors`; a browser that stops reading is dropped (it resumes when it reads again); a refused upstream answers
 * 503 to browsers and is tried again after `upstreamRetryMs`.
 *
 * @param options - See {@link EventRelayOptions}.
 *
 * @example
 * ```ts
 * // app/api/realtime/route.ts (Next.js, Node runtime), or a SvelteKit +server.ts, a Hono route, Nitro ...
 * import { apiKey, createClient } from '@exponentialcms/client';
 * import { clientTransport, createRealtime, sseTransport } from '@exponentialcms/realtime';
 * import { createEventRelay } from '@exponentialcms/realtime/server';
 *
 * const client = createClient({ url: 'https://www.example.com', auth: apiKey(process.env['EXPONENTIAL_PUBLIC_KEY'] ?? '') });
 * const relay = createEventRelay({ transport: clientTransport(client), audience: 'public' });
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
  const maxPerClient = Math.max(1, options.maxPerClient ?? 10);
  const heartbeatMs = Math.max(10, options.heartbeatMs ?? 15_000);
  const maxDurationMs = Math.max(heartbeatMs * 2, options.maxDurationMs || 280_000);
  const maxQueuedChunks = Math.max(1, options.maxQueuedChunks ?? 256);
  const upstreamRetryMs = Math.max(0, options.upstreamRetryMs ?? 30_000);
  const origins = options.cors ? (typeof options.cors.origin === 'string' ? [options.cors.origin] : [...options.cors.origin]) : [];
  const buffer: Entry[] = [];
  const connections = new Set<Connection>();
  let closed = false;
  let failedAt: number | undefined;

  if (!options.authorize && options.audience !== 'public') {
    (options.warn ?? ((message: string) => console.warn(message)))(
      '@exponentialcms/realtime relay: no authorize() given, so anybody can listen to the events of the key. ' +
        "Pass authorize, or audience: 'public' if that is what you want.",
    );
  }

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
        connection.drop();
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
  upstream.onStatus((status) => {
    if (status !== 'failed') {
      return;
    }
    failedAt = Date.now();
    // the browsers cannot get events now: tell them and end their streams; they reconnect and get 503 meanwhile
    const text = `event: error\ndata: ${JSON.stringify({ code: upstream.error?.code ?? 'UPSTREAM' })}\n\n`;
    for (const connection of [...connections]) {
      connection.send(text);
      connection.close();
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
    const exact = buffer.findIndex((entry) => entry.id === lastId);
    if (exact >= 0) {
      return { texts: buffer.slice(exact + 1).flatMap((entry) => (entry.text === undefined ? [] : [entry.text])), reset: false };
    }
    if (lastId === lastPosition || lastId === upstream.lastEventId) {
      return { texts: [], reset: false };
    }
    const oldest = buffer[0];
    if (oldest !== undefined) {
      const fromOldest = comparePositions(lastId, oldest.id);
      if (fromOldest !== undefined && fromOldest >= 0) {
        // a position between two buffered ones (another relay's heartbeat, a skipped event): what came after it
        const texts = buffer.filter((entry) => entry.text !== undefined && (comparePositions(entry.id, lastId) ?? 0) > 0).map((entry) => entry.text as string);
        return { texts, reset: false };
      }
    } else if (lastPosition !== undefined && (comparePositions(lastId, lastPosition) ?? -1) >= 0) {
      return { texts: [], reset: false };
    }
    return { texts: [], reset: true };
  };

  const corsHeaders = (request: Request): Record<string, string> | undefined => {
    const origin = request.headers.get('Origin');
    if (origin === null || origin === new URL(request.url).origin) {
      return {};
    }
    if (!origins.includes(origin)) {
      return undefined;
    }
    return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  };

  return {
    get connections() {
      return connections.size;
    },
    upstream,
    async handler(request) {
      const cors = corsHeaders(request);
      if (cors === undefined) {
        return new Response('Origin not allowed', { status: 403 });
      }
      if (request.method === 'OPTIONS') {
        if (!cors['Access-Control-Allow-Origin']) {
          return new Response(null, { status: 204, headers: { Allow: 'GET, POST, OPTIONS' } });
        }
        return new Response(null, {
          status: 204,
          headers: {
            ...cors,
            'Access-Control-Allow-Methods': 'GET, POST',
            'Access-Control-Allow-Headers': 'Last-Event-ID, Content-Type, Accept',
            'Access-Control-Max-Age': '600',
          },
        });
      }
      if (closed) {
        return new Response('The relay is closed', { status: 503, headers: { ...cors, 'Retry-After': '5' } });
      }
      if (request.method !== 'GET' && request.method !== 'POST') {
        return new Response('Use GET', { status: 405, headers: { ...cors, Allow: 'GET, POST, OPTIONS' } });
      }
      if (options.authorize && !(await options.authorize(request))) {
        return new Response('Forbidden', { status: 403, headers: cors });
      }
      if (upstream.status === 'failed') {
        const waited = Date.now() - (failedAt ?? 0);
        if (waited < upstreamRetryMs) {
          return new Response('The event source is not available', {
            status: 503,
            headers: { ...cors, 'Retry-After': String(Math.max(1, Math.ceil((upstreamRetryMs - waited) / 1000))) },
          });
        }
      }
      if (connections.size >= maxConnections) {
        return new Response('Too many open streams', { status: 503, headers: { ...cors, 'Retry-After': '10' } });
      }
      const key = options.clientKey?.(request);
      if (key !== undefined && [...connections].filter((c) => c.key === key).length >= maxPerClient) {
        return new Response('Too many open streams from this client', { status: 429, headers: { ...cors, 'Retry-After': '10' } });
      }
      upstream.connect();
      const { texts, reset } = replayFrom(request.headers.get('Last-Event-ID'));
      let connection: Connection | undefined;
      const body = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            let open = true;
            const timers: ReturnType<typeof setTimeout>[] = [];
            let sentPosition = request.headers.get('Last-Event-ID') ?? undefined;
            const finish = (how: 'close' | 'error'): void => {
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
                if (how === 'close') {
                  controller.close();
                } else {
                  // a browser that stopped reading: what is queued for it is discarded
                  controller.error(new Error('The reader is too slow'));
                }
              } catch {
                // the browser left already
              }
            };
            const self: Connection = {
              key,
              send(text) {
                if (!open) {
                  return false;
                }
                if ((controller.desiredSize ?? 0) <= -maxQueuedChunks) {
                  return false;
                }
                try {
                  controller.enqueue(encoder.encode(text));
                  return true;
                } catch {
                  return false;
                }
              },
              close: () => finish('close'),
              drop: () => finish('error'),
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
                self.drop();
              }
            }, heartbeatMs);
            timers.push(beat);
            timers.push(
              setTimeout(() => {
                const position = lastPosition;
                self.send(`${position !== undefined ? `id: ${safeId(position)}\n` : ''}: reconnect\n\n`);
                self.close();
              }, maxDurationMs),
            );
          },
          cancel() {
            connection?.close();
          },
        },
        { highWaterMark: 1 },
      );
      request.signal?.addEventListener('abort', () => connection?.close(), { once: true });
      return new Response(body, {
        status: 200,
        headers: { ...cors, 'Content-Type': 'text/event-stream; charset=UTF-8', 'Cache-Control': 'no-cache, no-store', 'X-Accel-Buffering': 'no' },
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
