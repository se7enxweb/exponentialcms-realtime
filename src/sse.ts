/**
 * The SSE transport: graphql-sse ("distinct connections") over fetch, to /api/graphql/subscribe of an Exponential
 * site or to a relay of `@exponentialcms/realtime/server`. It resumes with Last-Event-ID and also follows the
 * positions the kernel sends without an event (heartbeats after skipped events, the end of a stream).
 */
import { parseRetryAfter, readEventStream, type FetchLike } from '@exponentialcms/client';
import { RealtimeError } from './errors.js';
import { eventFromPayload, type ConnectOptions, type RealtimeTransport, type TransportMessage } from './subscription.js';

/**
 * Headers, or a function that gives them per connection (a fresh token).
 *
 * @example
 * ```ts
 * import type { HeadersSource } from '@exponentialcms/realtime';
 *
 * // called again before every reconnect, so an expired token is never sent twice
 * const headers: HeadersSource = async () => ({ Authorization: `Bearer ${session.accessToken}` });
 * ```
 */
export type HeadersSource = Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);

/**
 * Options of {@link sseTransport}.
 *
 * @example
 * ```ts
 * import { SseTransportOptions } from '@exponentialcms/realtime';
 *
 * const options: SseTransportOptions = {
 *   url: 'https://www.example.com/api/graphql/subscribe',
 *   headers: { 'X-Siteaccess': 'site' },
 *   credentials: 'include', // the site's own session cookie, on the site's own origin
 * };
 * ```
 */
export interface SseTransportOptions {
  /** The end point: `https://<site>/api/graphql/subscribe`, or the address of a relay (`/api/realtime`). */
  url: string;
  /** POST (default: the subscription in a JSON body) or GET (`?query=&variables=`; a relay ignores both). */
  method?: 'POST' | 'GET';
  headers?: HeadersSource;
  credentials?: RequestCredentials;
  fetch?: FetchLike;
  /** Called on 401 before one more try (refresh a token); false or a throw: the connection fails. */
  onUnauthorized?: () => boolean | Promise<boolean>;
  /** Allow `http:` to a host that is not local (default false: an event stream says what changes on the site). */
  allowInsecure?: boolean;
  /** The longest line of the stream (default 1 MiB characters); a longer one ends the stream with INVALID_RESPONSE. */
  maxLineLength?: number;
}

/** The longest id kept (the kernel's positions are about 20 characters). */
const MAX_ID = 256;

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/**
 * Refuses a URL that is not `secure` (or `insecure` to a local host) unless allowed; internal to the transports.
 *
 * @example
 * ```ts
 * checkSecureUrl('https://www.example.com/api/graphql/subscribe', 'https:', 'http:', false); // a URL
 * ```
 */
export function checkSecureUrl(url: string, secure: string, insecure: string, allowInsecure: boolean | undefined): URL {
  let parsed: URL;
  try {
    parsed = new URL(url, typeof location === 'object' && location !== null ? location.href : undefined);
  } catch (error) {
    throw new RealtimeError('INSECURE_URL', `Not an address: ${url}`, { cause: error });
  }
  if (parsed.protocol === secure || (parsed.protocol === insecure && (allowInsecure || LOCAL.test(parsed.hostname)))) {
    return parsed;
  }
  throw new RealtimeError('INSECURE_URL', `Refusing ${parsed.protocol}//${parsed.host}: use ${secure} (or allowInsecure for a test server)`);
}

async function headersOf(source: HeadersSource | undefined): Promise<Record<string, string>> {
  if (source === undefined) {
    return {};
  }
  return typeof source === 'function' ? await source() : source;
}

/** The `extensions.code` and message of a refusal body, where it is JSON. */
async function refusalOf(response: Response): Promise<{ code: string | undefined; message: string | undefined }> {
  try {
    const body = (await response.json()) as { errors?: { message?: unknown; extensions?: { code?: unknown } }[]; error?: unknown };
    const first = body.errors?.[0];
    const code = typeof first?.extensions?.code === 'string' ? first.extensions.code : typeof body.error === 'string' ? body.error : undefined;
    return { code, message: typeof first?.message === 'string' ? first.message : undefined };
  } catch {
    return { code: undefined, message: undefined };
  }
}

/**
 * Wraps a body so the ids of the stream are seen as `readEventStream` consumes it: the position moves to the last
 * id of a chunk only when the next chunk is asked for, that is after every event of that chunk was handled. The
 * kernel's id-only messages (a heartbeat after skipped events, `: reconnect` at the end) are read this way.
 */
function trackIds(body: ReadableStream<Uint8Array>, onCommitted: (id: string) => void, maxLineLength: number): { stream: ReadableStream<Uint8Array>; flush(): void } {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  // only an id line is kept (at most MAX_ID characters); of every other line only its length is counted
  let line = '';
  let length = 0;
  let pendingId: string | undefined;
  let blockId: string | undefined;
  let chunkLast: string | undefined;
  let afterCr = false;
  const scan = (text: string): void => {
    for (const char of text) {
      if (char === '\n' && afterCr) {
        afterCr = false;
        continue;
      }
      afterCr = char === '\r';
      if (char === '\n' || char === '\r') {
        if (length === 0) {
          if (blockId !== undefined) {
            chunkLast = blockId;
          }
          blockId = undefined;
        } else if (line.startsWith('id:') && length <= MAX_ID + 4) {
          const value = line.slice(3).replace(/^ /, '');
          if (!value.includes('\0')) {
            blockId = value;
          }
        }
        line = '';
        length = 0;
      } else {
        length++;
        if (length > maxLineLength) {
          throw new RealtimeError('INVALID_RESPONSE', `A line of the event stream is longer than ${maxLineLength} characters`, { retryable: true, phase: 'stream' });
        }
        // keep the line while it is (or may become) an id line: every character so far kept, and it starts with id:
        if (line.length === length - 1 && length <= MAX_ID + 4 && (length > 3 ? line.startsWith('id:') : 'id:'.startsWith(line + char))) {
          line += char;
        }
      }
    }
  };
  const commit = (): void => {
    if (chunkLast !== undefined && chunkLast !== pendingId) {
      pendingId = chunkLast;
      onCommitted(chunkLast);
    }
  };
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        commit();
        const { value, done } = await reader.read();
        if (done) {
          scan('\n');
          controller.close();
          return;
        }
        try {
          scan(decoder.decode(value, { stream: true }));
        } catch (error) {
          await reader.cancel(error).catch(() => undefined);
          controller.error(error);
          return;
        }
        controller.enqueue(value);
      },
      async cancel(reason) {
        await reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, flush: commit };
}

/**
 * The SSE transport. Each connection POSTs the subscription with `Accept: text/event-stream` and `Last-Event-ID`,
 * reads the stream with the client's `readEventStream()`, and ends when the server ends the stream. Refusals (400,
 * 403 `FORBIDDEN`, 404 `DISABLED`, 405) are fatal; 429 (`SUBSCRIPTION_LIMIT`, rate limits), 5xx and network errors are
 * retryable, with the server's Retry-After.
 *
 * @param options - See {@link SseTransportOptions}.
 *
 * @example
 * ```ts
 * import { createRealtime, sseTransport } from '@exponentialcms/realtime';
 *
 * // a visitor on a site with AnonymousSubscriptions=enabled: no key in the browser
 * const realtime = createRealtime({ transport: sseTransport({ url: 'https://www.example.com/api/graphql/subscribe' }) });
 * ```
 */
export function sseTransport(options: SseTransportOptions): RealtimeTransport {
  const url = checkSecureUrl(options.url, 'https:', 'http:', options.allowInsecure);
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return {
    name: 'sse',
    scope: url.href,
    connect(connect: ConnectOptions): AsyncIterable<TransportMessage> {
      return run(connect);
    },
  };

  async function* run(connect: ConnectOptions): AsyncGenerator<TransportMessage, void, undefined> {
    let reauthenticated = false;
    let response: Response;
    for (;;) {
      const headers: Record<string, string> = {
        ...(await headersOf(options.headers)),
        Accept: 'text/event-stream',
        ...(connect.lastEventId ? { 'Last-Event-ID': connect.lastEventId } : {}),
      };
      const target = new URL(url.href);
      const init: RequestInit = { method: options.method ?? 'POST', headers, signal: connect.signal };
      if (options.credentials !== undefined) {
        init.credentials = options.credentials;
      }
      if ((options.method ?? 'POST') === 'POST') {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify({ query: connect.document, variables: connect.variables });
      } else {
        target.searchParams.set('query', connect.document);
        target.searchParams.set('variables', JSON.stringify(connect.variables));
      }
      try {
        response = await doFetch(target.href, init);
      } catch (error) {
        throw new RealtimeError('NETWORK', 'The subscription could not be opened', { retryable: true, cause: error });
      }
      if (response.status === 401 && !reauthenticated && options.onUnauthorized) {
        reauthenticated = true;
        await response.body?.cancel().catch(() => undefined);
        let again: boolean;
        try {
          again = await options.onUnauthorized();
        } catch {
          again = false;
        }
        if (again) {
          continue;
        }
        throw new RealtimeError('UNAUTHORIZED', 'The subscription was refused (401)', { status: 401 });
      }
      break;
    }
    if (!response.ok || !response.body) {
      const { code, message } = await refusalOf(response);
      const status = response.status;
      const retryable = status === 429 || status === 408 || status >= 500;
      throw new RealtimeError(code ?? (status === 401 ? 'UNAUTHORIZED' : 'HTTP'), message ?? `The subscription was refused (HTTP ${status})`, {
        status,
        retryable,
        retryAfterMs: parseRetryAfter(response.headers.get('Retry-After')),
      });
    }
    if (!(response.headers.get('Content-Type') ?? '').toLowerCase().startsWith('text/event-stream')) {
      await response.body.cancel().catch(() => undefined);
      throw new RealtimeError('INVALID_RESPONSE', 'The answer is not an event stream', { status: response.status });
    }
    yield { type: 'open' };
    const tracked = trackIds(response.body, (id) => connect.onPosition(id), Math.max(1024, options.maxLineLength ?? 1_048_576));
    try {
      for await (const message of readEventStream(tracked.stream, connect.signal)) {
        // a chunk can hold several events: none of them is passed on once the connection was aborted
        if (connect.signal.aborted) {
          return;
        }
        if (message.event === 'complete') {
          break;
        }
        if (message.event === 'reset') {
          yield { type: 'reset', reason: message.data || 'reset' };
          continue;
        }
        if (message.event !== 'next' || !message.data) {
          continue;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(message.data);
        } catch (error) {
          throw new RealtimeError('INVALID_RESPONSE', 'An event is not JSON', { retryable: true, phase: 'stream', cause: error });
        }
        const event = eventFromPayload(payload, message.id);
        if (event) {
          yield { type: 'event', event };
        } else if (message.id) {
          connect.onPosition(message.id);
        }
      }
    } catch (error) {
      if (error instanceof RealtimeError || connect.signal.aborted) {
        throw error;
      }
      throw new RealtimeError('NETWORK', 'The event stream broke off', { retryable: true, phase: 'stream', cause: error });
    }
    tracked.flush();
  }
}
