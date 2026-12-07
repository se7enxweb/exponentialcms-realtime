// Runtime cases of @exponentialcms/realtime: run by exponentialcms-ci's runtime matrix in Node.js, Bun, Deno and
// workerd against its echo server. They use the built package and nothing but each runtime's own fetch, Request,
// Response, ReadableStream, TextEncoder/TextDecoder, AbortSignal and timers.
/* global fetch, AbortController, ReadableStream, Response, Request, TextEncoder, TextDecoder, setTimeout */
import { createRealtime, sseTransport, buildSubscription } from '../../dist/esm/index.js';
import { createEventRelay } from '../../dist/esm/server.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, ms = 5000, what = 'the condition') {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > ms) throw new Error(`waited ${ms} ms for ${what}`);
    await sleep(10);
  }
}

async function subscribeLog(base) {
  const log = await (await fetch(`${base}/log`)).json();
  return log.filter((r) => r.path === '/api/graphql/subscribe').map((r) => r.lastEventId);
}

/** A graphql-sse `next` message of a content event. */
const next = (id, objectId) =>
  `id: ${id}\nevent: next\ndata: ${JSON.stringify({ data: { contentEvents: { event: 'publish', objectId, purgeTags: [`c${objectId}`] } } })}\n\n`;

/** A fetch that answers one event stream whose single chunk holds every message given (the runtime's own Response). */
const oneChunkFetch = (text) => async () =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        // the stream stays open, as a live subscription does
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );

const quick = { autoConnect: false, visibility: null, batchMs: 0, minReconnectDelayMs: 20, backoff: { baseDelayMs: 20, maxDelayMs: 40 } };

export default [
  {
    name: 'sseTransport: positions follow the stream across reconnects, resumed with Last-Event-ID, none skipped',
    async run({ base, assert }) {
      await fetch(`${base}/log/reset`, { method: 'POST' });
      const realtime = createRealtime({
        ...quick,
        transport: sseTransport({ url: `${base}/api/graphql/subscribe`, headers: { 'X-Echo-Every': '2', 'X-Echo-Last': '5' } }),
      });
      try {
        realtime.connect();
        await until(async () => (await subscribeLog(base)).length >= 4, 5000, 'four connections');
        assert.equal(realtime.lastEventId, '5');
        assert.deepEqual((await subscribeLog(base)).slice(0, 4), [null, '2', '4', '5']);
      } finally {
        realtime.close();
      }
    },
  },
  {
    name: 'sseTransport: a subscription document and its variables go out as a JSON POST with Accept: text/event-stream',
    async run({ base, assert }) {
      const seen = [];
      const transport = sseTransport({
        url: `${base}/api/graphql/subscribe`,
        headers: () => ({ 'X-Echo-Every': '1', 'X-Echo-Last': '1' }),
        fetch: async (input, init) => {
          seen.push({ input: String(input), init });
          return fetch(input, init);
        },
      });
      const controller = new AbortController();
      const types = [];
      for await (const message of transport.connect({ ...buildSubscription({ subtreeId: 2 }), lastEventId: undefined, signal: controller.signal, onPosition: () => undefined })) {
        types.push(message.type);
      }
      assert.deepEqual(types, ['open']);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].init.method, 'POST');
      assert.equal(seen[0].init.headers.Accept, 'text/event-stream');
      const body = JSON.parse(seen[0].init.body);
      assert.match(body.query, /^subscription Realtime\(/);
      assert.equal(body.variables.subtreeId, 2);
    },
  },
  {
    name: 'sseTransport: the runtime\'s own fetch passed in the options is called as a plain function',
    async run({ base, assert }) {
      const transport = sseTransport({ url: `${base}/api/graphql/subscribe`, headers: { 'X-Echo-Every': '1', 'X-Echo-Last': '1' }, fetch });
      const positions = [];
      const types = [];
      for await (const message of transport.connect({ ...buildSubscription(), lastEventId: undefined, signal: new AbortController().signal, onPosition: (id) => positions.push(id) })) {
        types.push(message.type);
      }
      assert.deepEqual(types, ['open']);
      assert.equal(positions[positions.length - 1], '1');
    },
  },
  {
    name: 'backoff: a stream that ends at once is not reopened in a tight loop',
    async run({ base, assert }) {
      await fetch(`${base}/log/reset`, { method: 'POST' });
      // every connection after id 3 is answered with `complete` and ends at once
      const realtime = createRealtime({
        ...quick,
        minReconnectDelayMs: 100,
        lastEventId: '3',
        transport: sseTransport({ url: `${base}/api/graphql/subscribe`, headers: { 'X-Echo-Every': '10', 'X-Echo-Last': '3' } }),
      });
      try {
        realtime.connect();
        await sleep(650);
      } finally {
        realtime.close();
      }
      const connections = (await subscribeLog(base)).length;
      assert.ok(connections >= 2 && connections <= 8, `${connections} connections in 650 ms with at least 100 ms between them`);
    },
  },
  {
    name: 'close(): the open stream ends and no connection follows',
    async run({ base, assert }) {
      await fetch(`${base}/log/reset`, { method: 'POST' });
      const realtime = createRealtime({
        ...quick,
        transport: sseTransport({ url: `${base}/api/graphql/subscribe`, headers: { 'X-Echo-Every': '100', 'X-Echo-Last': '100000' } }),
      });
      realtime.connect();
      await until(() => realtime.lastEventId !== undefined && Number(realtime.lastEventId) >= 3, 5000, 'three positions');
      realtime.close();
      assert.equal(realtime.status, 'closed');
      const position = realtime.lastEventId;
      const connections = (await subscribeLog(base)).length;
      await sleep(300);
      assert.equal((await subscribeLog(base)).length, connections, 'a connection was opened after close()');
      assert.equal(realtime.lastEventId, position, 'the position moved after close()');
    },
  },
  {
    name: 'AbortSignal: a connection of the transport ends promptly when its signal fires',
    async run({ base, assert }) {
      const transport = sseTransport({ url: `${base}/api/graphql/subscribe`, headers: { 'X-Echo-Every': '100', 'X-Echo-Last': '100000' } });
      const controller = new AbortController();
      const positions = [];
      let abortedAt;
      let atAbort = 0;
      const consume = (async () => {
        try {
          for await (const message of transport.connect({
            ...buildSubscription(),
            lastEventId: undefined,
            signal: controller.signal,
            onPosition: (id) => {
              if (positions[positions.length - 1] !== id) positions.push(id);
              if (positions.length === 3 && abortedAt === undefined) {
                atAbort = positions.length;
                abortedAt = Date.now();
                controller.abort();
              }
            },
          })) {
            assert.equal(message.type, 'open');
          }
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        }
      })();
      await consume;
      assert.ok(abortedAt !== undefined, 'never aborted');
      assert.ok(Date.now() - abortedAt < 1000, 'the connection did not end in time');
      assert.equal(positions.length, atAbort, `positions after the abort: ${JSON.stringify(positions)}`);
    },
  },
  {
    name: 'AbortSignal: of several events in one chunk, none is yielded after the abort',
    async run({ assert }) {
      const transport = sseTransport({ url: 'https://www.example.com/api/graphql/subscribe', fetch: oneChunkFetch(next('1', 11) + next('2', 12) + next('3', 13)) });
      const controller = new AbortController();
      const kinds = [];
      try {
        for await (const message of transport.connect({ ...buildSubscription(), lastEventId: undefined, signal: controller.signal, onPosition: () => undefined })) {
          if (message.type !== 'event') continue;
          kinds.push(message.event.id);
          controller.abort();
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
      assert.deepEqual(kinds, ['1']);
    },
  },
  {
    name: 'createRealtime: events of a stream reach onEvent and invalidate exactly the registered tags',
    async run({ assert }) {
      const realtime = createRealtime({
        ...quick,
        transport: sseTransport({ url: 'https://www.example.com/api/graphql/subscribe', fetch: oneChunkFetch(next('1', 11) + next('2', 12)) }),
      });
      const events = [];
      const invalidated = [];
      realtime.onEvent((event) => events.push(event.kind + ':' + event.tags.join(',')));
      realtime.register({ tags: ['c12'], invalidate: () => invalidated.push('c12') });
      realtime.register({ tags: ['c99'], invalidate: () => invalidated.push('c99') });
      try {
        realtime.connect();
        await until(() => events.length === 2, 3000, 'two events');
        await until(() => invalidated.length > 0, 3000, 'an invalidation');
        await sleep(20);
      } finally {
        realtime.close();
      }
      assert.ok(events[0].startsWith('publish:') && events[0].split(':')[1].split(',').includes('c11'), `events: ${JSON.stringify(events)}`);
      assert.deepEqual(invalidated, ['c12']);
      assert.equal(realtime.lastEventId, '2');
    },
  },
  {
    name: 'relay (./server): a Web Request gets an event stream of projected events; Last-Event-ID replays the rest',
    async run({ assert }) {
      const upstream = {
        name: 'memory',
        async *connect({ signal }) {
          yield { type: 'open' };
          for (const [id, objectId] of [['1.1', 11], ['1.2', 12], ['1.3', 13]]) {
            yield { type: 'event', event: { id, kind: 'publish', tags: [`c${objectId}`], event: { event: 'publish', id, objectId, remoteId: 'secret-detail' } } };
          }
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        },
      };
      const relay = createEventRelay({ transport: upstream, audience: 'public', heartbeatMs: 50 });
      const read = async (response, count) => {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = '';
        while ((text.match(/event: next/g) ?? []).length < count) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
        await reader.cancel();
        return text
          .split('\n\n')
          .filter((block) => block.includes('event: next'))
          .map((block) => JSON.parse(block.split('\n').find((line) => line.startsWith('data: ')).slice(6)).data.contentEvents);
      };
      try {
        const first = await relay.handler(new Request('https://app.example.com/api/realtime'));
        assert.equal(first.status, 200);
        assert.match(first.headers.get('Content-Type'), /^text\/event-stream/);
        const events = await read(first, 3);
        assert.deepEqual(events, [
          { id: '1.1', event: 'publish', purgeTags: ['c11'] },
          { id: '1.2', event: 'publish', purgeTags: ['c12'] },
          { id: '1.3', event: 'publish', purgeTags: ['c13'] },
        ]);
        const resumed = await relay.handler(new Request('https://app.example.com/api/realtime', { headers: { 'Last-Event-ID': '1.1' } }));
        assert.deepEqual((await read(resumed, 2)).map((e) => e.id), ['1.2', '1.3']);
        const refused = await relay.handler(new Request('https://app.example.com/api/realtime', { method: 'DELETE' }));
        assert.equal(refused.status, 405);
      } finally {
        relay.close();
      }
    },
  },
];
