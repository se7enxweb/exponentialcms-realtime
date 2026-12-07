# @exponentialcms/realtime

[![CI](https://github.com/se7enxweb/exponentialcms-realtime/actions/workflows/ci.yml/badge.svg)](https://github.com/se7enxweb/exponentialcms-realtime/actions/workflows/ci.yml) [![License: MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later](https://img.shields.io/badge/license-MIT%20OR%20LGPL--2.1--or--later%20OR%20GPL--2.0--or--later-blue)](LICENSING.md)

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

## Install

> Not on npm yet: until the first release, install from GitHub with
> `npm i github:se7enxweb/exponentialcms-realtime github:se7enxweb/exponentialcms-client`.

```bash
npm i @exponentialcms/realtime @exponentialcms/client
```

| Peer dependency | Version | Needed for |
|---|---|---|
| `@exponentialcms/client` | ^1.0.0 | always (`readEventStream`, `tagsForEvent`, `clientTransport`) |
| `react` | >=18 (optional) | `@exponentialcms/realtime/react` |
| `vue` | ^3.4.0 (optional) | `@exponentialcms/realtime/vue` |

No runtime dependencies. The TanStack Query, SWR, Next.js, Nuxt and SvelteKit adapters take the framework's
functions as arguments and import nothing from it.

### What the site needs

Exponential 6.0.15 or later (main) with the GraphQL API switched on in the siteaccess.

| Setting (`graphql.ini [GraphQLSettings]`) | For |
|---|---|
| `Subscriptions=enabled` (the default) | `/api/graphql/subscribe` and the event journal |
| `AnonymousSubscriptions=enabled` | browsers that connect to the site without signing in (otherwise use the relay or a user's token) |
| `MaxSubscriptions`, `MaxSubscriptionsPerUser`, `MaxSubscriptionsPerAddress` | room for your visitors: each open stream holds a PHP-FPM process or a Velocity worker |
| Velocity with `velocity.ini GraphQLWebSocketPaths[]=/api/graphql/subscribe` | the WebSocket transport (optional) |
| `LayoutEditor=enabled` | the event `layout.publish` and its `lay<id>` tags (`extraKinds: ['layout.publish']`) |

`purgeTags` on events needs Exponential 6.0.15 or later; with an older site pass `subscription: { purgeTags: false }`
and the tags come from the ids of each event.

## Quick start

```ts
import { createClient } from '@exponentialcms/client';
import { createRealtime, sseTransport } from '@exponentialcms/realtime';

const client = createClient({ url: 'https://www.example.com' });
const realtime = createRealtime({
  transport: sseTransport({ url: 'https://www.example.com/api/graphql/subscribe' }),
});

const query = '{ node(urlAlias: "news") { name } }';
const render = (data: unknown): void => console.log(data);

const result = await client.execute(query);
render(result.data);
realtime.register({
  tags: result.cacheTags, // ez-all c58 l60 pl2 ...
  invalidate: async () => render((await client.execute(query)).data),
});
```

Framework recipes (React, Vue, TanStack Query, SWR, Next.js, Nuxt, SvelteKit) are in
[docs/guide.md](docs/guide.md#8-framework-recipes).

### The relay (no key in browsers)

```ts
// app/api/realtime/route.ts (or any Web Request -> Response route)
import { apiKey, createClient } from '@exponentialcms/client';
import { clientTransport, createRealtime, sseTransport } from '@exponentialcms/realtime';
import { createEventRelay } from '@exponentialcms/realtime/server';

const client = createClient({ url: 'https://www.example.com', auth: apiKey(process.env['EXPONENTIAL_PUBLIC_KEY'] ?? '') });
const relay = createEventRelay({
  transport: clientTransport(client),
  authorize: (request) => request.headers.get('Sec-Fetch-Site') === 'same-origin', // a same-origin GET has no Origin
});
export const GET = (request: Request) => relay.handler(request);

// the browser
const realtime = createRealtime({ transport: sseTransport({ url: '/api/realtime', method: 'GET' }) });
```

## API reference

Every export of every entry point, with its options and an example: [docs/api-reference.md](docs/api-reference.md)
(generated from the TSDoc of the source by `npm run docs:api`).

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

## Configuration

`createRealtime(options)`; every option but `transport` is optional.

| Option | Type | Default | What it does |
|---|---|---|---|
| `transport` | `RealtimeTransport` | (required) | `sseTransport`, `wsTransport`, `autoTransport` or `clientTransport` |
| `subscription` | `SubscriptionOptions` | every core kind and `clear`, with `purgeTags` | `kinds`, `extraKinds` (`layout.publish`), `classes`, `subtreeId`, `purgeTags` |
| `lastEventId` | `string` | none | start after this position (one kept from an earlier page) |
| `backoff` | `{ baseDelayMs?, maxDelayMs? }` | 500 ms, 30 s | full jitter between tries; a server's Retry-After is honored |
| `stableAfterMs` | `number` | 10 000 | a connection open this long resets the backoff |
| `minReconnectDelayMs` | `number` | 1 000 | the least wait before reopening a connection that was not stable |
| `onGap` | `'invalidate-all' \| 'ignore'` | `'invalidate-all'` | what a reconnect that cannot resume does |
| `invalidateOnFirstConnect` | `boolean` | `false` | treat the first connection as a gap too |
| `batchMs` | `number` | 16 | events within this window invalidate each query once |
| `lingerMs` | `number` | 5 000 | how long the connection stays after the last listener left |
| `autoConnect` | `boolean` | `true` with a `document`, else `false` | connect with the first registration (never during server rendering) |
| `hiddenDisconnectMs` | `number \| false` | 60 000 | close the connection of a tab hidden this long |
| `visibility` | `VisibilityLike \| null` | the global `document` | what is watched for hidden tabs |
| `coordinator` | `TabCoordinator` | none | one connection per browser (`createTabCoordinator()`) |
| `devtools`, `onError`, `random` | | none | devtools sink, non-fatal errors, the backoff's random source |

`sseTransport(options)`: `url` (required), `method` (`'POST'`), `headers` (an object or a function per connection),
`credentials`, `fetch` (the global one), `onUnauthorized` (called once on 401 to refresh a token), `allowInsecure`
(`false`), `maxLineLength` (1 MiB). The options of `wsTransport`, `autoTransport`, `createTabCoordinator` and
`createEventRelay` are in [docs/api-reference.md](docs/api-reference.md).

## Errors

The package throws one class, `RealtimeError` (`code`, `status`, `retryable`, `retryAfterMs`, `phase`). A failure
while connected is not thrown at you: a retryable one reconnects with backoff (and goes to `onError`), a fatal one
sets `status` to `'failed'` and `realtime.error`; `connect()` tries again.

| `code` | When | Retried |
|---|---|---|
| `FORBIDDEN`, `DISABLED` | the site refuses the subscription (403; 404 when subscriptions are off), WebSocket close 4403 | no |
| `UNAUTHORIZED` | 401 after `onUnauthorized` (if any) could not help, WebSocket close 4401 | no |
| `BAD_USER_INPUT`, `BAD_REQUEST`, `HTTP` (400, 405) | the server refused the subscription document or the request | no |
| `SUBSCRIPTION_LIMIT`, `RATE_LIMITED`, `HTTP` (408, 429, 5xx) | too many open streams or requests; server errors | yes, after Retry-After |
| `NETWORK` | no answer, or the stream broke off | yes |
| `INVALID_RESPONSE` | the answer is not an event stream, an event is not JSON, a line is too long | yes (in the stream), no (before) |
| `WS_CLOSED`, `WS_UNAVAILABLE`, `ACK_TIMEOUT` | the WebSocket closed, does not exist, or was not acknowledged in time | yes (`autoTransport` falls back to SSE) |
| `GRAPHQL` | a WebSocket `error` message without a code | no |
| `INSECURE_URL` | `http:` or `ws:` to a host that is not local, without `allowInsecure` (thrown by the transport factory) | no |

Programming mistakes throw `TypeError` synchronously: a kind that cannot be an enum value (`kindEnumName`), a
`subtreeId` that is not a node id (`buildSubscription`).

## Runtime compatibility

| Runtime | Supported | Tested in CI |
|---|---|---|
| Node.js | 20, 22, 24 | yes (unit tests, docs; runtime cases on 22) |
| Bun | 1.x | yes (runtime cases, Bun 1.4) |
| Deno | 2.x | yes (runtime cases, Deno 2.9) |
| Cloudflare Workers (workerd) | current | yes (runtime cases in workerd through Miniflare: the SSE transport and the relay) |
| Vercel / Netlify edge, Deno Deploy | current | not tested in CI (the same standard `fetch`, `ReadableStream` and `AbortSignal` as workerd and Deno) |
| Browsers | current Chrome, Firefox, Safari, Edge | not tested in CI (standard Web APIs only; the React and Vue adapters and the tab coordinator are unit-tested under happy-dom in Node) |
| TypeScript | 5.x (built with 5.9) | yes |
| Module formats | ESM and CommonJS, both typed | yes (publint, arethetypeswrong) |
| Exponential | 6.0.15 or later (main), GraphQL API with subscriptions | not tested in CI (the transports are tested against an echo server that speaks graphql-sse) |

The runtime cases ([test/runtime/cases.mjs](test/runtime/cases.mjs)) cover the SSE transport over real HTTP in each
runtime: positions followed across reconnects and resumed with `Last-Event-ID`, the backoff between reconnects,
`close()`, `AbortSignal` (also with several events in one chunk), events reaching `onEvent` and invalidating exactly
the registered tags, and the relay answering a Web `Request` with an event stream and a replay.

The relay (`./server`) needs a runtime that keeps a process or isolate alive for the length of a stream (Node, Bun,
Deno, a container, Velocity, a long-running edge worker); on a platform that ends a function after a few seconds
browsers reconnect each time and resume from the replay buffer.

## Security

- **Keys never in browsers.** A browser connects anonymously (`AnonymousSubscriptions=enabled`, the Anonymous role's
  rights), with the site's session cookie (`credentials: 'include'` on the site's own origin), with a user's own
  OAuth token (`headers` as a function, so each reconnect sends a fresh one), or to the relay. An API key belongs in
  server code only: the relay (`@exponentialcms/realtime/server`) and `clientTransport` on a server hold it.
- **What a browser bundle may hold:** `createRealtime`, the transports pointed at the site or at your relay, the
  framework adapters. **What stays on the server:** `@exponentialcms/realtime/server` and any client created with
  `apiKey(...)`; never import them from code that is shipped to a browser.
- **The server filters per user.** The kernel sends an event only when the subscriber may read its content at that
  moment. The relay's browsers share the key's rights, so the relay sends a projection only (the kind and the purge
  tags) and you should give it a key with the Anonymous role's rights; `authorize` and `project` narrow it further.
  Without `authorize` the relay warns at start unless `audience: 'public'` says anybody may listen.
- **Nothing opens during server rendering.** Without a `document` the connection waits for `autoConnect: true` or
  `connect()`, and the Vue composables register after mount only.
- **https and wss only** (local hosts excepted) unless `allowInsecure`: an event stream says what changes on a site.
- Every filter value goes to the server as a GraphQL variable, never into the document; kinds are checked against
  the enum grammar; tags against the cache tag grammar; event ids and lines have length limits.
- Drafts and previews are not invalidated by events: they are private and never cached under public tags.

## Related packages

- [@exponentialcms/client](https://github.com/se7enxweb/exponentialcms-client): the GraphQL client this builds on
  (`cacheTags` of every answer, `subscribe()`, `tagsForEvent()`)
- [@exponentialcms/react](https://github.com/se7enxweb/exponentialcms-react) and
  [@exponentialcms/vue](https://github.com/se7enxweb/exponentialcms-vue): queries whose `cacheTags` the adapters register
- [@exponentialcms/next](https://github.com/se7enxweb/exponentialcms-next),
  [@exponentialcms/nuxt](https://github.com/se7enxweb/exponentialcms-nuxt) and
  [@exponentialcms/sveltekit](https://github.com/se7enxweb/exponentialcms-sveltekit): the framework integrations
- [@exponentialcms/auth](https://github.com/se7enxweb/exponentialcms-auth): a signed-in user's token for the transports
- [@exponentialcms/edge](https://github.com/se7enxweb/exponentialcms-edge): purging edge caches by the same tags
- [@exponentialcms/devtools](https://github.com/se7enxweb/exponentialcms-devtools): the connection, events and
  invalidations in a panel
- [@exponentialcms/layouts](https://github.com/se7enxweb/exponentialcms-layouts): pages that refresh on
  `layout.publish`

## Documentation

- [docs/guide.md](docs/guide.md): setup per framework, transports, tabs, the relay, revalidation, troubleshooting.
- [docs/design.md](docs/design.md): what the kernel, Velocity and the SDK offer, the design, and the kernel pieces
  still missing.
- [docs/api-reference.md](docs/api-reference.md): every export, generated from the source.
- Exponential itself: [doc.exponential.earth](https://doc.exponential.earth/) and
  [github.com/se7enxweb/exponential](https://github.com/se7enxweb/exponential).

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). The checks before a pull request:

```bash
npm ci
npm run lint && npm run typecheck && npm test && npm run build && npm run docs:check
```

## License

Available under the MIT License, the GNU Lesser General Public License v2.1 or later, or the GNU General Public
License v2.0 or later, at your choice: `MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later`.

Copyright (c) 2026 7x (se7enx.com); Copyright (C) Exponential Foundation and 7x. See [LICENSING.md](LICENSING.md)
and the license texts [LICENSE-MIT](LICENSE-MIT), [LICENSE-LGPL-2.1-or-later](LICENSE-LGPL-2.1-or-later) and
[LICENSE-GPL-2.0-or-later](LICENSE-GPL-2.0-or-later).

The peer packages this one works with (`@exponentialcms/client`, React, Vue) come under their own licenses, which
apply to them as you install them.
