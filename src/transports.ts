/**
 * The automatic transport (WebSocket where the server takes one, SSE otherwise) and the transport over an
 * `ExponentialClient`'s own `subscribe()` (for servers that already hold a client with a key).
 */
import type { ExponentialClient } from '@exponentialcms/client';
import { ExponentialError } from '@exponentialcms/client';
import { RealtimeError } from './errors.js';
import { sseTransport, type SseTransportOptions } from './sse.js';
import { eventFromPayload, type ConnectOptions, type RealtimeTransport, type TransportMessage } from './subscription.js';
import { globalWebSocket, wsTransport, type WsTransportOptions } from './ws.js';

/**
 * Options of {@link autoTransport}: the WebSocket and the SSE side, as options or as transports.
 *
 * @example
 * ```ts
 * import { AutoTransportOptions } from '@exponentialcms/realtime';
 *
 * const options: AutoTransportOptions = {
 *   ws: { url: 'wss://www.example.com/api/graphql/subscribe' },
 *   sse: { url: 'https://www.example.com/api/graphql/subscribe' },
 * };
 * ```
 */
export interface AutoTransportOptions {
  ws: WsTransportOptions | RealtimeTransport;
  sse: SseTransportOptions | RealtimeTransport;
}

function isTransport(value: unknown): value is RealtimeTransport {
  return typeof value === 'object' && value !== null && typeof (value as { connect?: unknown }).connect === 'function';
}

/**
 * The WebSocket when the runtime has one and the server acknowledges `connection_init` (Velocity's bridge);
 * otherwise SSE, for the rest of the transport's life: no WebSocket in the runtime, a site on PHP-FPM, a refused
 * upgrade or a socket that closes before the acknowledgement. `name` says which one is in use.
 *
 * @param options - See {@link AutoTransportOptions}.
 *
 * @example
 * ```ts
 * import { autoTransport, createRealtime } from '@exponentialcms/realtime';
 *
 * const realtime = createRealtime({
 *   transport: autoTransport({
 *     ws: { url: 'wss://www.example.com/api/graphql/subscribe' },
 *     sse: { url: 'https://www.example.com/api/graphql/subscribe' },
 *   }),
 * });
 * ```
 */
export function autoTransport(options: AutoTransportOptions): RealtimeTransport & { readonly name: 'ws' | 'sse' } {
  const sse = isTransport(options.sse) ? options.sse : sseTransport(options.sse);
  const wsAvailable = isTransport(options.ws) || options.ws.WebSocket !== undefined || globalWebSocket() !== undefined;
  const ws = wsAvailable ? (isTransport(options.ws) ? options.ws : wsTransport(options.ws)) : undefined;
  let mode: 'ws' | 'sse' = ws ? 'ws' : 'sse';
  let wsWorked = false;

  async function* run(connect: ConnectOptions): AsyncGenerator<TransportMessage, void, undefined> {
    if (mode === 'ws' && ws) {
      try {
        for await (const message of ws.connect(connect)) {
          if (message.type === 'open') {
            wsWorked = true;
          }
          yield message;
        }
        return;
      } catch (error) {
        const beforeOpen = error instanceof RealtimeError && error.phase === 'connect' && error.code !== 'UNAUTHORIZED' && error.code !== 'FORBIDDEN';
        if (!beforeOpen || wsWorked || connect.signal.aborted) {
          throw error;
        }
        mode = 'sse';
      }
    }
    yield* sse.connect(connect);
  }

  return {
    get name() {
      return mode;
    },
    scope: sse.scope ?? ws?.scope ?? 'auto',
    connect: run,
  };
}

/**
 * A transport over `client.subscribe()` of `@exponentialcms/client`, for a server that holds a client with a key
 * (the relay of `@exponentialcms/realtime/server`, a worker). It resumes from the id of the last event; the client's
 * own reconnect is off, so the realtime connection decides when and how to open it again.
 *
 * @param client - A client (with a key or a token; on a server only).
 *
 * @example
 * ```ts
 * import { apiKey, createClient } from '@exponentialcms/client';
 * import { clientTransport, createRealtime } from '@exponentialcms/realtime';
 *
 * const client = createClient({ url: 'https://www.example.com', auth: apiKey(process.env['EXPONENTIAL_KEY'] ?? '') });
 * const realtime = createRealtime({ transport: clientTransport(client) });
 * ```
 */
export function clientTransport(client: Pick<ExponentialClient, 'subscribe'>): RealtimeTransport {
  async function* run(connect: ConnectOptions): AsyncGenerator<TransportMessage, void, undefined> {
    const options = connect.lastEventId ? { signal: connect.signal, lastEventId: connect.lastEventId, reconnect: false } : { signal: connect.signal, reconnect: false };
    let opened = false;
    try {
      for await (const message of client.subscribe<Record<string, unknown>>(connect.document, connect.variables, options)) {
        if (!opened) {
          opened = true;
          yield { type: 'open' };
        }
        const event = eventFromPayload({ data: message.data }, message.id);
        if (event) {
          yield { type: 'event', event };
        } else if (message.id) {
          connect.onPosition(message.id);
        }
      }
    } catch (error) {
      if (connect.signal.aborted) {
        return;
      }
      if (error instanceof ExponentialError) {
        const status = error.status;
        const retryable = error.kind === 'network' || error.kind === 'timeout' || error.kind === 'rate-limited' || (status !== undefined && status >= 500);
        throw new RealtimeError(error.kind === 'graphql' ? 'GRAPHQL' : error.kind.toUpperCase().replace(/-/g, '_'), error.message, {
          status,
          retryable,
          retryAfterMs: 'retryAfterMs' in error && typeof error.retryAfterMs === 'number' ? error.retryAfterMs : undefined,
          phase: opened ? 'stream' : 'connect',
          cause: error,
        });
      }
      throw new RealtimeError('NETWORK', 'The subscription failed', { retryable: true, phase: opened ? 'stream' : 'connect', cause: error });
    }
    if (!opened) {
      // the stream ended without an event: it was open all the same
      yield { type: 'open' };
    }
  }
  return { name: 'client', connect: run };
}
