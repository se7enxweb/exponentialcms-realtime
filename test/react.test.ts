/** The React hooks on a react-dom root over happy-dom (effects run only with a client root). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useState, type ReactNode } from 'react';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRealtime, type Realtime } from '../src/index.js';
import { RealtimeProvider, useInvalidate, useRealtime, useRealtimeEvents, useRealtimeInvalidations, useRealtimeStatus } from '../src/react.js';
import { FakeTransport, delay, waitFor } from './helpers.js';

const quick = { batchMs: 5, lingerMs: 10, visibility: null, autoConnect: true, minReconnectDelayMs: 1, backoff: { baseDelayMs: 1, maxDelayMs: 5 } } as const;

async function createTestRoot(): Promise<{ render(node: ReactNode): void; unmount(): void }> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator');
  if (!GlobalRegistrator.isRegistered) {
    GlobalRegistrator.register();
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.createElement('div'));
  return { render: (node) => root.render(node), unmount: () => root.unmount() };
}

test('useInvalidate refetches with the latest callback when an event names the tags, and leaves on unmount', async () => {
  const transport = new FakeTransport();
  const realtime = createRealtime({ transport, ...quick });
  const refetched: string[] = [];
  const statuses: string[] = [];
  const kinds: string[] = [];
  const reasons: string[] = [];
  let setTags: (tags: string[] | undefined) => void = () => undefined;
  function Article(props: { label: string }): ReactNode {
    const [tags, set] = useState<string[] | undefined>(undefined);
    setTags = set;
    useInvalidate(tags, () => refetched.push(props.label));
    statuses.push(useRealtimeStatus());
    useRealtimeEvents((event) => kinds.push(event.kind));
    useRealtimeInvalidations((batch) => reasons.push(batch.reason));
    return null;
  }
  const tree = (label: string) => createElement(RealtimeProvider, { realtime }, createElement(Article, { label }));
  const root = await createTestRoot();
  await act(async () => root.render(tree('first')));
  await waitFor(() => transport.connections.length === 1);
  await act(async () => setTags(['ez-all', 'c58']));
  await act(async () => transport.last.open());
  await act(async () => waitFor(() => statuses.includes('open')));
  await act(async () => root.render(tree('second')));
  await act(async () => {
    transport.last.event({ id: '1.1', kind: 'update', tags: ['c58'] });
    await waitFor(() => refetched.length === 1);
  });
  assert.deepEqual(refetched, ['second'], 'the latest refetch is called');
  assert.deepEqual(kinds, ['update']);
  assert.deepEqual(reasons, ['event']);

  await act(async () => setTags(['ez-all', 'c61']));
  await act(async () => {
    transport.last.event({ id: '1.2', tags: ['c58'] });
    await delay(20);
  });
  assert.equal(refetched.length, 1, 'new tags replace the old ones');
  await act(async () => root.unmount());
  transport.last.event({ id: '1.3', tags: ['c61'] });
  await delay(20);
  assert.equal(refetched.length, 1, 'unmounted: no refetch');
  realtime.close();
});

test('useInvalidate with enabled false or an explicit connection; the hooks need a provider', async () => {
  const transport = new FakeTransport();
  const realtime: Realtime = createRealtime({ transport, ...quick });
  let calls = 0;
  function Preview(): ReactNode {
    useInvalidate(['c1'], () => calls++, { realtime, enabled: false });
    return null;
  }
  function Explicit(): ReactNode {
    useInvalidate(['c1'], () => calls++, { realtime });
    return null;
  }
  const root = await createTestRoot();
  await act(async () => root.render(createElement(Preview)));
  await delay(20);
  assert.equal(transport.connections.length, 0, 'disabled: nothing registered');
  await act(async () => root.render(createElement(Explicit)));
  await waitFor(() => transport.connections.length === 1);
  await act(async () => {
    transport.last.open();
    transport.last.event({ id: '1', tags: ['c1'] });
    await waitFor(() => calls === 1);
  });
  await act(async () => root.unmount());

  function Bare(): ReactNode {
    useRealtime();
    return null;
  }
  assert.throws(() => renderToStaticMarkup(createElement(Bare)), /RealtimeProvider/);
  function BareStatus(): ReactNode {
    useRealtimeStatus();
    return null;
  }
  assert.throws(() => renderToStaticMarkup(createElement(BareStatus)), /RealtimeProvider/);
  function WithProvider(): ReactNode {
    return createElement('b', null, useRealtime().transportName);
  }
  assert.equal(renderToStaticMarkup(createElement(RealtimeProvider, { realtime }, createElement(WithProvider))), '<b>fake</b>');
  realtime.close();
});
