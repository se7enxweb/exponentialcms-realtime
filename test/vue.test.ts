/** The Vue composables, in effect scopes and a small app (no DOM needed). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSSRApp, defineComponent, effectScope, h, inject, nextTick, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { createRealtime } from '../src/index.js';
import { REALTIME_KEY, createRealtimePlugin, provideRealtime, useInvalidate, useRealtime, useRealtimeEvents, useRealtimeInvalidations, useRealtimeStatus } from '../src/vue.js';
import { FakeTransport, delay, waitFor } from './helpers.js';

const quick = { batchMs: 5, lingerMs: 10, visibility: null, autoConnect: true, minReconnectDelayMs: 1, backoff: { baseDelayMs: 1, maxDelayMs: 5 } } as const;

test('useInvalidate registers the tags of a ref, follows their changes and leaves with the scope', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ transport, ...quick });
  const tags = ref<string[] | undefined>(undefined);
  let refreshes = 0;
  const scope = effectScope();
  const status = scope.run(() => {
    useInvalidate(tags, () => refreshes++, { realtime });
    return useRealtimeStatus(realtime);
  });
  assert.ok(status);
  await delay(20);
  assert.equal(transport.connections.length, 0, 'no tags yet: nothing registered');
  tags.value = ['ez-all', 'c58'];
  await nextTick();
  await waitFor(() => transport.connections.length === 1);
  transport.last.open();
  await waitFor(() => status.value === 'open');
  transport.last.event({ id: '1.1', tags: ['c58'] });
  await waitFor(() => refreshes === 1);
  tags.value = ['ez-all', 'c61'];
  await nextTick();
  transport.last.event({ id: '1.2', tags: ['c58'] });
  await delay(20);
  assert.equal(refreshes, 1, 'the old tag no longer refreshes');
  transport.last.event({ id: '1.3', tags: ['c61'] });
  await waitFor(() => refreshes === 2);
  tags.value = undefined;
  await nextTick();
  transport.last.event({ id: '1.4', tags: ['c61'] });
  await delay(20);
  assert.equal(refreshes, 2, 'tags gone: unregistered');
  tags.value = ['c70'];
  await nextTick();
  scope.stop();
  transport.last.event({ id: '1.5', tags: ['c70'] });
  await delay(20);
  assert.equal(refreshes, 2, 'the scope ended');
  realtime.close();
});

test('server rendering: provide and the plugin give components the connection, and nothing registers or connects', async () => {
  const transport = new FakeTransport();
  // autoConnect: true on purpose, the worst case: still nothing may open during a server render
  const realtime = createRealtime({ transport, ...quick });
  const kinds: string[] = [];
  let injected: unknown;
  let status: unknown;
  const Child = defineComponent({
    setup() {
      injected = useRealtime();
      useInvalidate(['ez-all', 'c58'], () => kinds.push('refetch'));
      useRealtimeEvents((event) => kinds.push(event.kind));
      useRealtimeInvalidations((batch) => kinds.push(batch.reason));
      status = useRealtimeStatus().value;
      return () => h('span', 'live');
    },
  });
  const Parent = defineComponent({
    setup() {
      provideRealtime(realtime);
      return () => h(Child);
    },
  });
  for (let i = 0; i < 3; i++) {
    assert.equal(await renderToString(createSSRApp(Parent)), '<span>live</span>');
  }
  assert.equal(injected, realtime);
  assert.equal(status, 'idle');
  await delay(30);
  assert.equal(transport.connections.length, 0, 'no stream opened by a server render');
  assert.equal(realtime.status, 'idle');
  realtime.invalidateAll();
  await delay(20);
  assert.deepEqual(kinds, [], 'no listener left behind by the renders');

  let fromPlugin: unknown;
  const app = createSSRApp(defineComponent({ setup: () => { fromPlugin = useRealtime(); return () => h('i'); } }));
  app.use(createRealtimePlugin(realtime));
  await renderToString(app);
  assert.equal(fromPlugin, realtime);
  assert.equal(app.runWithContext(() => inject(REALTIME_KEY)), realtime);

  const bare = createSSRApp(defineComponent({ setup: () => { useRealtime(); return () => h('i'); } }));
  bare.config.warnHandler = () => undefined;
  await assert.rejects(renderToString(bare), /provideRealtime/);
  realtime.close();
});

test('createRealtime does not connect by itself where there is no document', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ transport, visibility: null, lingerMs: 10 });
  realtime.register({ tags: ['c1'], invalidate: () => undefined });
  realtime.onEvent(() => undefined);
  await delay(20);
  assert.equal(transport.connections.length, 0);
  realtime.connect();
  await waitFor(() => transport.connections.length === 1);
  realtime.close();
});
