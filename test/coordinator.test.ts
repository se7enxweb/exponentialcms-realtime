/** One connection per browser: leader election with fake Web Locks and with heartbeats over a fake BroadcastChannel. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeError, createRealtime, createTabCoordinator, type CoordinatorMessage } from '../src/index.js';
import { FakeTransport, delay, fakeBroadcast, fakeLocks, waitFor } from './helpers.js';

const quick = { backoff: { baseDelayMs: 1, maxDelayMs: 5 }, lingerMs: 10, batchMs: 5, visibility: null, autoConnect: true, minReconnectDelayMs: 1 } as const;

test('with Web Locks: one tab leads and connects, the others get its events and invalidate their own queries', async () => {
  const Channel = fakeBroadcast();
  const locks = fakeLocks();
  const tabs = [0, 1, 2].map((n) => {
    const transport = new FakeTransport();
    const calls: string[] = [];
    const realtime = createRealtime({ transport, ...quick, coordinator: createTabCoordinator({ BroadcastChannel: Channel, locks, id: `tab${n}` }) });
    realtime.register({ tags: ['c312'], invalidate: () => calls.push('c312') });
    return { transport, realtime, calls };
  });
  const [a, b, c] = tabs;
  assert.ok(a && b && c);
  await waitFor(() => a.transport.connections.length === 1, 1000, 'the leader connects');
  await delay(20);
  assert.equal(b.transport.connections.length, 0);
  assert.equal(c.transport.connections.length, 0);
  assert.equal(b.realtime.status, 'follower');

  a.transport.last.open();
  a.transport.last.event({ id: '5.50', tags: ['c312', 'dq'] });
  await waitFor(() => tabs.every((t) => t.calls.length === 1), 1000, 'every tab invalidates');
  assert.equal(b.realtime.lastEventId, '5.50');
  a.transport.last.options.onPosition('5.60');
  await waitFor(() => c.realtime.lastEventId === '5.60');

  // the leader closes: the next tab takes the lock and resumes where the leader stopped
  a.realtime.close();
  await waitFor(() => b.transport.connections.length === 1, 1000, 'the next leader connects');
  assert.equal(b.transport.last.options.lastEventId, '5.60');
  assert.equal(c.transport.connections.length, 0);
  b.transport.last.open();
  b.transport.last.queue.push({ type: 'reset', reason: 'journal-rotated' });
  await waitFor(() => c.calls.length === 2, 1000, 'the reset reaches the followers');
  b.realtime.close();
  c.realtime.close();
});

test('without locks: heartbeats choose one leader, a follower takes over when it stops', async () => {
  const Channel = fakeBroadcast();
  const leads: string[] = [];
  const make = (id: string) => {
    const coordinator = createTabCoordinator({ BroadcastChannel: Channel, locks: null, heartbeatMs: 15, id });
    const received: CoordinatorMessage[] = [];
    coordinator.start({ lead: () => leads.push(id), follow: () => undefined, message: (m) => received.push(m) });
    return { coordinator, received };
  };
  const first = make('b');
  await waitFor(() => first.coordinator.leading, 1000, 'the first tab leads');
  const second = make('c');
  await delay(100);
  assert.equal(second.coordinator.leading, false, 'a leader that answers keeps the lead');
  first.coordinator.publish({ type: 'position', id: '1.1' });
  second.coordinator.publish({ type: 'position', id: 'ignored: not the leader' });
  await waitFor(() => second.received.length === 1);
  assert.deepEqual(second.received[0], { type: 'position', id: '1.1' });
  assert.equal(first.received.length, 0);

  first.coordinator.stop();
  await waitFor(() => second.coordinator.leading, 1000, 'the follower takes over');
  assert.deepEqual(leads, ['b', 'c']);
  second.coordinator.stop();
});

test('without locks: two tabs that claim at once settle on the lower id', async () => {
  const Channel = fakeBroadcast(40);
  const leads: string[] = [];
  const follows: string[] = [];
  const make = (id: string) => {
    const coordinator = createTabCoordinator({ BroadcastChannel: Channel, locks: null, heartbeatMs: 15, id });
    coordinator.start({ lead: () => leads.push(id), follow: () => follows.push(id), message: () => undefined });
    return coordinator;
  };
  const y = make('y');
  const x = make('x');
  await waitFor(() => x.leading && !y.leading && leads.includes('x'), 1000, 'the lower id leads');
  await delay(60);
  assert.equal(x.leading, true);
  assert.equal(y.leading, false);
  x.stop();
  y.stop();
  y.stop();
});

test('a refusal stops every tab: the leader releases the lock and tells the followers, nobody retries', async () => {
  const Channel = fakeBroadcast();
  const locks = fakeLocks();
  const tabs = ['t0', 't1'].map((id) => {
    const transport = new FakeTransport();
    const realtime = createRealtime({ transport, ...quick, coordinator: createTabCoordinator({ BroadcastChannel: Channel, locks, id }) });
    realtime.register({ tags: ['c1'], invalidate: () => undefined });
    return { transport, realtime };
  });
  const [a, b] = tabs;
  assert.ok(a && b);
  await waitFor(() => a.transport.connections.length === 1);
  await waitFor(() => b.realtime.status === 'follower');
  a.transport.last.queue.fail(new RealtimeError('FORBIDDEN', 'Sign in to subscribe', { status: 403 }));
  await waitFor(() => a.realtime.status === 'failed' && b.realtime.status === 'failed', 1000, 'both failed');
  assert.equal(b.realtime.error?.code, 'FORBIDDEN');
  assert.equal(b.realtime.error?.status, 403);
  await delay(40);
  assert.equal(b.transport.connections.length, 0, 'the follower does not try the same');
  // the lock is free again: a tab that connects on purpose leads at once
  b.realtime.connect();
  await waitFor(() => b.transport.connections.length === 1, 1000, 'connect() after the refusal');
  a.realtime.close();
  b.realtime.close();
});

test('tabs with different subscriptions do not share a connection', async () => {
  const Channel = fakeBroadcast();
  const locks = fakeLocks();
  const news = new FakeTransport();
  const shop = new FakeTransport();
  const one = createRealtime({ transport: news, ...quick, subscription: { subtreeId: 60 }, coordinator: createTabCoordinator({ BroadcastChannel: Channel, locks, id: 'n' }) });
  const two = createRealtime({ transport: shop, ...quick, subscription: { subtreeId: 70 }, coordinator: createTabCoordinator({ BroadcastChannel: Channel, locks, id: 's' }) });
  one.onEvent(() => undefined);
  two.onEvent(() => undefined);
  await waitFor(() => news.connections.length === 1 && shop.connections.length === 1, 1000, 'each leads its own');
  one.close();
  two.close();
});
