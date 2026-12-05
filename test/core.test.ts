import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_TAG,
  DEFAULT_KINDS,
  RealtimeError,
  buildSubscription,
  cleanTags,
  createBatch,
  createInvalidationRegistry,
  eventFromPayload,
  isFatalRealtimeError,
  kindEnumName,
} from '../src/index.js';

test('cleanTags keeps cache tags only, once each', () => {
  assert.deepEqual(cleanTags(['c1', 'c1', '<b>', 'lay12', 'ez-all', 5, 'C1', 'p 2']), ['c1', 'lay12', 'ez-all']);
  assert.deepEqual(cleanTags(null), []);
});

test('a batch matches answers that share a tag; ez-all, a gap and a reset match everything', () => {
  const batch = createBatch(['c312', 'dq', '<script>'], 'event');
  assert.equal(batch.all, false);
  assert.deepEqual([...batch.tags], ['c312', 'dq']);
  assert.equal(batch.matches(['ez-all', 'c312']), true);
  assert.equal(batch.matches(['ez-all', 'c5']), false);
  assert.equal(batch.matches(undefined), false);
  assert.equal(createBatch([ALL_TAG], 'event').matches(['c5']), true);
  assert.equal(createBatch([], 'gap').matches([]), true);
  assert.equal(createBatch([], 'reset').all, true);
  assert.equal(createBatch([], 'manual').all, false);
});

test('the registry invalidates exactly the entries the batch names, each once', () => {
  const calls: string[] = [];
  const registry = createInvalidationRegistry();
  const article = registry.register({ tags: ['ez-all', 'c312', 'l868'], invalidate: () => calls.push('article') });
  registry.register({ tags: ['ez-all', 'c5', 'pl2'], invalidate: () => calls.push('menu') });
  registry.register({ tags: () => ['ez-all', 'dq'], invalidate: () => calls.push('search') });
  assert.equal(registry.size, 3);

  assert.equal(registry.invalidate(createBatch(['c312', 'l868', 'pl556'], 'event')), 1);
  assert.deepEqual(calls, ['article']);
  calls.length = 0;

  assert.equal(registry.invalidate(createBatch(['c312', 'dq'], 'event')), 2);
  assert.deepEqual(calls.sort(), ['article', 'search']);
  calls.length = 0;

  article.update(['ez-all', 'c999']);
  assert.equal(registry.invalidate(createBatch(['c312'], 'event')), 0);
  assert.equal(registry.invalidate(createBatch(['c999'], 'event')), 1);
  calls.length = 0;

  assert.equal(registry.invalidate(createBatch([], 'gap')), 3);
  article.unregister();
  article.update(['c1']); // after leaving: nothing
  assert.equal(registry.size, 2);
  assert.equal(registry.invalidate(createBatch(['c999', 'c1'], 'event')), 0);
});

test('an entry that throws does not keep the others from running', () => {
  const errors: unknown[] = [];
  const ran: string[] = [];
  const registry = createInvalidationRegistry((error) => errors.push(error));
  registry.register({ tags: ['c1'], invalidate: () => { throw new Error('boom'); } });
  registry.register({ tags: () => { throw new Error('tags'); }, invalidate: () => ran.push('never') });
  registry.register({ tags: ['c1'], invalidate: () => ran.push('second') });
  registry.invalidate(createBatch(['c1'], 'event'));
  assert.deepEqual(ran, ['second']);
  assert.equal(errors.length, 2);
});

test('buildSubscription sends every value as a variable and asks for purgeTags', () => {
  const plain = buildSubscription();
  assert.match(plain.document, /^subscription Realtime\(\$events: \[ContentEventKind!\]\) \{ contentEvents\(events: \$events\) \{ id event objectId .* purgeTags \} \}$/);
  assert.deepEqual(plain.variables, { events: [...DEFAULT_KINDS] });

  const filtered = buildSubscription({ kinds: ['publish'], extraKinds: ['layout.publish'], classes: ['article'], subtreeId: 60, purgeTags: false });
  assert.match(filtered.document, /\$classes: \[String!\]/);
  assert.match(filtered.document, /subtreeId: \$subtreeId/);
  assert.doesNotMatch(filtered.document, /purgeTags|article|60/);
  assert.deepEqual(filtered.variables, { events: ['publish', 'layout_publish'], classes: ['article'], subtreeId: 60 });

  assert.throws(() => buildSubscription({ subtreeId: 0 }), TypeError);
  assert.throws(() => buildSubscription({ kinds: ['publish) { x } #'] }), TypeError);
  assert.equal(kindEnumName('newsletter.subscription.confirmed'), 'newsletter_subscription_confirmed');
});

test('eventFromPayload takes the root field, the server tags and the tags of the ids', () => {
  const event = eventFromPayload({ data: { contentEvents: { event: 'publish', objectId: 312, nodeIds: [868], parentNodeIds: [556], purgeTags: ['c312', 'p2', 'bad tag'] } } }, '3.1045');
  assert.ok(event);
  assert.equal(event.id, '3.1045');
  assert.equal(event.kind, 'publish');
  assert.deepEqual(new Set(event.tags), new Set(['c312', 'p2', 'l868', 'pl556', 'l556', 'p556', 'dq']));

  const layout = eventFromPayload({ data: { contentEvents: { event: 'layout_publish', objectId: null, purgeTags: ['lay12'] } } }, undefined);
  assert.deepEqual(layout?.tags, ['lay12']);
  assert.deepEqual(eventFromPayload({ data: { contentEvents: { event: 'clear' } } }, undefined)?.tags, ['ez-all']);
  assert.equal(eventFromPayload({ data: { contentEvents: null } }, '1.1'), undefined);
  assert.equal(eventFromPayload({ errors: [] }, undefined), undefined);
  assert.equal(eventFromPayload('nope', undefined), undefined);
});

test('RealtimeError says whether trying again helps', () => {
  const refused = new RealtimeError('FORBIDDEN', 'no', { status: 403 });
  assert.equal(refused.retryable, false);
  assert.equal(refused.phase, 'connect');
  assert.equal(isFatalRealtimeError(refused), true);
  assert.equal(isFatalRealtimeError(new RealtimeError('NETWORK', 'x', { retryable: true })), false);
  assert.equal(isFatalRealtimeError(new Error('x')), false);
});
