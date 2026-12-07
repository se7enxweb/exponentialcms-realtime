# Guide: live pages with @exponentialcms/realtime

This guide sets up live updates for a front end of an Exponential site, framework by framework, and explains what
happens underneath: the connection, resuming, gaps, tabs, the relay, and what to check when nothing updates.

## 1. How it works

1. Every answer of the GraphQL API names the cache tags of what it shows (`X-Exponential-Cache-Tags`, in
   `ClientResult.cacheTags`): `ez-all` always, `c<object>`, `l<node>`, `pl<parent>`, `p<node>` of the path, `dq` for
   a search, `lay<id>` for a layout.
2. When content changes, the kernel writes an event to its journal: `publish`, `update`, `trash`, `delete`, `move`,
   `hide`, `reveal`, `mutation`, `clear`, and package kinds such as `layout.publish`. Each event carries `purgeTags`:
   the tags of the answers it made stale.
3. `@exponentialcms/realtime` keeps one subscription open to `/api/graphql/subscribe`, reads the events, and
   invalidates every registered query whose tags an event names. Several events within 16 ms invalidate a query once.

```ts
import { createRealtime, sseTransport } from '@exponentialcms/realtime';

export const realtime = createRealtime({
  transport: sseTransport({ url: 'https://www.example.com/api/graphql/subscribe' }),
});
```

Make one per app and share it. In a browser it connects with the first registration and closes five seconds after
the last one leaves (`lingerMs`). Where there is no `document` (server rendering, a Node process) it connects only
with `autoConnect: true` or `realtime.connect()`, so rendering a page on the server never opens a stream.

## 2. Who may subscribe

The kernel refuses anonymous subscriptions by default (`[GraphQLSettings] AnonymousSubscriptions=disabled`, answer
403 `FORBIDDEN`). Pick one:

- **Visitors subscribe directly**: set `AnonymousSubscriptions=enabled` on the site. Every event is checked against
  the Anonymous role's rights at the moment it happens. Watch `MaxSubscriptionsPerAddress` (10): visitors behind one
  company proxy share an address.
- **Signed-in users**: on the site's own origin, `credentials: 'include'` sends the session cookie; elsewhere pass
  the user's OAuth token from `@exponentialcms/auth` as a header (`headers: async () => ({ Authorization: ... })`).
  Never an API key in browser code.
- **A relay in your back end** (section 7): browsers connect to your app, your app holds the key and one connection.

A refusal stops the connection with status `failed` and `realtime.error.code` (`FORBIDDEN`, `DISABLED`,
`UNAUTHORIZED`). Call `realtime.connect()` to try again after fixing it.

## 3. Choosing a transport

| Transport | Use it when |
|---|---|
| `sseTransport({ url })` | always works: PHP-FPM, Velocity, proxies; headers possible (unlike EventSource) |
| `wsTransport({ url: 'wss://...' })` | the site runs on Velocity with `GraphQLWebSocketPaths[]=/api/graphql/subscribe` |
| `autoTransport({ ws, sse })` | you do not know: the WebSocket when the server acknowledges it, SSE for good otherwise |
| `clientTransport(client)` | on a server that already has a client with a key |

```ts
import { autoTransport, createRealtime } from '@exponentialcms/realtime';

const realtime = createRealtime({
  transport: autoTransport({
    ws: { url: 'wss://www.example.com/api/graphql/subscribe', connectionParams: async () => ({ token: await accessToken() }) },
    sse: { url: 'https://www.example.com/api/graphql/subscribe', headers: async () => ({ Authorization: `Bearer ${await accessToken()}` }) },
  }),
});
```

Velocity's WebSocket bridge does not yet put the journal position on its messages, so a dropped WebSocket cannot
resume: the connection treats it as a gap (section 5). SSE resumes exactly. Prefer SSE until the bridge sends
`extensions.lastEventId`; the WebSocket transport reads it as soon as it does.

## 4. What to subscribe to

```ts
import { createRealtime } from '@exponentialcms/realtime';

createRealtime({
  transport,
  subscription: {
    kinds: ['publish', 'update', 'trash', 'delete', 'move', 'hide', 'reveal', 'clear'], // default: these and mutation
    extraKinds: ['layout.publish'], // Exponential Layouts (needs LayoutEditor=enabled on the site)
    subtreeId: 60,                  // only content at or below node 60
    classes: ['article'],           // only articles
  },
});
```

A kind the site's schema does not know (`layout.publish` with the layout editor off) fails the subscription with
HTTP 400: the status becomes `failed`. Filters narrow what you get for interest; they are not a security measure (the
server already sends only what the subscriber may read).

## 5. Reconnecting, resuming, gaps

- The kernel ends every stream after `SubscriptionMaxDuration` (280 s) with its position; the connection opens again
  at once with `Last-Event-ID` and gets every event since.
- A stream that ended sooner than `stableAfterMs` (10 s) is opened again after at least `minReconnectDelayMs` (1 s).
- An event without a position (over a WebSocket today) forgets the stored one, so the next reconnect is a gap.
- A dropped connection waits with backoff (full jitter, 500 ms doubling up to 30 s; the server's `Retry-After` for
  429) and never gives up on network errors, 5xx or `SUBSCRIPTION_LIMIT`.
- The position is in `realtime.lastEventId`. Keep it across page loads to resume there:

  ```ts
  import { createRealtime } from '@exponentialcms/realtime';

  const realtime = createRealtime({ transport, lastEventId: sessionStorage.getItem('exp-position') ?? undefined });
  addEventListener('pagehide', () => { if (realtime.lastEventId) sessionStorage.setItem('exp-position', realtime.lastEventId); });
  ```

- **Gaps**: a reconnect without a position (before the first event, or a WebSocket) may have missed events. The
  default `onGap: 'invalidate-all'` refetches every registered query once; `'ignore'` does not. A relay or a future
  kernel sends `event: reset` when the position is too old; that always invalidates everything.
- **Hidden tabs** close their connection after `hiddenDisconnectMs` (60 s) and resume when shown, so a forgotten tab
  does not hold a PHP process all day.

## 6. One connection per browser

```ts
import { createRealtime, createTabCoordinator } from '@exponentialcms/realtime';

const realtime = createRealtime({ transport, coordinator: createTabCoordinator({ name: 'exponential-realtime:www.example.com' }) });
```

One tab (the leader) connects; the others get its events over a BroadcastChannel and invalidate their own queries.
With the Web Locks API the browser hands the lead to the next tab when the leader closes, and the new leader resumes
from the last position every tab has seen. Without Web Locks the tabs elect a leader by heartbeats. The status of a
follower tab is `follower`. With a coordinator, hidden tabs do not pause (another tab may be looking).

## 7. The relay for a back end for front end

```ts
import { apiKey, createClient } from '@exponentialcms/client';
import { clientTransport } from '@exponentialcms/realtime';
import { createEventRelay } from '@exponentialcms/realtime/server';

const client = createClient({ url: 'https://www.example.com', auth: apiKey(process.env['EXPONENTIAL_PUBLIC_KEY'] ?? '') });
export const relay = createEventRelay({
  transport: clientTransport(client),
  // a same-origin GET (what EventSource and this package send) carries no Origin header: use Sec-Fetch-Site,
  // which browsers set on every request, or your app's own session
  authorize: (request) => request.headers.get('Sec-Fetch-Site') === 'same-origin' || hasSession(request),
  clientKey: (request) => request.headers.get('CF-Connecting-IP') ?? undefined, // behind Cloudflare
});
export const GET = (request: Request) => relay.handler(request);
export const OPTIONS = GET; // only needed with cors
```

- Without `authorize` the relay warns at start; pass `audience: 'public'` when any visitor may listen (a public
  site: the tags say only that something changed).
- Browsers on another origin need `cors: { origin: ['https://shop.example.org'] }`: the relay answers the preflight
  and sets `Access-Control-Allow-Origin` for those origins only, and refuses other origins with 403.
- `maxPerClient` (10) limits the streams per client as `clientKey(request)` names it. A Web Request carries no socket
  address: take it from your platform, and trust a forwarded header only when your own proxy sets it.
- A browser that stops reading is dropped after `maxQueuedChunks` (256) queued messages; it resumes when it reads
  again.
- A refused upstream (a wrong or revoked key) ends the browser streams with `event: error` and answers 503 with
  Retry-After; it is tried again after `upstreamRetryMs` (30 s), not on every request.

- The upstream opens with the first browser and stays open; browsers get `{ id, event, purgeTags }` only.
- Browsers resume with `Last-Event-ID` from a buffer of the last 1000 events (positions compared as numbers, so a
  position between two buffered events resumes too); older ones get `event: reset`.
- `maxConnections` (1000) answers 503 past it; `maxDurationMs` (280 s) recycles browser streams.
- It needs a runtime that keeps a process alive (Node, a container, Velocity, a long-running edge worker). On
  serverless functions that end after each request, use webhooks instead (section 9).
- Give it a key with the Anonymous role's rights: every browser shares what the key may read.

Browser side:

```ts
import { createRealtime, sseTransport } from '@exponentialcms/realtime';

const realtime = createRealtime({ transport: sseTransport({ url: '/api/realtime', method: 'GET' }) });
```

## 8. Framework recipes

### React with `@exponentialcms/react`

```tsx
import { RealtimeProvider, useInvalidate, useRealtimeStatus } from '@exponentialcms/realtime/react';

function Article({ alias }: { alias: string }) {
  const { data, result, refetch } = useQuery(ArticleQuery, { alias });
  useInvalidate(result?.cacheTags, refetch);
  return <h1>{data?.node.name}</h1>;
}
function LiveDot() {
  return <span className={useRealtimeStatus() === 'open' ? 'live' : 'offline'} />;
}
```

`useInvalidate(tags, refetch, { enabled: false })` skips a preview. `useRealtimeEvents` and
`useRealtimeInvalidations` give you the raw events and batches.

### Vue with `@exponentialcms/vue`

```ts
import { createRealtimePlugin, useInvalidate, useRealtimeStatus } from '@exponentialcms/realtime/vue';

app.use(createRealtimePlugin(realtime));
// setup()
const query = useExponentialQuery(ArticleQuery, { alias: 'news' });
useInvalidate(query.cacheTags, () => query.refresh());
const status = useRealtimeStatus();
```

In a component the composables register after mount, so server rendering registers nothing and opens no stream.

### TanStack Query

Return the `ClientResult` from the `queryFn` (its `cacheTags` are then in the data), or set `meta: { cacheTags }`:

```ts
import { bindTanStackQuery } from '@exponentialcms/realtime/tanstack';

bindTanStackQuery(realtime, queryClient);
// useQuery of @tanstack/react-query (or the Vue, Solid, Svelte one)
useTanStackQuery({ queryKey: ['news'], queryFn: () => client.execute(NewsQuery) });
```

One `invalidateQueries({ predicate })` per batch; queries without tags are never touched. A `queryFn` that returns
only `result.data` drops the tags: either return the whole `ClientResult` and `select: (r) => r.data`, or keep the
tags in `meta` from the start (`meta: { cacheTags: ['ez-all', 'c58'] }`) when you know them.

### SWR

```tsx
import { bindSWR } from '@exponentialcms/realtime/swr';

const { cache, mutate } = useSWRConfig();
useEffect(() => bindSWR(realtime, { cache, mutate }), [cache, mutate]);
useSWR('news', () => client.execute(NewsQuery));
```

### Next.js

- In the browser: `refreshRouterOn(realtime, router, pageTags)` calls `router.refresh()` when the tags the page was
  rendered with are named. Pass the tags from the server component to a client component as a prop.
- On the server: `bindRevalidateTag(realtime, { revalidateTag, prefix, profile })` calls `revalidateTag(tag)`, or
  `revalidateTag(tag, profile)` on Next.js 16 (`profile: 'max'`). Next.js accepts `revalidateTag` only inside a
  request scope (a route handler, a server action); called from a background listener it throws (reported to
  `onError`). So this is for a custom server or a cache of your own. For a Next.js deployment use the signed webhook
  route of `@exponentialcms/next`: the kernel calls it inside a request and retries until delivered.

### Nuxt

```ts
import { createRealtime, sseTransport } from '@exponentialcms/realtime';
import { bindNuxtData } from '@exponentialcms/realtime/nuxt';

// plugins/realtime.client.ts
export default defineNuxtPlugin((nuxtApp) => {
  const realtime = createRealtime({ transport: sseTransport({ url: '/api/realtime', method: 'GET' }) });
  // the refresh runs from an event, outside Nuxt's context: runWithContext gives it the app
  return { provide: { nuxtData: bindNuxtData(realtime, (keys) => nuxtApp.runWithContext(() => refreshNuxtData(keys))) } };
});
// a page
const { data } = await useAsyncData('news', () => client.execute(NewsQuery));
if (typeof window !== 'undefined') useNuxtApp().$nuxtData.track('news', data.value?.cacheTags);
```

### SvelteKit

```ts
import { bindSvelteKit, dependencyKeys } from '@exponentialcms/realtime/sveltekit';

// +page.ts
export const load = async ({ depends }: { depends: (...keys: `${string}:${string}`[]) => void }) => {
  const result = await client.execute(NewsQuery);
  depends(...dependencyKeys(result.cacheTags));
  return { node: (result.data as { node: unknown }).node };
};
// +layout.svelte
onMount(() => bindSvelteKit(realtime, invalidate));
```

## 9. Revalidation on the server with webhooks

Realtime pushes to browsers. Server caches (a CDN, the Next.js data cache, Nuxt's route cache) are better purged by
the kernel's signed webhooks (`[GraphQLWebhooks]`), which retry until delivered: `createRevalidateHandler` of
`@exponentialcms/next`, `exponentialWebhookHandler` of `@exponentialcms/sveltekit`, `createWebhookReceiver` of
`@exponentialcms/client`. Use both: the webhook makes the next server render fresh, realtime makes the open page
refetch.

## 10. Devtools

Pass the store of `@exponentialcms/devtools` as `devtools`: it gets `realtime.status` (every change of status),
`realtime.invalidate` (how many queries, for which tags) and `realtime.error` events.

```ts
import { createRealtime } from '@exponentialcms/realtime';

createRealtime({ transport, devtools: devtools.store });
```

## 11. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| status `failed`, `error.code` `FORBIDDEN` | anonymous subscriptions are off: enable them, sign in, or use the relay |
| `failed` with `DISABLED` (404) | `Subscriptions=disabled` in the siteaccess |
| `failed` with status 400 | the subscription names a kind or field the schema lacks (`layout.publish`, `purgeTags` before 6.0.15): adjust `subscription` |
| `reconnecting` with `SUBSCRIPTION_LIMIT` | too many open streams: raise the limits, use a coordinator or the relay |
| events arrive, nothing refetches | the query registered no tags (`cacheTags` empty: `CacheTags=disabled`), or tags with a prefix |
| everything refetches now and then | gaps: a WebSocket without positions, or reconnects before the first event; prefer SSE |
| the stream dies after 30-60 s behind a proxy | the proxy buffers or times out: `X-Accel-Buffering: no` is sent; raise the proxy's read timeout above `SubscriptionHeartbeat` (15 s) |
| PHP-FPM runs out of workers | every stream holds a process: lower `MaxSubscriptions`, keep `hiddenDisconnectMs`, use the relay, or Velocity |
