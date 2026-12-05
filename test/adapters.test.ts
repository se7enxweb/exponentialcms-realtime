/** TanStack Query, SWR, Next.js, Nuxt and SvelteKit bindings, each with a fake of the framework's objects. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRealtime, type Realtime } from '../src/index.js';
import { bindRevalidateTag, refreshRouterOn } from '../src/next.js';
import { bindNuxtData } from '../src/nuxt.js';
import { DEPENDENCY_SCHEME, bindSvelteKit, dependencyKeys } from '../src/sveltekit.js';
import { bindSWR, type SWRCacheLike } from '../src/swr.js';
import { bindTanStackQuery, tanStackTagsOf, type TanStackQueryLike } from '../src/tanstack.js';
import { FakeTransport, delay, waitFor } from './helpers.js';

function setup(): { realtime: Realtime; transport: FakeTransport; ready: Promise<void> } {
  const transport = new FakeTransport();
  const realtime = createRealtime({ transport, batchMs: 5, lingerMs: 10, visibility: null, autoConnect: true, minReconnectDelayMs: 1, backoff: { baseDelayMs: 1, maxDelayMs: 5 } });
  const ready = (async () => {
    await waitFor(() => transport.connections.length === 1, 1000, 'a connection');
    transport.last.open();
    await waitFor(() => realtime.status === 'open');
  })();
  return { realtime, transport, ready };
}

test('TanStack Query: one invalidateQueries per batch, matching the tags of meta or of the data', async () => {
  const { realtime, transport, ready } = setup();
  const predicates: ((query: TanStackQueryLike) => boolean)[] = [];
  const refetchTypes: unknown[] = [];
  const stop = bindTanStackQuery(realtime, {
    invalidateQueries(filters) {
      predicates.push(filters.predicate);
      refetchTypes.push(filters.refetchType);
      return Promise.resolve();
    },
  }, { refetchType: 'all' });
  await ready;
  transport.last.event({ id: '1.1', tags: ['c312', 'dq'] });
  transport.last.event({ id: '1.2', tags: ['c313'] });
  await waitFor(() => predicates.length === 1);
  await delay(15);
  assert.equal(predicates.length, 1, 'one call for the batch');
  assert.equal(refetchTypes[0], 'all');
  const predicate = predicates[0];
  assert.ok(predicate);
  const byMeta: TanStackQueryLike = { queryKey: ['a'], meta: { cacheTags: ['ez-all', 'c312'] }, state: { data: undefined } };
  const byData: TanStackQueryLike = { queryKey: ['b'], state: { data: { data: {}, cacheTags: ['ez-all', 'c313'] } } };
  const other: TanStackQueryLike = { queryKey: ['c'], state: { data: { data: {}, cacheTags: ['ez-all', 'c5'] } } };
  const foreign: TanStackQueryLike = { queryKey: ['weather'], state: { data: { temperature: 3 } } };
  assert.deepEqual([byMeta, byData, other, foreign].map(predicate), [true, true, false, false]);

  realtime.invalidateAll();
  await waitFor(() => predicates.length === 2);
  assert.deepEqual([byMeta, other, foreign].map(predicates[1] ?? (() => false)), [true, true, false], 'everything of the site, nothing else');
  assert.deepEqual(tanStackTagsOf({ queryKey: [], meta: { cacheTags: [1] }, state: { data: null } }), undefined);
  stop();
  realtime.close();
});

test('SWR: one mutate per batch with the keys whose cached data names a tag', async () => {
  const { realtime, transport, ready } = setup();
  const arrayKey = ['article', 'news'];
  const store = new Map<string, { data?: unknown; _k?: unknown }>([
    ['news', { data: { data: {}, cacheTags: ['ez-all', 'c58'] } }],
    ['@"article","news",', { data: { data: {}, cacheTags: ['ez-all', 'c58', 'l60'] }, _k: arrayKey }],
    ['home', { data: { data: {}, cacheTags: ['ez-all', 'c1'] } }],
    ['weather', { data: { temperature: 3 } }],
  ]);
  const cache: SWRCacheLike = { keys: () => store.keys(), get: (key) => store.get(key) };
  const matchers: ((key: unknown) => boolean)[] = [];
  const stop = bindSWR(realtime, { cache, mutate: async (matcher) => { matchers.push(matcher); } });
  await ready;
  transport.last.event({ id: '1.1', tags: ['c58'] });
  await waitFor(() => matchers.length === 1);
  const matcher = matchers[0];
  assert.ok(matcher);
  assert.deepEqual(['news', arrayKey, '@"article","news",', 'home', 'weather'].map(matcher), [true, true, true, false, false]);
  transport.last.event({ id: '1.2', tags: ['c999'] });
  await delay(30);
  assert.equal(matchers.length, 1, 'no call when nothing matches');
  stop();
  realtime.close();
});

test('Next.js: router.refresh once per batch for the page tags; revalidateTag with the prefix, ez-all after a gap', async () => {
  const { realtime, transport, ready } = setup();
  let refreshes = 0;
  const registration = refreshRouterOn(realtime, { refresh: () => refreshes++ }, ['ez-all', 'c58', 'pl2']);
  const revalidated: string[] = [];
  const stop = bindRevalidateTag(realtime, { revalidateTag: (tag: string) => void revalidated.push(tag), prefix: 'site:', max: 3 });
  await ready;
  transport.last.event({ id: '1.1', tags: ['c58', 'dq'] });
  transport.last.event({ id: '1.2', tags: ['pl2'] });
  await waitFor(() => refreshes === 1 && revalidated.length === 3);
  await delay(15);
  assert.equal(refreshes, 1);
  assert.deepEqual(revalidated.sort(), ['site:c58', 'site:dq', 'site:pl2']);
  revalidated.length = 0;
  transport.last.event({ id: '1.3', tags: ['c1', 'c2', 'c3', 'c4'] });
  await waitFor(() => revalidated.length === 1);
  assert.deepEqual(revalidated, ['site:ez-all'], 'more than max tags become ez-all');
  revalidated.length = 0;
  transport.last.queue.push({ type: 'reset', reason: 'x' });
  await waitFor(() => revalidated.length === 1 && refreshes === 2);
  assert.deepEqual(revalidated, ['site:ez-all']);
  const errors: unknown[] = [];
  const failing = bindRevalidateTag(realtime, { revalidateTag: () => Promise.reject(new Error('cache down')), onError: (e) => errors.push(e) });
  realtime.invalidate(['c1']);
  await waitFor(() => errors.length === 1);
  failing();
  registration.unregister();
  stop();
  realtime.close();
});

test('Nuxt: refreshNuxtData once per batch with the keys whose tags were named', async () => {
  const { realtime, transport, ready } = setup();
  const calls: (string | string[] | undefined)[] = [];
  const nuxt = bindNuxtData(realtime, async (keys) => {
    calls.push(keys);
  });
  nuxt.track('news', ['ez-all', 'c58']);
  nuxt.track('article', ['ez-all', 'c61']);
  nuxt.track('home', undefined);
  nuxt.track('home', ['ez-all', 'c2']);
  assert.deepEqual(nuxt.keys, ['news', 'article', 'home']);
  await ready;
  transport.last.event({ id: '1.1', tags: ['c58'] });
  transport.last.event({ id: '1.2', tags: ['c61'] });
  await waitFor(() => calls.length === 1);
  await delay(15);
  assert.deepEqual(calls, [['news', 'article']]);
  nuxt.untrack('news');
  transport.last.event({ id: '1.3', tags: ['c58', 'c2'] });
  await waitFor(() => calls.length === 2);
  assert.deepEqual(calls[1], ['home']);
  nuxt.stop();
  assert.deepEqual(nuxt.keys, []);
  realtime.close();
});

test('SvelteKit: dependency keys for depends(), invalidate once per batch for the named tags', async () => {
  assert.deepEqual(dependencyKeys(['ez-all', 'c58', 'bad tag']), ['exponential:ez-all', 'exponential:c58']);
  assert.deepEqual(dependencyKeys(undefined), []);
  const { realtime, transport, ready } = setup();
  const predicates: ((url: URL) => boolean)[] = [];
  const stop = bindSvelteKit(realtime, async (fn) => {
    predicates.push(fn);
  });
  await ready;
  transport.last.event({ id: '1.1', tags: ['c58', 'dq'] });
  await waitFor(() => predicates.length === 1);
  const predicate = predicates[0];
  assert.ok(predicate);
  const urls = ['exponential:c58', 'exponential:dq', 'exponential:c1', 'https://www.example.com/c58'].map((u) => new URL(u));
  assert.equal(urls[0]?.protocol, DEPENDENCY_SCHEME);
  assert.deepEqual(urls.map(predicate), [true, true, false, false]);
  realtime.invalidateAll();
  await waitFor(() => predicates.length === 2);
  assert.deepEqual(urls.map(predicates[1] ?? (() => false)), [true, true, true, false]);
  stop();
  realtime.close();
});

test('Next.js 16: bindRevalidateTag passes the profile as the second argument', async () => {
  const { realtime, transport, ready } = setup();
  const calls: unknown[][] = [];
  const revalidateTag16 = (tag: string, profile: string | { expire?: number }): void => {
    calls.push([tag, profile]);
  };
  const stop = bindRevalidateTag(realtime, { revalidateTag: revalidateTag16, profile: 'max' });
  await ready;
  transport.last.event({ id: '1.1', tags: ['c58'] });
  await waitFor(() => calls.length === 1);
  assert.deepEqual(calls[0], ['c58', 'max']);
  stop();
  realtime.close();
});
