import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeError, buildSubscription, sseTransport, type TransportMessage } from '../src/index.js';
import { SUBSCRIBE, streamResponse } from './helpers.js';

interface Call {
  url: string;
  init: RequestInit;
}

async function collect(transport: ReturnType<typeof sseTransport>, lastEventId?: string): Promise<{ messages: TransportMessage[]; positions: string[]; error: unknown }> {
  const messages: TransportMessage[] = [];
  const positions: string[] = [];
  const controller = new AbortController();
  try {
    for await (const message of transport.connect({ ...buildSubscription(), lastEventId, signal: controller.signal, onPosition: (id) => positions.push(id) })) {
      messages.push(message);
    }
  } catch (error) {
    return { messages, positions, error };
  }
  return { messages, positions, error: undefined };
}

const next = (id: string, event: Record<string, unknown>): string => `event: next\nid: ${id}\ndata: ${JSON.stringify({ data: { contentEvents: event } })}\n\n`;

test('POSTs the subscription with Last-Event-ID and yields open, then the events', async () => {
  const calls: Call[] = [];
  const transport = sseTransport({
    url: SUBSCRIBE,
    headers: async () => ({ 'X-Siteaccess': 'site' }),
    fetch: async (url, init) => {
      calls.push({ url: String(url), init: init ?? {} });
      return streamResponse([': subscribed\n\n', next('3.10', { event: 'publish', objectId: 5, purgeTags: ['c5', 'dq'] })]);
    },
  });
  const { messages, error } = await collect(transport, '3.1');
  assert.equal(error, undefined);
  assert.deepEqual(messages.map((m) => m.type), ['open', 'event']);
  const event = messages[1];
  assert.ok(event?.type === 'event');
  assert.equal(event.event.id, '3.10');
  assert.deepEqual(event.event.tags, ['c5', 'dq']);
  const headers = calls[0]?.init.headers as Record<string, string>;
  assert.equal(headers['Last-Event-ID'], '3.1');
  assert.equal(headers['Accept'], 'text/event-stream');
  assert.equal(headers['X-Siteaccess'], 'site');
  assert.equal(calls[0]?.init.method, 'POST');
  const body = JSON.parse(String(calls[0]?.init.body)) as { query: string; variables: { events: string[] } };
  assert.match(body.query, /^subscription Realtime/);
  assert.ok(body.variables.events.includes('clear'));
});

test('follows the positions the kernel sends without an event, only after the events before them', async () => {
  const transport = sseTransport({
    url: SUBSCRIBE,
    fetch: async () =>
      streamResponse([
        ': subscribed\r\n\r\n',
        // a heartbeat after skipped events moves the position; split over chunks; CRLF line ends
        ': heartbeat\r\nid: 3.2',
        '00\r\n\r\n',
        next('3.300', { event: 'update', objectId: 7 }),
        ': reconnect\nid: 3.400\n\n',
      ]),
  });
  const { messages, positions } = await collect(transport);
  assert.deepEqual(messages.map((m) => m.type), ['open', 'event']);
  assert.deepEqual(positions, ['3.200', '3.300', '3.400']);
});

test('reset and complete: a reset is passed on, complete ends the stream', async () => {
  const transport = sseTransport({
    url: SUBSCRIBE,
    fetch: async () => streamResponse(['event: reset\ndata: {"reason":"journal-rotated"}\n\n', 'event: complete\ndata:\n\n', next('1.1', { event: 'publish' })]),
  });
  const { messages } = await collect(transport);
  assert.deepEqual(messages, [{ type: 'open' }, { type: 'reset', reason: '{"reason":"journal-rotated"}' }]);
});

test('refusals: 403 FORBIDDEN and 404 DISABLED are fatal; 429 and 5xx are retryable with Retry-After', async () => {
  const answer = (status: number, code: string, headers: Record<string, string> = {}) =>
    sseTransport({
      url: SUBSCRIBE,
      fetch: async () => new Response(JSON.stringify({ errors: [{ message: `refused ${code}`, extensions: { code } }] }), { status, headers: { 'Content-Type': 'application/json', ...headers } }),
    });
  const forbidden = (await collect(answer(403, 'FORBIDDEN'))).error;
  assert.ok(forbidden instanceof RealtimeError);
  assert.equal(forbidden.code, 'FORBIDDEN');
  assert.equal(forbidden.retryable, false);
  assert.equal(forbidden.message, 'refused FORBIDDEN');
  const disabled = (await collect(answer(404, 'DISABLED'))).error;
  assert.ok(disabled instanceof RealtimeError && disabled.code === 'DISABLED' && !disabled.retryable);
  const limit = (await collect(answer(429, 'SUBSCRIPTION_LIMIT', { 'Retry-After': '7' }))).error;
  assert.ok(limit instanceof RealtimeError);
  assert.equal(limit.code, 'SUBSCRIPTION_LIMIT');
  assert.equal(limit.retryable, true);
  assert.equal(limit.retryAfterMs, 7000);
  const down = (await collect(sseTransport({ url: SUBSCRIBE, fetch: async () => new Response('bad gateway', { status: 502 }) }))).error;
  assert.ok(down instanceof RealtimeError && down.code === 'HTTP' && down.retryable && down.status === 502);
  const network = (await collect(sseTransport({ url: SUBSCRIBE, fetch: async () => { throw new TypeError('fetch failed'); } }))).error;
  assert.ok(network instanceof RealtimeError && network.code === 'NETWORK' && network.retryable);
});

test('an answer that is not an event stream is refused; a broken stream is retryable', async () => {
  const html = (await collect(sseTransport({ url: SUBSCRIBE, fetch: async () => new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }) }))).error;
  assert.ok(html instanceof RealtimeError && html.code === 'INVALID_RESPONSE' && !html.retryable);
  const broken = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(': subscribed\n\n'));
      controller.error(new Error('socket hang up'));
    },
  });
  const result = await collect(sseTransport({ url: SUBSCRIBE, fetch: async () => new Response(broken, { headers: { 'Content-Type': 'text/event-stream' } }) }));
  assert.ok(result.error instanceof RealtimeError && result.error.code === 'NETWORK' && result.error.phase === 'stream' && result.error.retryable);
  const notJson = await collect(sseTransport({ url: SUBSCRIBE, fetch: async () => streamResponse(['event: next\ndata: {nope\n\n']) }));
  assert.ok(notJson.error instanceof RealtimeError && notJson.error.code === 'INVALID_RESPONSE');
});

test('401: onUnauthorized refreshes once, then the stream opens; without it the refusal is fatal', async () => {
  let calls = 0;
  let token = 'old';
  const transport = sseTransport({
    url: SUBSCRIBE,
    headers: () => ({ Authorization: `Bearer ${token}` }),
    onUnauthorized: () => {
      token = 'new';
      return true;
    },
    fetch: async (_url, init) => {
      calls++;
      const auth = (init?.headers as Record<string, string>)['Authorization'];
      return auth === 'Bearer new' ? streamResponse([': subscribed\n\n']) : new Response('{"error":"invalid_token"}', { status: 401 });
    },
  });
  const ok = await collect(transport);
  assert.equal(ok.error, undefined);
  assert.equal(calls, 2);
  const refused = await collect(sseTransport({ url: SUBSCRIBE, fetch: async () => new Response('{"error":"invalid_token"}', { status: 401 }) }));
  assert.ok(refused.error instanceof RealtimeError && refused.error.code === 'invalid_token' && refused.error.status === 401 && !refused.error.retryable);
});

test('GET puts the document in the address; http to a host that is not local is refused', async () => {
  let seen = '';
  await collect(sseTransport({ url: 'http://localhost:8080/api/realtime', method: 'GET', fetch: async (url) => { seen = String(url); return streamResponse([]); } }));
  const url = new URL(seen);
  assert.match(url.searchParams.get('query') ?? '', /^subscription Realtime/);
  assert.deepEqual(JSON.parse(url.searchParams.get('variables') ?? '{}').events.length, 9);
  assert.throws(() => sseTransport({ url: 'http://www.example.com/api/graphql/subscribe' }), (e: unknown) => e instanceof RealtimeError && e.code === 'INSECURE_URL');
  assert.doesNotThrow(() => sseTransport({ url: 'http://test.internal/x', allowInsecure: true }));
  assert.throws(() => sseTransport({ url: 'ftp://www.example.com/' }), RealtimeError);
});

test('only id lines move the position (not "id:" inside other lines); a line past maxLineLength ends the stream', async () => {
  const tricky = await collect(
    sseTransport({
      url: SUBSCRIBE,
      fetch: async () => streamResponse([': abcdid: 9.9\n\n', 'data: x id: 9.8\nevent: other\n\n', 'xid: 9.7\n\n', ': heartbeat\nid: 2.2\n\n']),
    }),
  );
  assert.deepEqual(tricky.positions, ['2.2']);
  const long = await collect(sseTransport({ url: SUBSCRIBE, maxLineLength: 2048, fetch: async () => streamResponse([': subscribed\n\n', `data: ${'x'.repeat(1500)}`, 'y'.repeat(1000)], {}, true) }));
  assert.ok(long.error instanceof RealtimeError && long.error.code === 'INVALID_RESPONSE' && long.error.phase === 'stream');
});

test('an abort stops the events at once, also of a chunk that holds several', async () => {
  const transport = sseTransport({
    url: SUBSCRIBE,
    fetch: async () =>
      streamResponse([next('3.1', { event: 'publish', objectId: 1 }) + next('3.2', { event: 'publish', objectId: 2 }) + next('3.3', { event: 'publish', objectId: 3 })], {}, true),
  });
  const controller = new AbortController();
  const ids: (string | undefined)[] = [];
  try {
    for await (const message of transport.connect({ ...buildSubscription(), lastEventId: undefined, signal: controller.signal, onPosition: () => undefined })) {
      if (message.type === 'event') {
        ids.push(message.event.id);
        controller.abort();
      }
    }
  } catch (error) {
    assert.ok(controller.signal.aborted, `unexpected error: ${String(error)}`);
  }
  assert.deepEqual(ids, ['3.1']);
});
