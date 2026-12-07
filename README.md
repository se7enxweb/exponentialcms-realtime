# @exponentialcms/realtime

[![CI](https://github.com/se7enxweb/exponentialcms-realtime/actions/workflows/ci.yml/badge.svg)](https://github.com/se7enxweb/exponentialcms-realtime/actions/workflows/ci.yml)

Live updates for front ends of an [Exponential](https://github.com/se7enxweb/exponential) site. When an editor
publishes, moves, hides or trashes content, every open page refetches exactly the queries that showed it, and
nothing else.

- **One connection, shared.** One push connection per tab however many components listen, or one per browser with
  the optional tab coordinator (Web Locks, BroadcastChannel). It closes in hidden tabs and when nothing listens: every
  open stream holds a PHP process on the server.
- **Never misses an event the journal still has.** Reconnects with backoff and resumes with `Last-Event-ID`; the
  heartbeat and end-of-stream positions of the kernel count too. A reconnect it cannot resume over refetches
  everything once instead of going stale silently.
- **SSE or WebSocket.** Server-Sent Events (graphql-sse) work everywhere, on PHP-FPM too; the WebSocket
  (graphql-transport-ws) works through Velocity. `autoTransport` takes the WebSocket when the server acknowledges it
  and falls back to SSE.
- **Tag-based invalidation.** Queries register the `cacheTags` of their answer; an event's `purgeTags` (`c312`,
  `l868`, `pl2`, `dq`, `lay12` ...) invalidate exactly the matching ones, once per batch.
- **Adapters** for React, Vue, TanStack Query, SWR, Next.js, Nuxt and SvelteKit, and a **relay** for back ends for
  front ends: one upstream connection with the server's key, many browsers, no key in any of them.

> Status: 1.0.0, not published yet. Peer: `@exponentialcms/client`; `react` (>=18) for `./react` and `vue` (^3.4) for
> `./vue`, both optional. No runtime dependencies.

```sh
npm install @exponentialcms/realtime @exponentialcms/client
```

## What the site needs

| Setting (`graphql.ini [GraphQLSettings]`) | For |
|---|---|
| `Subscriptions=enabled` (the default) | `/api/graphql/subscribe` and the event journal |
| `AnonymousSubscriptions=enabled` | browsers that connect to the site without signing in (otherwise use the relay or a user's token) |
| `MaxSubscriptions`, `MaxSubscriptionsPerUser`, `MaxSubscriptionsPerAddress` | room for your visitors: each open stream holds a PHP-FPM process or a Velocity worker |
| Velocity with `velocity.ini GraphQLWebSocketPaths[]=/api/graphql/subscribe` | the WebSocket transport (optional) |
| `LayoutEditor=enabled` (6.0.15, pending) | the event `layout.publish` and its `lay<id>` tags (`extraKinds: ['layout.publish']`) |

`purgeTags` on events needs Exponential 6.0.15; with an older site pass `subscription: { purgeTags: false }` and the
tags come from the ids of each event.

## Quick start

```ts
import { createClient } from '@exponentialcms/client';
import { createRealtime, sseTransport } from '@exponentialcms/realtime';

const client = createClient({ url: 'https://www.example.com' });
const realtime = createRealtime({
  transport: sseTransport({ url: 'https://www.example.com/api/graphql/subscribe' }),
});

const result = await client.execute('{ node(urlAlias: "news") { name } }');
render(result.data);
realtime.register({
  tags: result.cacheTags,                 // ez-all c58 l60 pl2 ...
  invalidate: async () => render((await client.execute('{ node(urlAlias: "news") { name } }')).data),
});
```

### React (`@exponentialcms/react`)

```tsx
import { useQuery } from '@exponentialcms/react';
import { RealtimeProvider, useInvalidate } from '@exponentialcms/realtime/react';

function Article({ alias }: { alias: string }) {
  const { data, result, refetch } = useQuery<{ node: { name: string } }>('query($a: String!) { node(urlAlias: $a) { name } }', { a: alias });
  useInvalidate(result?.cacheTags, refetch);
  return <h1>{data?.node.name}</h1>;
}

root.render(<RealtimeProvider realtime={realtime}><App /></RealtimeProvider>);
```

### Vue (`@exponentialcms/vue`)

```ts
import { createRealtimePlugin, useInvalidate } from '@exponentialcms/realtime/vue';

app.use(createRealtimePlugin(realtime));
// in setup()
const query = useExponentialQuery(Article, { alias: 'news' });
useInvalidate(query.cacheTags, () => query.refresh());
```

### TanStack Query and SWR

```ts
import { bindTanStackQuery } from '@exponentialcms/realtime/tanstack';
bindTanStackQuery(realtime, queryClient);       // queries whose data is a ClientResult, or meta.cacheTags

import { bindSWR } from '@exponentialcms/realtime/swr';
const { cache, mutate } = useSWRConfig();
useEffect(() => bindSWR(realtime, { cache, mutate }), [cache, mutate]);
```

### Next.js, Nuxt, SvelteKit

```ts
// Next.js client component: refresh the server-rendered page when its tags are named
import { refreshRouterOn } from '@exponentialcms/realtime/next';
useEffect(() => { const r = refreshRouterOn(realtime, router, pageTags); return () => r.unregister(); }, [router, pageTags.join(' ')]);

// Nuxt (client plugin): refreshNuxtData by key
import { bindNuxtData } from '@exponentialcms/realtime/nuxt';
const nuxtData = bindNuxtData(realtime, (keys) => nuxtApp.runWithContext(() => refreshNuxtData(keys)));
nuxtData.track('news', data.value?.cacheTags);

// SvelteKit: depends() in the load, invalidate() in the layout
import { bindSvelteKit, dependencyKeys } from '@exponentialcms/realtime/sveltekit';
depends(...dependencyKeys(result.cacheTags));
onMount(() => bindSvelteKit(realtime, invalidate));
```

### The relay (no key in browsers)

```ts
// app/api/realtime/route.ts (or any Web Request -> Response route)
import { apiKey, createClient } from '@exponentialcms/client';
import { clientTransport } from '@exponentialcms/realtime';
import { createEventRelay } from '@exponentialcms/realtime/server';

const client = createClient({ url: 'https://www.example.com', auth: apiKey(process.env.EXPONENTIAL_PUBLIC_KEY!) });
const relay = createEventRelay({
  transport: clientTransport(client),
  authorize: (request) => request.headers.get('Sec-Fetch-Site') === 'same-origin', // a same-origin GET has no Origin
});
export const GET = (request: Request) => relay.handler(request);

// the browser
const realtime = createRealtime({ transport: sseTransport({ url: '/api/realtime', method: 'GET' }) });
```

## API

| Export | What it does |
|---|---|
| `createRealtime(options)` | The connection: `register`, `onEvent`, `onInvalidate`, `onStatus`, `invalidate`, `invalidateAll`, `connect`, `disconnect`, `close`, `status`, `lastEventId`, `error` |
| `sseTransport({ url, method, headers, credentials, fetch, onUnauthorized })` | graphql-sse over fetch, to the site or to a relay |
| `wsTransport({ url, connectionParams, WebSocket })` | graphql-transport-ws through Velocity |
| `autoTransport({ ws, sse })` | WebSocket when acknowledged, SSE otherwise |
| `clientTransport(client)` | over `client.subscribe()` (servers) |
| `createTabCoordinator(options)` | one connection per browser: a leader tab, the others follow |
| `buildSubscription`, `eventFromPayload`, `kindEnumName`, `DEFAULT_KINDS` | the subscription document (values as variables) and the reading of events |
| `createInvalidationRegistry`, `createBatch`, `cleanTags`, `ALL_TAG` | the registry on its own |
| `RealtimeError`, `isFatalRealtimeError` | errors with `code`, `status`, `retryable`, `retryAfterMs`, `phase` |
| `./react` | `RealtimeProvider`, `useRealtime`, `useInvalidate`, `useRealtimeStatus`, `useRealtimeEvents`, `useRealtimeInvalidations` |
| `./vue` | `createRealtimePlugin`, `provideRealtime`, `useRealtime`, `useInvalidate`, `useRealtimeStatus`, `useRealtimeEvents`, `useRealtimeInvalidations`, `REALTIME_KEY` |
| `./tanstack` | `bindTanStackQuery`, `tanStackTagsOf` |
| `./swr` | `bindSWR` |
| `./next` | `refreshRouterOn`, `bindRevalidateTag` (with `profile` for Next.js 16; inside a request scope only) |
| `./nuxt` | `bindNuxtData` |
| `./sveltekit` | `dependencyKeys`, `bindSvelteKit`, `DEPENDENCY_SCHEME` |
| `./server` | `createEventRelay` (`authorize`, `audience`, `cors`, `clientKey`/`maxPerClient`, `maxQueuedChunks`, `upstreamRetryMs`, `project`, `replay`), `comparePositions` |

## Security notes

- **Nothing opens during server rendering.** Without a `document` the connection waits for `autoConnect: true` or
  `connect()`, and the Vue composables register after mount only.
- **Keys never in browsers.** A browser connects anonymously (`AnonymousSubscriptions=enabled`, the Anonymous role's
  rights), with the site's session cookie, with a user's own token, or to the relay. The relay holds the key.
- **The server filters per user.** The kernel sends an event only when the subscriber may read its content at that
  moment. The relay's browsers share the key's rights, so the relay sends a projection only (the kind and the purge
  tags) and you should give it a key with the Anonymous role's rights; `authorize` and `project` narrow it further.
- **https and wss only** (local hosts excepted) unless `allowInsecure`: an event stream says what changes on a site.
- Every filter value goes to the server as a GraphQL variable, never into the document; kinds are checked against
  the enum grammar; tags against the cache tag grammar.
- Drafts and previews are not invalidated by events: they are private and never cached under public tags.

## Documentation

- `docs/guide.md`: setup per framework, transports, tabs, the relay, revalidation, troubleshooting.
- `docs/design.md`: what the kernel, Velocity and the SDK offer, the design, and the kernel pieces still missing.

## License

Available under the MIT License, the GNU Lesser General Public License v2.1 or later, or the GNU General Public
License v2.0 or later, at your choice: `MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later`.

Copyright (c) 2026 7x (se7enx.com); Copyright (C) Exponential Foundation and 7x. See [LICENSING.md](LICENSING.md)
and the license texts [LICENSE-MIT](LICENSE-MIT), [LICENSE-LGPL-2.1-or-later](LICENSE-LGPL-2.1-or-later) and
[LICENSE-GPL-2.0-or-later](LICENSE-GPL-2.0-or-later).

The peer packages this one works with (`@exponentialcms/client`, React, Vue) come under their own licenses, which
apply to them as you install them.
