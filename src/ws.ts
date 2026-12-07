/**
 * The WebSocket transport: graphql-transport-ws, as Velocity's WebSocket bridge speaks it on
 * /api/graphql/subscribe. One connection, one subscription, the position read from `extensions.lastEventId` of a
 * `next` where the server sends it (a proposed Velocity piece) and sent back as `lastEventId` when resuming.
 */
import { RealtimeError } from './errors.js';
import { checkSecureUrl } from './sse.js';
import { eventFromPayload, type ConnectOptions, type RealtimeTransport, type TransportMessage } from './subscription.js';

/**
 * The part of a WebSocket this transport uses (the browser's, Node 22's global, or the `ws` package).
 *
 * @example
 * ```ts
 * import { WebSocketLike } from '@exponentialcms/realtime';
 *
 * const socket: WebSocketLike = new WebSocket('wss://www.example.com/api/graphql/subscribe', 'graphql-transport-ws');
 * ```
 */
export interface WebSocketLike {
  readonly readyState: number;
  readonly protocol: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'error', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: (event: { code: number; reason: string }) => void): void;
}

/**
 * A WebSocket constructor: the global one, or one of a library (`ws` in Node.js 20, which has no global WebSocket).
 *
 * @example
 * ```ts
 * import { wsTransport, type WebSocketConstructor } from '@exponentialcms/realtime';
 *
 * const transport = wsTransport({ url: 'wss://www.example.com/api/graphql/subscribe', WebSocket: WebSocket as WebSocketConstructor });
 * ```
 */
export type WebSocketConstructor = new (url: string, protocols?: string | string[]) => WebSocketLike;

/**
 * Options of {@link wsTransport}.
 *
 * @example
 * ```ts
 * import { WsTransportOptions } from '@exponentialcms/realtime';
 *
 * const options: WsTransportOptions = {
 *   url: 'wss://www.example.com/api/graphql/subscribe',
 *   connectionParams: async () => ({ token: await auth.accessToken() }), // a user's token, never an API key
 * };
 * ```
 */
export interface WsTransportOptions {
  /** `wss://<site>/api/graphql/subscribe` (Velocity, GraphQLWebSocketPaths[]). */
  url: string;
  /** The payload of connection_init: `Authorization`, `X-Siteaccess`, `Accept-Language`, or `token`. */
  connectionParams?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  /** The WebSocket constructor (default: the global one). */
  WebSocket?: WebSocketConstructor;
  /** Milliseconds to wait for connection_ack (default 10 000). */
  ackTimeoutMs?: number;
  /** Allow `ws:` to a host that is not local (default false). */
  allowInsecure?: boolean;
}

/**
 * The WebSocket subprotocol the transport asks for: `graphql-transport-ws` (the protocol of graphql-ws), which
 * Velocity speaks on `/api/graphql/subscribe`.
 *
 * @example
 * ```ts
 * import { WS_PROTOCOL } from '@exponentialcms/realtime';
 *
 * const socket = new WebSocket('wss://www.example.com/api/graphql/subscribe', WS_PROTOCOL);
 * ```
 */
export const WS_PROTOCOL = 'graphql-transport-ws';

/**
 * The global WebSocket constructor, when the runtime has one (browsers, Node 22 and later).
 *
 * @example
 * ```ts
 * const hasWebSocket = globalWebSocket() !== undefined;
 * ```
 */
export function globalWebSocket(): WebSocketConstructor | undefined {
  const candidate = (globalThis as { WebSocket?: unknown }).WebSocket;
  return typeof candidate === 'function' ? (candidate as WebSocketConstructor) : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A queue the socket's listeners push into and the generator pulls from. */
class Channel<T> {
  private items: T[] = [];
  private failure: unknown = undefined;
  private failed = false;
  private ended = false;
  private wake: (() => void) | undefined;

  push(item: T): void {
    this.items.push(item);
    this.notify();
  }
  fail(error: unknown): void {
    if (!this.failed && !this.ended) {
      this.failed = true;
      this.failure = error;
      this.notify();
    }
  }
  end(): void {
    this.ended = true;
    this.notify();
  }
  private notify(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
  async *drain(): AsyncGenerator<T, void, undefined> {
    for (;;) {
      const item = this.items.shift();
      if (item !== undefined) {
        yield item;
        continue;
      }
      if (this.failed) {
        throw this.failure;
      }
      if (this.ended) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}

/**
 * The WebSocket transport (graphql-transport-ws). Close codes 4400 and 4401/4403 are fatal; a socket that closes or
 * fails before `connection_ack` throws a retryable `WS_UNAVAILABLE` with phase `connect` (the auto transport then
 * falls back to SSE); one that closes later is retryable. Pass a user's token in `connectionParams`, never an API
 * key: a browser can be read.
 *
 * @param options - See {@link WsTransportOptions}.
 *
 * @example
 * ```ts
 * import { createRealtime, wsTransport } from '@exponentialcms/realtime';
 *
 * const realtime = createRealtime({ transport: wsTransport({ url: 'wss://www.example.com/api/graphql/subscribe' }) });
 * ```
 */
export function wsTransport(options: WsTransportOptions): RealtimeTransport {
  const url = checkSecureUrl(options.url.replace(/^http/, 'ws'), 'wss:', 'ws:', options.allowInsecure);
  return {
    name: 'ws',
    scope: url.href,
    connect(connect: ConnectOptions): AsyncIterable<TransportMessage> {
      return run(connect);
    },
  };

  async function* run(connect: ConnectOptions): AsyncGenerator<TransportMessage, void, undefined> {
    const Ctor = options.WebSocket ?? globalWebSocket();
    if (!Ctor) {
      throw new RealtimeError('WS_UNAVAILABLE', 'This runtime has no WebSocket', { retryable: true });
    }
    const params = typeof options.connectionParams === 'function' ? await options.connectionParams() : (options.connectionParams ?? {});
    const channel = new Channel<TransportMessage>();
    let acknowledged = false;
    let socket: WebSocketLike;
    try {
      socket = new Ctor(url.href, WS_PROTOCOL);
    } catch (error) {
      throw new RealtimeError('WS_UNAVAILABLE', 'The WebSocket could not be opened', { retryable: true, cause: error });
    }
    const send = (message: Record<string, unknown>): void => {
      try {
        socket.send(JSON.stringify(message));
      } catch {
        // closed already: the close listener reports it
      }
    };
    const ackTimer = setTimeout(() => {
      channel.fail(new RealtimeError('ACK_TIMEOUT', 'The server did not acknowledge the connection', { retryable: true }));
      socket.close(4408, 'Connection acknowledgement timeout');
    }, options.ackTimeoutMs ?? 10_000);
    const onAbort = (): void => {
      if (acknowledged) {
        send({ id: '1', type: 'complete' });
      }
      socket.close(1000, 'Normal Closure');
      channel.end();
    };
    connect.signal.addEventListener('abort', onAbort, { once: true });
    socket.addEventListener('open', () => {
      send({ type: 'connection_init', payload: params });
    });
    socket.addEventListener('message', (event) => {
      let message: unknown;
      try {
        message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        channel.fail(new RealtimeError('INVALID_RESPONSE', 'A WebSocket message is not JSON', { retryable: true, phase: acknowledged ? 'stream' : 'connect' }));
        socket.close(4400, 'Invalid message received');
        return;
      }
      if (!isRecord(message)) {
        return;
      }
      switch (message['type']) {
        case 'connection_ack': {
          acknowledged = true;
          clearTimeout(ackTimer);
          const payload: Record<string, unknown> = { query: connect.document, variables: connect.variables };
          if (connect.lastEventId) {
            payload['lastEventId'] = connect.lastEventId;
          }
          channel.push({ type: 'open' });
          send({ id: '1', type: 'subscribe', payload });
          return;
        }
        case 'ping':
          send({ type: 'pong' });
          return;
        case 'next': {
          if (message['id'] !== '1') {
            return;
          }
          const payload = message['payload'];
          const extensions = isRecord(payload) && isRecord(payload['extensions']) ? payload['extensions'] : undefined;
          const id = typeof extensions?.['lastEventId'] === 'string' ? extensions['lastEventId'] : undefined;
          const realtimeEvent = eventFromPayload(payload, id);
          if (realtimeEvent) {
            channel.push({ type: 'event', event: realtimeEvent });
          } else if (id) {
            connect.onPosition(id);
          }
          return;
        }
        case 'error': {
          const errors = Array.isArray(message['payload']) ? (message['payload'] as { message?: unknown; extensions?: { code?: unknown } }[]) : [];
          const first = errors[0];
          const code = typeof first?.extensions?.code === 'string' ? first.extensions.code : 'GRAPHQL';
          channel.fail(
            new RealtimeError(code, typeof first?.message === 'string' ? first.message : 'The subscription was refused', {
              retryable: code === 'SUBSCRIPTION_LIMIT' || code === 'RATE_LIMITED',
              phase: 'stream',
            }),
          );
          socket.close(1000, 'Normal Closure');
          return;
        }
        case 'complete':
          channel.end();
          socket.close(1000, 'Normal Closure');
          return;
        default:
          return;
      }
    });
    socket.addEventListener('close', (event) => {
      clearTimeout(ackTimer);
      if (connect.signal.aborted) {
        channel.end();
        return;
      }
      if (event.code === 4401 || event.code === 4403) {
        channel.fail(new RealtimeError(event.code === 4401 ? 'UNAUTHORIZED' : 'FORBIDDEN', event.reason || 'The WebSocket was refused', { status: event.code === 4401 ? 401 : 403 }));
      } else if (event.code === 4400) {
        channel.fail(new RealtimeError('BAD_REQUEST', event.reason || 'The server refused a message', {}));
      } else if (!acknowledged) {
        channel.fail(new RealtimeError('WS_UNAVAILABLE', `The WebSocket closed before it was acknowledged (${event.code})`, { retryable: true }));
      } else if (event.code === 1000) {
        channel.end();
      } else {
        channel.fail(new RealtimeError('WS_CLOSED', `The WebSocket closed (${event.code})`, { retryable: true, phase: 'stream' }));
      }
    });
    socket.addEventListener('error', () => {
      // a close event follows and says how it ended
    });
    try {
      yield* channel.drain();
    } finally {
      clearTimeout(ackTimer);
      connect.signal.removeEventListener('abort', onAbort);
      if (socket.readyState < 2) {
        socket.close(1000, 'Normal Closure');
      }
    }
  }
}
