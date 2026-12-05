/** The relay: one upstream subscription, many browsers, a projection only, resume from the replay buffer. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEventStream, type ServerSentEvent } from '@exponentialcms/client';
import { RealtimeError, createRealtime, sseTransport, type RealtimeEvent } from '../src/index.js';
import { createEventRelay } from '../src/server.js';
import { FakeTransport, READ_KEY, SUBSCRIBE, delay, mock, waitFor } from './helpers.js';

const RELAY = 'https://app.example.com/api/realtime';

/** Reads a browser stream in the background: the events, and the raw text. */
function reader(response: Response): { events: ServerSentEvent[]; stop(): void } {
  const events: ServerSentEvent[] = [];
  const controller = new AbortController();
  void (async () => {
    if (!response.body) return;
    try {
      for await (const event of readEventStream(response.body, controller.signal)) events.push(event);
    } catch {
      // stopped
    }
  })();
  return { events, stop: () => controller.abort() };
}

function upstreamEvent(transport: FakeTransport, id: string, extra: Partial<RealtimeEvent['event']> = {}): void {
  transport.last.queue.push({
    type: 'event',
    event: { id, kind: 'publish', tags: ['c900', 'dq'], event: { event: 'publish', id: `e-${id}`, objectId: 900, name: 'Secret draft title', ...extra } },
  });
}

test('browsers get the projection of each event (kind and tags, never names), and the upstream opens once', async () => {
  const transport = new FakeTransport();
  const relay = createEventRelay({ transport, audience: 'public', heartbeatMs: 20, upstream: { backoff: { baseDelayMs: 1, maxDelayMs: 5 } } });
  const one = reader(await relay.handler(new Request(RELAY)));
  const two = reader(await relay.handler(new Request(RELAY)));
  assert.equal(relay.connections, 2);
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  upstreamEvent(transport, '3.10');
  await waitFor(() => one.events.length === 1 && two.events.length === 1);
  const event = one.events[0];
  assert.equal(event?.event, 'next');
  assert.equal(event?.id, '3.10');
  assert.deepEqual(JSON.parse(event?.data ?? '{}'), { data: { contentEvents: { id: 'e-3.10', event: 'publish', purgeTags: ['c900', 'dq'] } } });
  assert.doesNotMatch(event?.data ?? '', /Secret|900,|objectId/);
  assert.equal(transport.connections.length, 1);
  one.stop();
  two.stop();
  relay.close();
  assert.equal(relay.connections, 0);
  assert.equal((await relay.handler(new Request(RELAY))).status, 503);
});

test('a browser resumes from the replay buffer; one older than the buffer gets reset; upstream gaps become reset', async () => {
  const transport = new FakeTransport();
  const relay = createEventRelay({ transport, audience: 'public', replay: 3, heartbeatMs: 1000, upstream: { backoff: { baseDelayMs: 1, maxDelayMs: 5 } } });
  const first = reader(await relay.handler(new Request(RELAY)));
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  for (const id of ['1.1', '1.2', '1.3', '1.4']) upstreamEvent(transport, id);
  await waitFor(() => first.events.length === 4);

  const resumed = reader(await relay.handler(new Request(RELAY, { headers: { 'Last-Event-ID': '1.2' } })));
  await waitFor(() => resumed.events.length === 2);
  assert.deepEqual(resumed.events.map((e) => e.id), ['1.3', '1.4']);

  const current = reader(await relay.handler(new Request(RELAY, { headers: { 'Last-Event-ID': '1.4' } })));
  const old = reader(await relay.handler(new Request(RELAY, { headers: { 'Last-Event-ID': '1.1' } })));
  await waitFor(() => old.events.length === 1);
  assert.equal(old.events[0]?.event, 'reset');
  await delay(20);
  assert.equal(current.events.length, 0, 'up to date: nothing to replay');

  transport.last.queue.fail(new Error('dropped'));
  await waitFor(() => transport.connections.length === 2);
  assert.equal(transport.last.options.lastEventId, '1.4', 'the upstream resumes');
  transport.last.open();
  await delay(20);
  assert.equal(current.events.length, 0, 'a resumed upstream is no gap');
  relay.close();
});

test('positions without events reach browsers in heartbeats; the stream ends after maxDurationMs with the position', async () => {
  const transport = new FakeTransport();
  const relay = createEventRelay({ transport, audience: 'public', heartbeatMs: 15, maxDurationMs: 120 });
  const response = await relay.handler(new Request(RELAY));
  assert.equal(response.headers.get('Content-Type'), 'text/event-stream; charset=UTF-8');
  assert.equal(response.headers.get('Cache-Control'), 'no-cache, no-store');
  const text = response.text();
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  transport.last.options.onPosition('9.90');
  const body = await text;
  assert.match(body, /^: subscribed\n\n/);
  assert.match(body, /id: 9\.90\n: heartbeat\n\n/);
  assert.match(body, /: reconnect\n\n$/);
  assert.equal(relay.connections, 0);
  const later = reader(await relay.handler(new Request(RELAY, { headers: { 'Last-Event-ID': '9.90' } })));
  upstreamEvent(transport, '9.95');
  await waitFor(() => later.events.length === 1);
  assert.equal(later.events[0]?.id, '9.95');
  relay.close();
});

test('authorize, the connection limit, methods, and a projection of your own', async () => {
  const transport = new FakeTransport();
  const relay = createEventRelay({
    audience: 'public',
    transport,
    maxConnections: 1,
    authorize: (request) => request.headers.get('Origin') === 'https://app.example.com',
    project: (event) => ({ event: event.kind, purgeTags: event.tags.filter((t) => t !== 'dq') }),
  });
  assert.equal((await relay.handler(new Request(RELAY, { headers: { Origin: 'https://evil.example' } }))).status, 403);
  assert.equal((await relay.handler(new Request(RELAY, { method: 'DELETE', headers: { Origin: 'https://app.example.com' } }))).status, 405);
  const ok = reader(await relay.handler(new Request(RELAY, { headers: { Origin: 'https://app.example.com' } })));
  const full = await relay.handler(new Request(RELAY, { headers: { Origin: 'https://app.example.com' } }));
  assert.equal(full.status, 503);
  assert.equal(full.headers.get('Retry-After'), '10');
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  upstreamEvent(transport, '2.1');
  await waitFor(() => ok.events.length === 1);
  assert.deepEqual(JSON.parse(ok.events[0]?.data ?? '{}'), { data: { contentEvents: { event: 'publish', purgeTags: ['c900'] } } });
  relay.close();
});

test('end to end: mock -> relay (with the key) -> browser realtime (without one) invalidates its queries', async () => {
  const server = mock();
  const relay = createEventRelay({
    audience: 'public',
    transport: sseTransport({ url: SUBSCRIBE, fetch: server.fetch, headers: { Authorization: `Bearer ${READ_KEY}` } }),
    subscription: { purgeTags: false },
  });
  const browserFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(url, init);
    assert.equal(request.headers.get('Authorization'), null, 'no key leaves the server');
    return relay.handler(request);
  };
  const browser = createRealtime({ transport: sseTransport({ url: RELAY, method: 'GET', fetch: browserFetch }), batchMs: 5, visibility: null, autoConnect: true, minReconnectDelayMs: 1 });
  const calls: string[] = [];
  browser.register({ tags: ['ez-all', 'c900'], invalidate: () => calls.push('article') });
  browser.register({ tags: ['ez-all', 'c1'], invalidate: () => calls.push('other') });
  await waitFor(() => browser.status === 'open' && relay.upstream.status === 'open', 3000, 'both open');
  server.emitEvent({ event: 'update', objectId: 900, name: 'Draft title' });
  await waitFor(() => calls.length === 1, 3000, 'the invalidation in the browser');
  assert.deepEqual(calls, ['article']);
  assert.equal(browser.lastEventId, '1.1');
  browser.close();
  relay.close();
});

test('replay compares positions as numbers: a position between buffered ones resumes, an older one resets', async () => {
  const transport = new FakeTransport();
  const relay = createEventRelay({ transport, audience: 'public', replay: 3, heartbeatMs: 1000 });
  const first = reader(await relay.handler(new Request(RELAY)));
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  for (const id of ['1.900', '1.1000', '1.1045', '2.30']) upstreamEvent(transport, id);
  await waitFor(() => first.events.length === 4);
  // buffer: 1.1000 1.1045 2.30; 1.999 sorts after 1.1000 as a string but is before it as a position
  const between = reader(await relay.handler(new Request(RELAY, { headers: { 'Last-Event-ID': '1.1020' } })));
  await waitFor(() => between.events.length === 2);
  assert.deepEqual(between.events.map((e) => e.id), ['1.1045', '2.30']);
  const before = reader(await relay.handler(new Request(RELAY, { headers: { 'Last-Event-ID': '1.999' } })));
  await waitFor(() => before.events.length === 1);
  assert.equal(before.events[0]?.event, 'reset');
  const ahead = reader(await relay.handler(new Request(RELAY, { headers: { 'Last-Event-ID': '2.31' } })));
  await delay(20);
  assert.equal(ahead.events.length, 0, 'a position after the buffer: nothing to replay, no reset');
  relay.close();
});

test('CORS: the preflight and allowed origins get the headers, other origins 403, same origin needs none', async () => {
  const relay = createEventRelay({ transport: new FakeTransport(), audience: 'public', cors: { origin: ['https://shop.example.org'] } });
  const preflight = await relay.handler(new Request(RELAY, { method: 'OPTIONS', headers: { Origin: 'https://shop.example.org', 'Access-Control-Request-Method': 'GET' } }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://shop.example.org');
  assert.match(preflight.headers.get('Access-Control-Allow-Headers') ?? '', /Last-Event-ID/);
  const allowed = await relay.handler(new Request(RELAY, { headers: { Origin: 'https://shop.example.org' } }));
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://shop.example.org');
  assert.equal(allowed.headers.get('Vary'), 'Origin');
  await allowed.body?.cancel();
  assert.equal((await relay.handler(new Request(RELAY, { headers: { Origin: 'https://evil.example' } }))).status, 403);
  assert.equal((await relay.handler(new Request(RELAY, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }))).status, 403);
  const same = await relay.handler(new Request(RELAY, { headers: { Origin: 'https://app.example.com' } }));
  assert.equal(same.status, 200);
  assert.equal(same.headers.get('Access-Control-Allow-Origin'), null);
  await same.body?.cancel();
  const noOrigin = await relay.handler(new Request(RELAY));
  assert.equal(noOrigin.status, 200, 'a same-origin GET has no Origin header');
  relay.close();
});

test('a browser that stops reading is dropped; the per-client limit answers 429', async () => {
  const transport = new FakeTransport();
  const relay = createEventRelay({ transport, audience: 'public', maxQueuedChunks: 5, maxPerClient: 2, clientKey: (r) => r.headers.get('X-Test-Address') ?? undefined });
  const stalled = await relay.handler(new Request(RELAY, { headers: { 'X-Test-Address': '10.0.0.1' } }));
  const reading = reader(await relay.handler(new Request(RELAY, { headers: { 'X-Test-Address': '10.0.0.1' } })));
  assert.equal((await relay.handler(new Request(RELAY, { headers: { 'X-Test-Address': '10.0.0.1' } }))).status, 429);
  const other = await relay.handler(new Request(RELAY, { headers: { 'X-Test-Address': '10.0.0.2' } }));
  assert.equal(other.status, 200);
  await other.body?.cancel();
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  for (let i = 1; i <= 20; i++) {
    upstreamEvent(transport, `1.${i}`);
    await delay(3);
  }
  await waitFor(() => reading.events.length === 20);
  assert.equal(relay.connections, 1, 'the stalled one is gone, the reading one stays');
  await assert.rejects(stalled.text(), /too slow/);
  reading.stop();
  relay.close();
});

test('a refused upstream ends the browser streams with an error event, answers 503, and is tried again later', async () => {
  const transport = new FakeTransport();
  const relay = createEventRelay({ transport, audience: 'public', upstreamRetryMs: 80, upstream: { backoff: { baseDelayMs: 1, maxDelayMs: 5 } } });
  const browser = reader(await relay.handler(new Request(RELAY)));
  await waitFor(() => transport.connections.length === 1);
  transport.last.queue.fail(new RealtimeError('FORBIDDEN', 'bad key', { status: 403 }));
  await waitFor(() => browser.events.length === 1);
  assert.equal(browser.events[0]?.event, 'error');
  assert.deepEqual(JSON.parse(browser.events[0]?.data ?? '{}'), { code: 'FORBIDDEN' });
  assert.equal(relay.connections, 0);
  const refused = await relay.handler(new Request(RELAY));
  assert.equal(refused.status, 503);
  assert.ok(Number(refused.headers.get('Retry-After')) >= 1);
  await delay(100);
  assert.equal(transport.connections.length, 1, 'no retry before upstreamRetryMs');
  const again = await relay.handler(new Request(RELAY));
  assert.equal(again.status, 200);
  await waitFor(() => transport.connections.length === 2, 1000, 'the upstream is tried again');
  await again.body?.cancel();
  relay.close();
});

test('without authorize the relay warns at start, unless audience is public', () => {
  const warnings: string[] = [];
  createEventRelay({ transport: new FakeTransport(), warn: (m) => warnings.push(m) }).close();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? '', /authorize/);
  createEventRelay({ transport: new FakeTransport(), audience: 'public', warn: (m) => warnings.push(m) }).close();
  createEventRelay({ transport: new FakeTransport(), authorize: () => true, warn: (m) => warnings.push(m) }).close();
  assert.equal(warnings.length, 1);
});
