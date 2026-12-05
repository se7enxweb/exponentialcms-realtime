import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeError, createRealtime, type InvalidationBatch, type RealtimeEvent, type RealtimeStatus } from '../src/index.js';
import { FakeTransport, FakeVisibility, delay, waitFor } from './helpers.js';

const quick = { backoff: { baseDelayMs: 1, maxDelayMs: 5 }, lingerMs: 10, batchMs: 5, visibility: null, autoConnect: true, minReconnectDelayMs: 1, random: () => 1 } as const;

test('connects with the first registration, not before, and invalidates exactly the matching queries once per batch', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ transport, ...quick });
  await delay(10);
  assert.equal(transport.connections.length, 0);
  assert.equal(realtime.status, 'idle');

  const calls: string[] = [];
  realtime.register({ tags: ['ez-all', 'c312', 'l868'], invalidate: () => calls.push('article') });
  realtime.register({ tags: ['ez-all', 'c5'], invalidate: () => calls.push('other') });
  await waitFor(() => transport.connections.length === 1, 1000, 'a connection');
  assert.equal(realtime.status, 'connecting');
  transport.last.open();
  await waitFor(() => realtime.status === 'open');

  transport.last.event({ id: '1.1', tags: ['c312', 'dq'] });
  transport.last.event({ id: '1.2', tags: ['l868'] });
  await waitFor(() => calls.length > 0);
  await delay(20);
  assert.deepEqual(calls, ['article']);
  assert.equal(realtime.lastEventId, '1.2');
  realtime.close();
  assert.equal(realtime.status, 'closed');
});

test('a normal end reconnects at once and resumes from the last position; positions without events count', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ transport, ...quick });
  realtime.onEvent(() => undefined);
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  transport.last.event({ id: '2.10', tags: ['c1'] });
  await waitFor(() => realtime.lastEventId === '2.10');
  transport.last.options.onPosition('2.50');
  transport.last.queue.end();
  await waitFor(() => transport.connections.length === 2, 1000, 'the reconnect');
  assert.equal(transport.last.options.lastEventId, '2.50');
  realtime.close();
});

test('errors: retryable ones back off and try again, a refusal stops with status failed until connect()', async () => {
  const transport = new FakeTransport();
  const statuses: RealtimeStatus[] = [];
  const errors: unknown[] = [];
  const realtime = createRealtime({ transport, ...quick, onError: (e) => errors.push(e) });
  realtime.onStatus((s) => statuses.push(s));
  realtime.register({ tags: ['c1'], invalidate: () => undefined });
  await waitFor(() => transport.connections.length === 1);
  transport.last.queue.fail(new RealtimeError('SUBSCRIPTION_LIMIT', 'too many', { status: 429, retryable: true, retryAfterMs: 20 }));
  const failedAt = Date.now();
  await waitFor(() => transport.connections.length === 2);
  assert.ok(Date.now() - failedAt >= 15, 'waited for Retry-After');
  assert.ok(errors[0] instanceof RealtimeError);
  transport.last.queue.fail(new RealtimeError('FORBIDDEN', 'Sign in to subscribe', { status: 403 }));
  await waitFor(() => realtime.status === 'failed');
  assert.equal(realtime.error?.code, 'FORBIDDEN');
  await delay(30);
  assert.equal(transport.connections.length, 2, 'no retry after a refusal');
  realtime.register({ tags: ['c2'], invalidate: () => undefined });
  await delay(20);
  assert.equal(transport.connections.length, 2, 'a new registration does not retry a refusal either');
  realtime.connect();
  await waitFor(() => transport.connections.length === 3);
  assert.ok(statuses.includes('reconnecting'));
  realtime.close();
});

test('a reconnect that cannot resume is a gap: every query is invalidated once', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ transport, ...quick });
  const calls: string[] = [];
  const batches: InvalidationBatch<RealtimeEvent>[] = [];
  realtime.register({ tags: ['c1'], invalidate: () => calls.push('a') });
  realtime.register({ tags: [], invalidate: () => calls.push('b') });
  realtime.onInvalidate((batch) => batches.push(batch));
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  await delay(20);
  assert.deepEqual(calls, [], 'the first connection is no gap');
  transport.last.queue.fail(new RealtimeError('WS_CLOSED', 'dropped', { retryable: true, phase: 'stream' }));
  await waitFor(() => transport.connections.length === 2);
  assert.equal(transport.last.options.lastEventId, undefined);
  transport.last.open();
  await waitFor(() => calls.length === 2);
  assert.deepEqual(calls.sort(), ['a', 'b']);
  assert.equal(batches[0]?.reason, 'gap');
  assert.equal(batches[0]?.all, true);
  realtime.close();
});

test('onGap: ignore leaves queries alone; invalidateOnFirstConnect makes the first connection a gap; a reset always invalidates', async () => {
  const transport = new FakeTransport();
  const calls: string[] = [];
  const realtime = createRealtime({ transport, ...quick, onGap: 'ignore', invalidateOnFirstConnect: true });
  realtime.register({ tags: ['c1'], invalidate: () => calls.push('a') });
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  await delay(20);
  assert.deepEqual(calls, []);
  transport.last.queue.push({ type: 'reset', reason: 'journal-rotated' });
  await waitFor(() => calls.length === 1);
  realtime.close();

  const first = new FakeTransport();
  const again: string[] = [];
  const eager = createRealtime({ transport: first, ...quick, invalidateOnFirstConnect: true });
  eager.register({ tags: ['c1'], invalidate: () => again.push('a') });
  await waitFor(() => first.connections.length === 1);
  first.last.open();
  await waitFor(() => again.length === 1);
  eager.close();
});

test('the connection closes a while after the last listener left, and opens again with the next one', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ transport, ...quick, lingerMs: 30 });
  const registration = realtime.register({ tags: ['c1'], invalidate: () => undefined });
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  registration.unregister();
  registration.unregister();
  const again = realtime.register({ tags: ['c2'], invalidate: () => undefined });
  await delay(50);
  assert.equal(realtime.status, 'open', 'a listener came back within the linger time');
  again.unregister();
  await waitFor(() => realtime.status === 'idle');
  assert.equal(transport.connections[0]?.options.signal.aborted, true);
  const stop = realtime.onEvent(() => undefined);
  await waitFor(() => transport.connections.length === 2);
  stop();
  realtime.close();
});

test('autoConnect false waits for connect(); disconnect() keeps the position for the next connect()', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ transport, ...quick, autoConnect: false, lastEventId: '1.5' });
  realtime.register({ tags: ['c1'], invalidate: () => undefined });
  await delay(20);
  assert.equal(transport.connections.length, 0);
  realtime.connect();
  await waitFor(() => transport.connections.length === 1);
  assert.equal(transport.last.options.lastEventId, '1.5');
  transport.last.open();
  transport.last.event({ id: '1.9', tags: ['c1'] });
  await waitFor(() => realtime.lastEventId === '1.9');
  realtime.disconnect();
  assert.equal(realtime.status, 'idle');
  realtime.connect();
  await waitFor(() => transport.connections.length === 2);
  assert.equal(transport.last.options.lastEventId, '1.9');
  realtime.close();
  realtime.connect();
  assert.equal(realtime.status, 'closed');
});

test('a hidden tab closes its connection after hiddenDisconnectMs and resumes when shown', async () => {
  const transport = new FakeTransport();
  const visibility = new FakeVisibility();
  const realtime = createRealtime({ transport, ...quick, visibility, hiddenDisconnectMs: 20 });
  realtime.register({ tags: ['c1'], invalidate: () => undefined });
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  transport.last.event({ id: '4.4', tags: ['c1'] });
  visibility.set('hidden');
  visibility.set('visible');
  visibility.set('hidden');
  await waitFor(() => realtime.status === 'paused');
  assert.equal(transport.last.options.signal.aborted, true);
  visibility.set('visible');
  await waitFor(() => transport.connections.length === 2);
  assert.equal(transport.last.options.lastEventId, '4.4');
  realtime.close();
});

test('manual invalidation, listeners that throw, and devtools reports', async () => {
  const transport = new FakeTransport();
  const notes: { type: string; message: string }[] = [];
  const errors: unknown[] = [];
  const realtime = createRealtime({ transport, ...quick, devtools: { addEvent: (e) => notes.push(e) }, onError: (e) => errors.push(e) });
  const calls: string[] = [];
  realtime.register({ tags: ['c1'], invalidate: () => calls.push('c1') });
  realtime.register({ tags: ['c2'], invalidate: () => calls.push('c2') });
  realtime.onEvent(() => {
    throw new Error('listener');
  });
  realtime.invalidate(['c2']);
  await waitFor(() => calls.length === 1);
  assert.deepEqual(calls, ['c2']);
  realtime.invalidateAll();
  await waitFor(() => calls.length === 3);
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  transport.last.event({ id: '1.1', tags: ['c1'] });
  await waitFor(() => errors.length === 1);
  assert.ok(notes.some((n) => n.type === 'realtime.status' && n.message === 'fake: open'));
  assert.ok(notes.some((n) => n.type === 'realtime.invalidate' && /manual: 1 query for c2/.test(n.message)));
  assert.equal(realtime.transportName, 'fake');
  realtime.close();
});

test('a short stream that ends normally waits minReconnectDelayMs; one that lasted stableAfterMs reconnects at once', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ ...quick, transport, minReconnectDelayMs: 80, stableAfterMs: 40 });
  realtime.onEvent(() => undefined);
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  transport.last.event({ id: '1.1', tags: ['c1'] });
  transport.last.queue.end();
  const ended = Date.now();
  await waitFor(() => transport.connections.length === 2);
  assert.ok(Date.now() - ended >= 70, 'an event alone does not make a stream stable');
  transport.last.open();
  await delay(50);
  transport.last.queue.end();
  const stableEnd = Date.now();
  await waitFor(() => transport.connections.length === 3);
  assert.ok(Date.now() - stableEnd < 60, 'a stream that lasted stableAfterMs reopens at once');
  realtime.close();
});

test('an event without an id forgets the position: the next reconnect is a gap', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ ...quick, transport, lastEventId: '5.5' });
  const calls: string[] = [];
  realtime.register({ tags: ['c9'], invalidate: () => calls.push('c9') });
  await waitFor(() => transport.connections.length === 1);
  assert.equal(transport.last.options.lastEventId, '5.5');
  transport.last.open();
  transport.last.event({ tags: ['c1'] });
  await waitFor(() => realtime.lastEventId === undefined);
  transport.last.queue.fail(new RealtimeError('WS_CLOSED', 'dropped', { retryable: true, phase: 'stream' }));
  await waitFor(() => transport.connections.length === 2);
  assert.equal(transport.last.options.lastEventId, undefined);
  transport.last.open();
  await waitFor(() => calls.length === 1, 1000, 'the gap');
  realtime.close();
});
