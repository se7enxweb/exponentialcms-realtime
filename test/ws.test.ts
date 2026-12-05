/** The WebSocket transport against a fake graphql-transport-ws server, and the automatic choice of transport. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeError, autoTransport, buildSubscription, createRealtime, wsTransport, type RealtimeTransport, type TransportMessage, type WebSocketLike } from '../src/index.js';
import { FakeTransport, delay, waitFor } from './helpers.js';

type Listener = (event: never) => void;

/** A WebSocket whose server side the test plays: `server` sees what the client sent and answers. */
class FakeSocket implements WebSocketLike {
  static sockets: FakeSocket[] = [];
  static behavior: (socket: FakeSocket, message: Record<string, unknown>) => void = () => undefined;
  static onOpen: (socket: FakeSocket) => void = (socket) => socket.accept();
  readyState = 0;
  protocol = '';
  readonly sent: Record<string, unknown>[] = [];
  closedWith: { code: number; reason: string } | undefined;
  private listeners = new Map<string, Set<Listener>>();
  constructor(
    readonly url: string,
    readonly protocols?: string | string[],
  ) {
    FakeSocket.sockets.push(this);
    setTimeout(() => FakeSocket.onOpen(this), 1);
  }
  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }
  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      (listener as (event: unknown) => void)(event);
    }
  }
  accept(): void {
    this.readyState = 1;
    this.protocol = 'graphql-transport-ws';
    this.emit('open', {});
  }
  send(data: string): void {
    const message = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(message);
    FakeSocket.behavior(this, message);
  }
  reply(message: Record<string, unknown>): void {
    this.emit('message', { data: JSON.stringify(message) });
  }
  close(code = 1000, reason = ''): void {
    if (this.readyState >= 2) {
      return;
    }
    this.closedWith = { code, reason };
    this.readyState = 3;
    setTimeout(() => this.emit('close', { code, reason }), 0);
  }
  /** The server closes. */
  drop(code: number, reason = ''): void {
    this.readyState = 3;
    this.emit('close', { code, reason });
  }
}

/** The bridge's normal answers: ack on init, nothing on subscribe (the test sends next). */
function bridge(socket: FakeSocket, message: Record<string, unknown>): void {
  if (message['type'] === 'connection_init') {
    socket.reply({ type: 'connection_ack' });
  }
}

function reset(): void {
  FakeSocket.sockets = [];
  FakeSocket.behavior = bridge;
  FakeSocket.onOpen = (socket) => socket.accept();
}

const WS_URL = 'wss://www.example.com/api/graphql/subscribe';
const quick = { backoff: { baseDelayMs: 1, maxDelayMs: 5 }, lingerMs: 10, batchMs: 5, visibility: null, autoConnect: true, minReconnectDelayMs: 1 } as const;

async function collect(transport: RealtimeTransport, lastEventId?: string, until?: (messages: TransportMessage[]) => boolean): Promise<{ messages: TransportMessage[]; error: unknown; positions: string[] }> {
  const messages: TransportMessage[] = [];
  const positions: string[] = [];
  const controller = new AbortController();
  try {
    for await (const message of transport.connect({ ...buildSubscription(), lastEventId, signal: controller.signal, onPosition: (id) => positions.push(id) })) {
      messages.push(message);
      if (until?.(messages)) {
        controller.abort();
      }
    }
  } catch (error) {
    return { messages, error, positions };
  }
  return { messages, error: undefined, positions };
}

test('speaks graphql-transport-ws: init with the params, subscribe after the ack, next to events, pong to ping', async () => {
  reset();
  FakeSocket.behavior = (socket, message) => {
    bridge(socket, message);
    if (message['type'] === 'subscribe') {
      socket.reply({ type: 'ping' });
      socket.reply({ id: '1', type: 'next', payload: { data: { contentEvents: { event: 'publish', objectId: 5, purgeTags: ['c5', 'dq'] } }, extensions: { lastEventId: '3.77' } } });
      socket.reply({ id: '2', type: 'next', payload: { data: { contentEvents: { event: 'publish', objectId: 6 } } } });
      socket.reply({ id: '1', type: 'next', payload: { data: { contentEvents: null }, extensions: { lastEventId: '3.90' } } });
      socket.reply({ id: '1', type: 'complete' });
    }
  };
  const transport = wsTransport({ url: WS_URL, WebSocket: FakeSocket, connectionParams: async () => ({ token: 'user-token', 'X-Siteaccess': 'site' }) });
  const { messages, error, positions } = await collect(transport, '3.10');
  assert.equal(error, undefined);
  assert.deepEqual(messages.map((m) => m.type), ['open', 'event']);
  const event = messages[1];
  assert.ok(event?.type === 'event');
  assert.equal(event.event.id, '3.77');
  assert.deepEqual(positions, ['3.90']);
  const socket = FakeSocket.sockets[0];
  assert.ok(socket);
  assert.equal(socket.url, WS_URL);
  assert.equal(socket.protocols, 'graphql-transport-ws');
  assert.deepEqual(socket.sent[0], { type: 'connection_init', payload: { token: 'user-token', 'X-Siteaccess': 'site' } });
  const subscribe = socket.sent[1] as { id: string; type: string; payload: { query: string; lastEventId: string } };
  assert.equal(subscribe.type, 'subscribe');
  assert.equal(subscribe.payload.lastEventId, '3.10');
  assert.match(subscribe.payload.query, /^subscription Realtime/);
  assert.deepEqual(socket.sent[2], { type: 'pong' });
});

test('close codes: 4401 and 4403 are fatal, a close before the ack is WS_UNAVAILABLE, a later one is retryable', async () => {
  reset();
  FakeSocket.behavior = (socket, message) => {
    if (message['type'] === 'connection_init') socket.drop(4403, 'Forbidden');
  };
  const forbidden = (await collect(wsTransport({ url: WS_URL, WebSocket: FakeSocket }))).error;
  assert.ok(forbidden instanceof RealtimeError && forbidden.code === 'FORBIDDEN' && !forbidden.retryable);

  reset();
  FakeSocket.behavior = (socket, message) => {
    if (message['type'] === 'connection_init') socket.drop(4401, 'Unauthorized');
  };
  const unauthorized = (await collect(wsTransport({ url: WS_URL, WebSocket: FakeSocket }))).error;
  assert.ok(unauthorized instanceof RealtimeError && unauthorized.code === 'UNAUTHORIZED');

  reset();
  FakeSocket.onOpen = (socket) => socket.drop(1006);
  const refused = (await collect(wsTransport({ url: WS_URL, WebSocket: FakeSocket }))).error;
  assert.ok(refused instanceof RealtimeError && refused.code === 'WS_UNAVAILABLE' && refused.retryable && refused.phase === 'connect');

  reset();
  FakeSocket.behavior = (socket, message) => {
    bridge(socket, message);
    if (message['type'] === 'subscribe') setTimeout(() => socket.drop(1001), 2);
  };
  const dropped = await collect(wsTransport({ url: WS_URL, WebSocket: FakeSocket }));
  assert.deepEqual(dropped.messages.map((m) => m.type), ['open']);
  assert.ok(dropped.error instanceof RealtimeError && dropped.error.code === 'WS_CLOSED' && dropped.error.retryable && dropped.error.phase === 'stream');
});

test('an error message for the subscription is a refusal; no ack in time is retryable; abort completes and closes', async () => {
  reset();
  FakeSocket.behavior = (socket, message) => {
    bridge(socket, message);
    if (message['type'] === 'subscribe') socket.reply({ id: '1', type: 'error', payload: [{ message: 'Value "layout_publish" does not exist', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }] });
  };
  const invalid = (await collect(wsTransport({ url: WS_URL, WebSocket: FakeSocket }))).error;
  assert.ok(invalid instanceof RealtimeError && invalid.code === 'GRAPHQL_VALIDATION_FAILED' && !invalid.retryable);

  reset();
  FakeSocket.behavior = () => undefined;
  const silent = (await collect(wsTransport({ url: WS_URL, WebSocket: FakeSocket, ackTimeoutMs: 20 }))).error;
  assert.ok(silent instanceof RealtimeError && silent.code === 'ACK_TIMEOUT' && silent.retryable);
  assert.equal(FakeSocket.sockets[0]?.closedWith?.code, 4408);

  reset();
  const aborted = await collect(wsTransport({ url: WS_URL, WebSocket: FakeSocket }), undefined, (messages) => messages.length === 1);
  assert.equal(aborted.error, undefined);
  const socket = FakeSocket.sockets[0];
  assert.deepEqual(socket?.sent.map((m) => m['type']), ['connection_init', 'subscribe', 'complete']);
  assert.equal(socket?.closedWith?.code, 1000);

  assert.throws(() => wsTransport({ url: 'ws://www.example.com/api/graphql/subscribe' }), RealtimeError);
  assert.doesNotThrow(() => wsTransport({ url: 'https://www.example.com/api/graphql/subscribe' }));
});

test('over the WebSocket without ids every reconnect is a gap; with ids it resumes', async () => {
  reset();
  const realtime = createRealtime({ transport: wsTransport({ url: WS_URL, WebSocket: FakeSocket }), ...quick });
  const calls: string[] = [];
  realtime.register({ tags: ['c1'], invalidate: () => calls.push('c1') });
  await waitFor(() => realtime.status === 'open');
  FakeSocket.sockets[0]?.drop(1006);
  await waitFor(() => FakeSocket.sockets.length === 2 && realtime.status === 'open');
  await waitFor(() => calls.length === 1, 1000, 'the gap');
  realtime.close();

  reset();
  FakeSocket.behavior = (socket, message) => {
    bridge(socket, message);
    if (message['type'] === 'subscribe' && FakeSocket.sockets.length === 1) {
      socket.reply({ id: '1', type: 'next', payload: { data: { contentEvents: { event: 'update', objectId: 1 } }, extensions: { lastEventId: '7.70' } } });
    }
  };
  const resuming = createRealtime({ transport: wsTransport({ url: WS_URL, WebSocket: FakeSocket }), ...quick });
  const seen: string[] = [];
  resuming.register({ tags: ['c9'], invalidate: () => seen.push('gap') });
  await waitFor(() => resuming.lastEventId === '7.70');
  FakeSocket.sockets[0]?.drop(1006);
  await waitFor(() => FakeSocket.sockets.length === 2 && resuming.status === 'open');
  const subscribe = FakeSocket.sockets[1]?.sent.find((m) => m['type'] === 'subscribe') as { payload: { lastEventId?: string } } | undefined;
  assert.equal(subscribe?.payload.lastEventId, '7.70');
  await delay(20);
  assert.deepEqual(seen, [], 'a resumed reconnect is no gap');
  resuming.close();
});

test('autoTransport: the WebSocket when acknowledged, SSE for good when the upgrade fails', async () => {
  reset();
  const sse = new FakeTransport();
  const auto = autoTransport({ ws: { url: WS_URL, WebSocket: FakeSocket }, sse });
  assert.equal(auto.name, 'ws');
  const first = await collect(auto, undefined, (m) => m.length === 1);
  assert.deepEqual(first.messages.map((m) => m.type), ['open']);
  assert.equal(auto.name, 'ws');

  reset();
  FakeSocket.onOpen = (socket) => socket.drop(1006);
  const fallback = autoTransport({ ws: { url: WS_URL, WebSocket: FakeSocket }, sse });
  const controller = new AbortController();
  const iterator = fallback.connect({ ...buildSubscription(), lastEventId: undefined, signal: controller.signal, onPosition: () => undefined })[Symbol.asyncIterator]();
  const pending = iterator.next();
  await waitFor(() => sse.connections.length === 1, 1000, 'the SSE connection');
  sse.last.open();
  assert.deepEqual((await pending).value, { type: 'open' });
  assert.equal(fallback.name, 'sse');
  controller.abort();
  await iterator.return?.();

  reset();
  FakeSocket.behavior = (socket, message) => {
    if (message['type'] === 'connection_init') socket.drop(4403, 'Forbidden');
  };
  const refused = await collect(autoTransport({ ws: { url: WS_URL, WebSocket: FakeSocket }, sse: new FakeTransport() }));
  assert.ok(refused.error instanceof RealtimeError && refused.error.code === 'FORBIDDEN', 'a refusal is no reason to fall back');
});

test('a stored position is used once; an event over a WebSocket without ids forgets it, so the next reconnect is a gap', async () => {
  reset();
  FakeSocket.behavior = (socket, message) => {
    bridge(socket, message);
    if (message['type'] === 'subscribe' && FakeSocket.sockets.length === 1) {
      socket.reply({ id: '1', type: 'next', payload: { data: { contentEvents: { event: 'update', objectId: 1 } } } });
    }
  };
  const realtime = createRealtime({ transport: wsTransport({ url: WS_URL, WebSocket: FakeSocket }), ...quick, lastEventId: '8.80' });
  const calls: string[] = [];
  realtime.register({ tags: ['c42'], invalidate: () => calls.push('gap') });
  await waitFor(() => FakeSocket.sockets.length === 1 && realtime.status === 'open');
  const first = FakeSocket.sockets[0]?.sent.find((m) => m['type'] === 'subscribe') as { payload: { lastEventId?: string } } | undefined;
  assert.equal(first?.payload.lastEventId, '8.80');
  await waitFor(() => realtime.lastEventId === undefined, 1000, 'the position is forgotten');
  FakeSocket.sockets[0]?.drop(1006);
  await waitFor(() => FakeSocket.sockets.length === 2 && realtime.status === 'open');
  const second = FakeSocket.sockets[1]?.sent.find((m) => m['type'] === 'subscribe') as { payload: { lastEventId?: string } } | undefined;
  assert.equal(second?.payload.lastEventId, undefined, 'no stale position is sent');
  await waitFor(() => calls.length === 1, 1000, 'the gap');
  realtime.close();
});
