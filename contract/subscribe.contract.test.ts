/**
 * Contract tests against a live Exponential site (read only): /api/graphql/subscribe answers either an event stream
 * or a refusal this package understands. Skipped unless EXPONENTIAL_CONTRACT_URL is set; EXPONENTIAL_CONTRACT_KEY (a
 * read-only key) makes the stream open.
 *
 *   EXPONENTIAL_CONTRACT_URL=https://www.example.com npm run test:contract
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRealtime, sseTransport } from '../src/index.js';

const url = process.env['EXPONENTIAL_CONTRACT_URL'];
const key = process.env['EXPONENTIAL_CONTRACT_KEY'];
const skip = url ? false : 'EXPONENTIAL_CONTRACT_URL is not set';

async function settle(realtime: ReturnType<typeof createRealtime>): Promise<void> {
  const until = Date.now() + 20_000;
  while (realtime.status !== 'open' && realtime.status !== 'failed' && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test('an anonymous subscription opens a stream, or is refused with FORBIDDEN or DISABLED', { skip }, async () => {
  const realtime = createRealtime({
    transport: sseTransport({ url: `${url ?? ''}/api/graphql/subscribe` }),
    visibility: null,
    autoConnect: true,
    backoff: { baseDelayMs: 500, maxDelayMs: 2000 },
  });
  realtime.onEvent(() => undefined);
  await settle(realtime);
  try {
    if (realtime.status === 'failed') {
      assert.ok(['FORBIDDEN', 'DISABLED'].includes(realtime.error?.code ?? ''), `refused with ${realtime.error?.code ?? '?'}: ${realtime.error?.message ?? ''}`);
      assert.ok(realtime.error?.status === 403 || realtime.error?.status === 404);
    } else {
      assert.equal(realtime.status, 'open');
    }
  } finally {
    realtime.close();
  }
});

test('with a read key the stream opens with the default subscription (purgeTags included)', { skip: skip || (key ? false : 'EXPONENTIAL_CONTRACT_KEY is not set') }, async () => {
  const realtime = createRealtime({
    transport: sseTransport({ url: `${url ?? ''}/api/graphql/subscribe`, headers: { Authorization: `Bearer ${key ?? ''}` } }),
    visibility: null,
    autoConnect: true,
  });
  realtime.onEvent(() => undefined);
  await settle(realtime);
  try {
    assert.equal(realtime.status, 'open', realtime.error ? `${realtime.error.code}: ${realtime.error.message}` : 'not open');
  } finally {
    realtime.close();
  }
});
