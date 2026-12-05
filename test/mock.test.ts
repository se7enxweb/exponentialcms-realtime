/** The SSE transport and the realtime connection against the mock's /api/graphql/subscribe. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, apiKey } from '@exponentialcms/client';
import { clientTransport, createRealtime, sseTransport, type RealtimeEvent } from '../src/index.js';
import { READ_KEY, SUBSCRIBE, delay, mock, waitFor } from './helpers.js';

const quick = { backoff: { baseDelayMs: 1, maxDelayMs: 20 }, lingerMs: 10, batchMs: 5, visibility: null, autoConnect: true, minReconnectDelayMs: 1 } as const;

// the mock's ContentEvent has no purgeTags yet: the tags come from the ids (tagsForEvent)
const subscription = { purgeTags: false } as const;

test('events of the mock invalidate the matching queries, with the tags of their ids', async () => {
  const server = mock();
  const transport = sseTransport({ url: SUBSCRIBE, fetch: server.fetch, headers: { Authorization: `Bearer ${READ_KEY}` } });
  const realtime = createRealtime({ transport, subscription, ...quick });
  const calls: string[] = [];
  const events: RealtimeEvent[] = [];
  realtime.register({ tags: ['ez-all', 'c900', 'l901'], invalidate: () => calls.push('article') });
  realtime.register({ tags: ['ez-all', 'pl2', 'c1'], invalidate: () => calls.push('home list') });
  realtime.register({ tags: ['ez-all', 'c77'], invalidate: () => calls.push('unrelated') });
  realtime.onEvent((event) => events.push(event));
  await waitFor(() => realtime.status === 'open', 3000, 'open');
  server.emitEvent({ event: 'publish', objectId: 900, nodeIds: [901], parentNodeIds: [2] });
  await waitFor(() => calls.length >= 2, 3000, 'invalidations');
  await delay(20);
  assert.deepEqual(calls.sort(), ['article', 'home list']);
  assert.equal(events[0]?.kind, 'publish');
  assert.ok(events[0]?.tags.includes('dq'));
  assert.equal(events[0]?.id, '1.1');
  assert.equal(realtime.lastEventId, '1.1');

  calls.length = 0;
  server.emitEvent({ event: 'clear', data: { scope: 'content' } });
  await waitFor(() => calls.length === 3, 3000, 'a cache clear invalidates everything');
  realtime.close();
});

test('the end of a stream (SubscriptionMaxDuration) reconnects with Last-Event-ID and misses nothing', async () => {
  const server = mock({ subscriptionMaxDuration: 0.15 });
  const transport = sseTransport({ url: SUBSCRIBE, fetch: server.fetch, headers: { Authorization: `Bearer ${READ_KEY}` } });
  const realtime = createRealtime({ transport, subscription, ...quick, stableAfterMs: 50 });
  const seen: string[] = [];
  realtime.onEvent((event) => seen.push(String(event.event.objectId)));
  await waitFor(() => realtime.status === 'open');
  server.emitEvent({ event: 'update', objectId: 1 });
  await waitFor(() => seen.length === 1);
  // wait for the end of the stream, then publish while the client is between two streams
  const before = server.requests.filter((r) => r.path.endsWith('/subscribe')).length;
  await waitFor(() => server.requests.filter((r) => r.path.endsWith('/subscribe')).length > before, 3000, 'the reconnect');
  server.emitEvent({ event: 'update', objectId: 2 });
  server.emitEvent({ event: 'update', objectId: 3 });
  await waitFor(() => seen.length === 3, 3000, 'the events after the reconnect');
  assert.deepEqual(seen, ['1', '2', '3']);
  const resumed = server.requests.filter((r) => r.path.endsWith('/subscribe')).slice(1);
  assert.ok(resumed.length > 0);
  assert.equal(resumed[0]?.headers['last-event-id'], '1.1');
  realtime.close();
});

test('a dropped connection resumes from the journal: events published while it was down arrive', async () => {
  const server = mock();
  const transport = sseTransport({ url: SUBSCRIBE, fetch: server.fetch, headers: { Authorization: `Bearer ${READ_KEY}` } });
  const realtime = createRealtime({ transport, subscription, ...quick, autoConnect: false });
  const seen: number[] = [];
  realtime.onEvent((event) => seen.push(Number(event.event.objectId)));
  realtime.connect();
  await waitFor(() => realtime.status === 'open');
  server.emitEvent({ event: 'publish', objectId: 10 });
  await waitFor(() => seen.length === 1);
  realtime.disconnect();
  server.emitEvent({ event: 'publish', objectId: 11 });
  server.emitEvent({ event: 'trash', objectId: 12 });
  realtime.connect();
  await waitFor(() => seen.length === 3, 3000, 'the replay');
  assert.deepEqual(seen, [10, 11, 12]);
  realtime.close();
});

test('refusals of the mock: anonymous is FORBIDDEN (fatal), the subscription limit is retried, a 502 is retried', async () => {
  const server = mock();
  const anonymous = createRealtime({ transport: sseTransport({ url: SUBSCRIBE, fetch: server.fetch }), subscription, ...quick });
  anonymous.onEvent(() => undefined);
  await waitFor(() => anonymous.status === 'failed');
  assert.equal(anonymous.error?.code, 'FORBIDDEN');
  assert.equal(anonymous.error?.status, 403);
  anonymous.close();

  const limited = mock({ maxSubscriptionsPerUser: 1, maxSubscriptionsPerAddress: 1 });
  const first = createRealtime({ transport: sseTransport({ url: SUBSCRIBE, fetch: limited.fetch, headers: { Authorization: `Bearer ${READ_KEY}` } }), subscription, ...quick });
  first.onEvent(() => undefined);
  await waitFor(() => first.status === 'open');
  const second = createRealtime({ transport: sseTransport({ url: SUBSCRIBE, fetch: limited.fetch, headers: { Authorization: `Bearer ${READ_KEY}` } }), subscription, ...quick });
  const reasons: string[] = [];
  second.onEvent(() => undefined);
  second.onStatus((s) => reasons.push(s));
  await waitFor(() => limited.requests.filter((r) => r.status === 429).length >= 2, 3000, 'two refusals by the limit');
  assert.notEqual(second.status, 'failed');
  first.close();
  await waitFor(() => second.status === 'open', 3000, 'the second opens once the first is gone');
  second.close();

  const flaky = mock();
  flaky.faults.serverError({ status: 502, endpoint: 'subscribe', times: 2 });
  const retried = createRealtime({ transport: sseTransport({ url: SUBSCRIBE, fetch: flaky.fetch, headers: { Authorization: `Bearer ${READ_KEY}` } }), subscription, ...quick });
  retried.onEvent(() => undefined);
  await waitFor(() => retried.status === 'open');
  retried.close();
});

test('a subscription the schema does not know (layout_publish without the layout editor) is a fatal refusal', async () => {
  const server = mock();
  const realtime = createRealtime({
    transport: sseTransport({ url: SUBSCRIBE, fetch: server.fetch, headers: { Authorization: `Bearer ${READ_KEY}` } }),
    subscription: { ...subscription, extraKinds: ['layout.publish'] },
    ...quick,
  });
  realtime.onEvent(() => undefined);
  await waitFor(() => realtime.status === 'failed');
  assert.equal(realtime.error?.status, 400);
  realtime.close();
});

test('clientTransport: the same over client.subscribe of @exponentialcms/client', async () => {
  const server = mock();
  const client = createClient({ url: 'https://www.example.com', fetch: server.fetch, auth: apiKey(READ_KEY), retry: { attempts: 2, baseDelayMs: 1, maxDelayMs: 5 } });
  const realtime = createRealtime({ transport: clientTransport(client), subscription, ...quick });
  const calls: string[] = [];
  realtime.register({ tags: ['c42'], invalidate: () => calls.push('c42') });
  await delay(50);
  server.emitEvent({ event: 'update', objectId: 42 });
  await waitFor(() => calls.length === 1, 3000, 'the invalidation');
  assert.equal(realtime.status, 'open');
  assert.equal(realtime.lastEventId, '1.1');
  realtime.close();

  const anonymous = createRealtime({ transport: clientTransport(createClient({ url: 'https://www.example.com', fetch: server.fetch, retry: false })), subscription, ...quick });
  anonymous.onEvent(() => undefined);
  await waitFor(() => anonymous.status === 'failed');
  assert.equal(anonymous.error?.status, 403);
  anonymous.close();
});
