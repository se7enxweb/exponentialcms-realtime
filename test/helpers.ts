/** Fakes and small helpers of the tests. */
import { createMockServer, type MockServer, type MockServerOptions } from '@exponentialcms/mock';
import type { ConnectOptions, RealtimeEvent, RealtimeTransport, TransportMessage } from '../src/index.js';

export const BASE = 'https://www.example.com';
export const SUBSCRIBE = `${BASE}/api/graphql/subscribe`;
export const READ_KEY = 'expk_read_realtime';

export function mock(options: MockServerOptions = {}): MockServer {
  return createMockServer({ keys: [{ key: READ_KEY, scopes: ['graphql:read'] }], heartbeatSeconds: 0, ...options });
}

export async function waitFor(condition: () => boolean, timeoutMs = 3000, what = 'condition'): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > until) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A queue a test pushes into and a generator pulls from. */
export class Queue<T> {
  private items: T[] = [];
  private wake: (() => void) | undefined;
  private done = false;
  private error: unknown;
  private failed = false;
  push(item: T): void {
    this.items.push(item);
    this.notify();
  }
  end(): void {
    this.done = true;
    this.notify();
  }
  fail(error: unknown): void {
    this.failed = true;
    this.error = error;
    this.notify();
  }
  private notify(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
  async *drain(signal: AbortSignal): AsyncGenerator<T, void, undefined> {
    const onAbort = (): void => this.notify();
    signal.addEventListener('abort', onAbort);
    try {
      for (;;) {
        if (signal.aborted) {
          return;
        }
        const item = this.items.shift();
        if (item !== undefined) {
          yield item;
          continue;
        }
        if (this.failed) {
          throw this.error;
        }
        if (this.done) {
          return;
        }
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

export interface FakeConnection {
  options: ConnectOptions;
  queue: Queue<TransportMessage>;
  open(): void;
  event(event: Partial<RealtimeEvent> & { tags: string[] }): void;
}

/** A transport the test drives: every connect() is a connection the test opens, feeds and ends. */
export class FakeTransport implements RealtimeTransport {
  readonly name = 'fake';
  readonly connections: FakeConnection[] = [];
  connect(options: ConnectOptions): AsyncIterable<TransportMessage> {
    const queue = new Queue<TransportMessage>();
    this.connections.push({
      options,
      queue,
      open: () => queue.push({ type: 'open' }),
      event: (event) => queue.push({ type: 'event', event: { id: undefined, kind: 'publish', event: { event: event.kind ?? 'publish' }, ...event } }),
    });
    return queue.drain(options.signal);
  }
  get last(): FakeConnection {
    const connection = this.connections[this.connections.length - 1];
    if (!connection) {
      throw new Error('no connection yet');
    }
    return connection;
  }
}

/** A BroadcastChannel bus in memory: every channel of a name gets what the others post. */
export function fakeBroadcast(latencyMs = 0): new (name: string) => { postMessage(message: unknown): void; close(): void; onmessage: ((event: { data: unknown }) => void) | null } {
  const channels = new Map<string, Set<{ onmessage: ((event: { data: unknown }) => void) | null }>>();
  return class FakeChannel {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    private readonly name: string;
    private closed = false;
    constructor(name: string) {
      this.name = name;
      let set = channels.get(name);
      if (!set) {
        set = new Set();
        channels.set(name, set);
      }
      set.add(this);
    }
    postMessage(message: unknown): void {
      if (this.closed) {
        throw new Error('closed');
      }
      const copy = structuredClone(message);
      for (const other of channels.get(this.name) ?? []) {
        if (other !== this) {
          const deliver = (): void => other.onmessage?.({ data: copy });
          if (latencyMs > 0) setTimeout(deliver, latencyMs);
          else queueMicrotask(deliver);
        }
      }
    }
    close(): void {
      this.closed = true;
      channels.get(this.name)?.delete(this);
    }
  };
}

/** Web Locks in memory: one holder per name, the waiting requests in order, abortable. */
export function fakeLocks(): { request(name: string, options: { mode?: 'exclusive'; signal?: AbortSignal }, callback: () => Promise<void>): Promise<unknown> } {
  const held = new Set<string>();
  const waiting = new Map<string, { run: () => void; signal: AbortSignal | undefined; reject: (e: unknown) => void }[]>();
  const next = (name: string): void => {
    const list = waiting.get(name) ?? [];
    while (list.length > 0) {
      const head = list.shift();
      if (head && !head.signal?.aborted) {
        head.run();
        return;
      }
    }
  };
  return {
    request(name, options, callback) {
      return new Promise((resolve, reject) => {
        const run = (): void => {
          held.add(name);
          void callback().then(
            (value) => {
              held.delete(name);
              resolve(value);
              next(name);
            },
            (error: unknown) => {
              held.delete(name);
              reject(error);
              next(name);
            },
          );
        };
        if (!held.has(name)) {
          run();
          return;
        }
        const entry = { run, signal: options.signal, reject };
        const list = waiting.get(name) ?? [];
        list.push(entry);
        waiting.set(name, list);
        options.signal?.addEventListener('abort', () => {
          const index = list.indexOf(entry);
          if (index >= 0) {
            list.splice(index, 1);
            reject(new Error('aborted'));
          }
        });
      });
    },
  };
}

/** A visibility source the test flips. */
export class FakeVisibility {
  visibilityState: 'visible' | 'hidden' = 'visible';
  private listeners = new Set<() => void>();
  addEventListener(_type: 'visibilitychange', listener: () => void): void {
    this.listeners.add(listener);
  }
  removeEventListener(_type: 'visibilitychange', listener: () => void): void {
    this.listeners.delete(listener);
  }
  set(state: 'visible' | 'hidden'): void {
    this.visibilityState = state;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

/** A Response with an event stream of these chunks, sent one by one. */
export function streamResponse(chunks: string[], init: ResponseInit = {}, keepOpen = false): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await delay(1);
      const chunk = chunks[index++];
      if (chunk === undefined) {
        if (!keepOpen) {
          controller.close();
        }
        return;
      }
      controller.enqueue(encoder.encode(chunk));
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=UTF-8' }, ...init });
}
