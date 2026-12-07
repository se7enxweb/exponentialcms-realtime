# @exponentialcms/realtime: design

Live updates for front ends of an Exponential site: one push connection (SSE, or a WebSocket through Velocity) per
browser tab or per browser, resumed with Last-Event-ID after every drop, and an invalidation registry that turns the
`purgeTags` of each event into the refetch of exactly the queries that showed the changed content.

This document has two parts: what the kernel, Velocity and the SDK offer today (checked against the code, December
2026), and the design of the package built on it, with the pieces that are still missing.

## Part 1: what exists

### The event journal (kernel)

- `expGraphQLEvents` (`kernel/classes/graphql/expgraphqlevents.php`) writes one JSON line per event to
  `var/<site>/graphql/events/`, at the end of the request that changed content. Files rotate at
  `[GraphQLEvents] JournalMaxBytes` (5M); the newest `JournalKeep` (3) files stay.
- A **position** is `<generation>.<byte offset>` (`3.1045`, `isPosition()`: `^\d{1,9}\.\d{1,12}$`). It is what the
  SSE `id:` carries and what `Last-Event-ID` resumes from. It is not the event's own `id` (`<microseconds>-<hex>`).
- `read($position)` with a position whose file is gone goes on from the oldest file kept and returns `lost: true`.
  The stream does not tell the client about that (see the missing pieces).
- The journal is written only while somebody listens: `Subscriptions=enabled`, or a webhook in
  `[GraphQLWebhooks] EndpointList[]`.

### Event kinds and purge tags

- Core kinds: `publish`, `update`, `trash`, `delete`, `move`, `hide`, `reveal`, `mutation`; `clear` (a cache clear,
  explicit: only when named); `ping` (webhook test only).
- Package kinds carry a dot (`layout.publish`, `newsletter.subscription.confirmed`). In the GraphQL enum
  `ContentEventKind` the dots are underscores (`layout_publish`). A subscription without `events:` gets the core kinds
  only: `clear` and package kinds must be named.
- `ContentEvent.purgeTags` (6.0.15): the server computes the tags an event made stale, in the vocabulary of
  `X-Exponential-Cache-Tags`: `c<object>`, `l<node>`, `pl<parent>` + `l<parent>` + `p<parent>` of every parent (both
  parents of a move), `p<node>` of every node of its paths (the record has the paths, the public fields do not), and
  `dq` for every content kind. `clear` is `ez-all`; `ping` nothing.
- **Layout tags** (Exponential 6.0.15 or later, main; the feature set of `[GraphQLSettings] LayoutEditor=enabled`): a
  package kind may note `tags` with its event;
  `layout.publish` notes `lay<layoutId>`, and every answer that shows a published layout names `lay<id>` (and the
  `lay<id>` of the layouts its linked zones show). The kind is in the schema only with `[GraphQLSettings]
  LayoutEditor=enabled`, so a subscription that names `layout_publish` on a site without it fails validation.
- **Rich text links** (Exponential 6.0.15 or later, main): `RichText.links` adds `l<node>` and the path tags of every
  linked location to the answer's tags, and `l<node>` / `c<object>` of ids that do not resolve, so publishing the
  target later purges the answer. An edit of an `ezurl` entry purges nothing (no tag exists for it).
- The client's `tagsForEvent(event)` merges the server's `purgeTags` with tags computed from the ids (for servers
  before 6.0.15). It accepts the same tag grammar as the kernel (`^[a-z-]+\d*$`), so `lay12` passes.

### Subscriptions over SSE (kernel)

- End point `/api/graphql/subscribe` (POST or GET, `Accept: text/event-stream`), protocol graphql-sse "distinct
  connections": `event: next` with the answer, `event: complete` at the end of a finished operation. A query sent
  there is answered as one `next` and a `complete`; a mutation is refused (405).
- Root fields of `Subscription`: `contentEvents(events, classes, parentId, subtreeId)`, `contentPublished`,
  `contentUpdated`, `contentDeleted`, `contentMoved`, `contentHidden` (the last five without `events`). So a filter
  by subtree exists already (`subtreeId`), and by class (`classes`).
- Resume: header `Last-Event-ID`, or `lastEventId` in the JSON body (the WebSocket bridge relies on the body). No
  valid position: the stream starts at the end of the journal.
- Every event is sent only when the subscriber may read its content **at that moment**: the user is read again per
  event (`deliverEvent()`), package kinds are checked against the policy their definition names. The server filters
  per user; a client never has to.
- Messages: `: subscribed` first; `: heartbeat` every `SubscriptionHeartbeat` (15 s), **with an `id:` when events
  were skipped** (filtered or not readable) so the client's position moves past them; after
  `SubscriptionMaxDuration` (280 s) a `: reconnect` with `id:` and the stream ends (no `complete`); after
  `SubscriptionIdleTimeout` (0: off) an `: idle` with `id:`.
- Refusals (JSON, not a stream): 404 `DISABLED` (`Subscriptions=disabled`), 403 `FORBIDDEN` (anonymous while
  `AnonymousSubscriptions=disabled`, the default), 400 for a bad document, 405 for a mutation, 429
  `SUBSCRIPTION_LIMIT` past `MaxSubscriptions` (200), `MaxSubscriptionsPerUser` (5) or `MaxSubscriptionsPerAddress`
  (10). Rate limits (`RateLimit`, `RateLimitAnonymous`) apply to the request that opens a stream.
- Cost: a stream holds one PHP-FPM process (or one Velocity worker within `StreamShare`) for its whole life, and no
  database connection while it waits (one per delivered event). This is the main reason for one connection per tab
  or per browser, for closing streams of hidden tabs, and for the BFF relay.
- Auth: an API key (`Authorization: Bearer expk_...`, scope `graphql:read`), an OAuth token, or the session cookie
  of the site. A key marked public runs with the rights of its user (usually Anonymous).

### The WebSocket transport (Velocity)

- `Q_WebServer_GraphQLWs` (exponential-velocity, `src/Q/WebServer/GraphQLWs.php`, Velocity after v0.0.4.58) speaks
  **graphql-transport-ws** on the paths of `velocity.ini [Server] GraphQLWebSocketPaths[]` (default
  `/api/graphql/subscribe`). For every `subscribe` it POSTs the payload to the same path through the worker pool with
  `Accept: text/event-stream`, and turns each `next` event into a `next` message. When the kernel ends a stream
  (280 s) the bridge opens it again with the `id` it saw: one subscription never stops.
- Credentials: the handshake's own headers (Cookie, Authorization), and `connection_init` payload keys
  `Authorization`, `X-Api-Key`, `X-Siteaccess`, `Accept-Language`, and `token` (becomes `Authorization: Bearer`).
- Limits: `GraphQLWebSocketInitTimeout` (10 s to send `connection_init`), `IdleTimeout` (60 s without a
  subscription), `PingInterval` (30 s), `MaxSubscriptions` (20 per connection); close codes 4400, 4401, 4408, 4409,
  4429; an error message with `SUBSCRIPTION_LIMIT` over the per-connection limit.
- **No event ids reach the client**: `next` messages carry the payload only. After a dropped WebSocket the client
  cannot resume; it must assume it missed events.
- PHP-FPM has no WebSocket; a site behind Apache and PHP-FPM has SSE only.

### The SDK today

- `@exponentialcms/client`: `client.subscribe(document, variables, {signal, lastEventId, reconnect})` POSTs to
  `/subscribe`, reads the stream with `readEventStream()`, reconnects with Last-Event-ID within the retry attempts
  (then throws), retries 502/503/504 and 429 (`Retry-After`), retries a 401 once through `auth.onUnauthorized`.
  `readEventStream(body, signal)` parses `text/event-stream` and yields blocks that have `data` or `event`; a block
  with only an `id:` (the kernel's heartbeat, reconnect and idle messages) is **not** yielded, so `subscribe()` does
  not see those positions (see the missing pieces). `tagsForEvent()` and `parseCacheTags()` as above;
  `ClientResult.cacheTags` holds the tags of every answer.
- `@exponentialcms/devtools`: a store with `entries` (requests with cache tags) and `events`
  (`addEvent({level, type, message})`); the realtime package reports connection changes and invalidations there
  when given the store.
- `@exponentialcms/mock`: `/api/graphql/subscribe` over SSE with `Last-Event-ID` resume (`1.<seq>` ids), heartbeats
  (`heartbeatSeconds`, 15), `subscriptionMaxDuration` (280 s), `subscriptionIdleTimeout`, the three subscription
  limits (429 `SUBSCRIPTION_LIMIT`), 403 for anonymous unless `anonymousSubscriptions`, faults on the `subscribe` end
  point, and `emitEvent()`. Its `ContentEvent` has **no `purgeTags`** field yet, and its heartbeats carry no `id:`.

## Part 2: the package

### Shape

```text
@exponentialcms/realtime            createRealtime, the registry, transports, tab coordination
@exponentialcms/realtime/react      RealtimeProvider, useRealtime, useInvalidate, useRealtimeStatus, useRealtimeEvents
@exponentialcms/realtime/vue        provideRealtime, useRealtime, useInvalidate, useRealtimeStatus
@exponentialcms/realtime/tanstack   bindTanStackQuery (queryClient.invalidateQueries by tags)
@exponentialcms/realtime/swr        bindSWR (mutate by the tags in the cache)
@exponentialcms/realtime/next       refreshRouterOn (router.refresh), bindRevalidateTag (revalidateTag)
@exponentialcms/realtime/nuxt       bindNuxtData (refreshNuxtData by key)
@exponentialcms/realtime/sveltekit  dependencyKeys (depends), bindSvelteKit (invalidate)
@exponentialcms/realtime/server     createEventRelay: one upstream subscription, many browsers, no keys in browsers
```

No runtime dependencies. `@exponentialcms/client` is the peer; React and Vue are optional peers of their subpaths;
every other framework is described by structural types (no Next.js, Nuxt, SvelteKit, TanStack or SWR import).

### One connection, shared

- `createRealtime()` is made once per app (per tab); every component registers with it. It connects on the first
  registration or listener and disconnects a short while (`lingerMs`, 5 s) after the last one leaves. Where there is
  no `document` (server rendering, a server process) it connects only with `autoConnect: true` or `connect()`, and
  the Vue composables register only after mount, so a server render never opens a stream or leaves a listener.
- Hidden tabs: after `hiddenDisconnectMs` (60 s) of `document.visibilityState === 'hidden'` the connection closes,
  freeing the PHP process; when the tab shows again it reconnects with Last-Event-ID and catches up on what the
  journal still has.
- Across tabs (optional, `coordinator: createTabCoordinator()`): one tab is the leader and holds the connection; the
  others follow over a `BroadcastChannel`. Leadership uses the Web Locks API when present (a lock held for the
  leader's life, released by the browser when the tab closes) and otherwise a heartbeat election over the channel
  (claim, heartbeat every second, take over after three missed beats, the lower tab id wins a tie). Followers keep
  the last event id they saw, so a new leader resumes where the old one stopped. The channel and lock names carry a
  hash of the end point and the subscription, so only tabs with the same subscription share. A refusal (`failed`)
  makes the leader tell the followers and leave the lock: no tab retries a refusal in turn. A `SharedWorker` would do the same
  with one more file to serve; the coordinator interface allows one later.

### Reconnect and resume

- Backoff: full jitter, `min(maxDelayMs, baseDelayMs * 2^(attempt-1))` (the client's `backoffDelay`), defaults 500 ms
  and 30 s; never gives up for network errors, 5xx and 429 (Retry-After honored, at least the backoff). The attempt
  counter resets after a connection stayed open `stableAfterMs` (10 s) or delivered an event.
- A normal end of a stream that lasted `stableAfterMs` (the kernel's 280 s) reconnects at once with Last-Event-ID; a
  shorter one waits at least `minReconnectDelayMs` (1 s), so a server that ends streams at once cannot cause a loop.
- An event without an id (a WebSocket before the bridge sends positions) forgets the position: resuming from an
  older one would replay or skip, so the next reconnect counts as a gap.
- Fatal answers stop the connection and set status `failed` with a `RealtimeError` (`code`): 400, 403
  `FORBIDDEN`, 404 `DISABLED`, 405, a GraphQL error in the stream. A 401 calls `onUnauthorized()` (refresh a
  token), then retries once.
- The position: the SSE transport reads the events with the client's `readEventStream()` and, beside it, every
  `id:` line of the raw stream, so the heartbeat, reconnect and idle positions count too. Only id lines are kept
  (other lines are counted, not stored); a line longer than `maxLineLength` (1 MiB) ends the stream with
  `INVALID_RESPONSE`.
- **Gaps**: when a connection opens again and it cannot resume (no position yet, a WebSocket without ids), events
  may have been missed. `onGap: 'invalidate-all'` (the default) invalidates every registered query once; `'ignore'`
  leaves them. The first connection is not a gap (the queries were just fetched); `invalidateOnFirstConnect: true`
  makes it one for apps that render long before connecting.

### Transport choice

- `sseTransport({ url, headers, fetch, method })`: graphql-sse over fetch (headers possible, unlike EventSource).
  Points at Exponential (`https://site/api/graphql/subscribe`) or at a BFF relay (`/api/realtime`).
- `wsTransport({ url, connectionParams, WebSocket })`: graphql-transport-ws to Velocity. Resumable as soon as the
  bridge puts the position on `next` messages (`payload.extensions.lastEventId`, proposed below): the transport
  reads it when present and sends `lastEventId` in the `subscribe` payload when reconnecting.
- `autoTransport({ ws, sse })`: the WebSocket when `WebSocket` exists and the server acknowledges
  `connection_init`; otherwise (no WebSocket, PHP-FPM site, a refused upgrade, a close before the ack) SSE for the
  rest of the page's life.

### Tag-based invalidation

- Registry entries: `{ tags: string[] | () => string[], invalidate(): void }`. A query registers the `cacheTags` of
  its last answer (`ClientResult.cacheTags`) and a refetch.
- An event's tags are `tagsForEvent(event)` (server `purgeTags` plus the ids). An entry matches when one of its tags
  is in the event's tags; `ez-all` in the event's tags matches every entry. Tags are indexed (tag -> entries), so an
  event costs the number of its tags, not the number of queries.
- Batching: events that arrive within `batchMs` (16 ms) invalidate each entry once.
- Answers without tags (CacheTags disabled, or an older server) register an empty list: only a cache clear, a gap
  or a reset refetch them. Register tags of your own (`c<object>` of what you show) where that is not enough.
- Never invalidated: drafts and previews (they are private, not cached under public tags, and the event stream says
  nothing about drafts).

### Adapters

| Framework | How it invalidates |
|---|---|
| React (`@exponentialcms/react` `useQuery`) | `useInvalidate(result?.cacheTags, refetch)` |
| Vue (`useExponentialQuery`) | `useInvalidate(query.cacheTags, () => query.refresh())` |
| TanStack Query | `bindTanStackQuery(realtime, queryClient)`: `invalidateQueries({ predicate })` over the tags of `query.meta.cacheTags` or of `query.state.data.cacheTags`; a query with neither (its `queryFn` returns only `data`) is never invalidated: return the `ClientResult`, or set `meta.cacheTags` |
| SWR | `bindSWR(realtime, { cache, mutate })`: the keys whose cached data carries a matching `cacheTags` |
| Next.js (client) | `refreshRouterOn(realtime, router, tags)`: `router.refresh()` when the page's tags match |
| Next.js (server) | `bindRevalidateTag(realtime, { revalidateTag, profile })`: calls `revalidateTag(tag)` (Next.js 16: `revalidateTag(tag, profile)`) per tag. Next.js accepts it only inside a request scope, so this fits a custom server or a cache of your own; a Next.js deployment uses the signed webhook route of `@exponentialcms/next` |
| Nuxt | `bindNuxtData(realtime, (keys) => nuxtApp.runWithContext(() => refreshNuxtData(keys)))` with `track(key, tags)` per `useAsyncData` key (the callback runs outside Nuxt's context, hence `runWithContext`) |
| SvelteKit | `depends(...dependencyKeys(tags))` in a load; `bindSvelteKit(realtime, invalidate)` calls `invalidate(url => ...)` once per batch |

### The BFF relay (`./server`)

- `createEventRelay({ transport, ...subscription options })`: one upstream subscription with the server's key, fanned
  out to every browser connection as `text/event-stream` from a Web `Request -> Response` handler (Node, Next.js
  route handlers, SvelteKit, Nuxt/Nitro, Hono, edge runtimes with long responses).
- What a browser gets is a projection: by default `{ id, event, purgeTags }` only (no names, no ids of content, no
  `data`), because the upstream runs with the key's rights, not the browser user's. The tags are opaque numbers and
  make a page refetch what it already may read.
- Resume: a ring buffer of the last `replay` (1000) events. Positions are compared as numbers (`gen.offset`): a
  browser's `Last-Event-ID` at or after the oldest buffered one replays what came after it, also when it is not in
  the buffer itself (a heartbeat of another relay instance); an older one gets a `reset` event (the browser
  invalidates everything once).
- Limits: `maxConnections` (1000; 503 with Retry-After past it), `maxPerClient` (10, keyed by `clientKey(request)`,
  which the platform must supply: a Web Request has no socket address; 429 past it), heartbeats (15 s),
  `maxDurationMs` (280 s, at least two heartbeats, then the browser reconnects), `maxQueuedChunks` (256: a browser
  that stops reading is dropped and resumes when it comes back).
- Access: `authorize(request)` (403). A same-origin GET carries no `Origin` header, so check `Sec-Fetch-Site` or a
  session; cross-origin browsers need `cors: { origin }` (with the OPTIONS preflight), other origins get 403. Without
  `authorize` the relay warns at start unless `audience: 'public'` says anybody may listen.
- A refused upstream (a bad key) ends the browser streams with `event: error`, answers 503 with Retry-After, and is
  tried again after `upstreamRetryMs` (30 s), not on every browser request.

### Security

- Keys never in browser code. A browser connects either anonymously to the site (needs `AnonymousSubscriptions=
  enabled`; the Anonymous role's rights hold for every event), with the site's own session cookie, with a user's
  OAuth token from `@exponentialcms/auth`, or to the relay (no credentials to Exponential at all).
- The relay's key: a key marked public (Anonymous rights) is the right default; a key with more rights leaks no
  content through the projection, but its tags reveal that something changed below a node: use `project` and
  `authorize` to narrow, or one relay per audience.
- Per-user rights are the server's job: the kernel filters each event against the subscriber's rights of that
  moment. The client never filters for security, only for interest (`subtreeId`, `classes`).
- The SSE transport refuses `http:` URLs to non-local hosts unless `allowInsecure`; the WebSocket transport the same
  for `ws:`.
- Payloads are parsed as JSON only; tags are checked against the tag grammar before they reach the registry.

### Missing pieces (proposals)

Kernel and Velocity:

0. **Priority: the start position on every stream** (kernel, `expGraphQLSubscriptions::stream()`): send
   `id: <position>` with the first `: subscribed` comment. A client that has not seen an event yet then knows where
   it started and can resume after a drop without a gap; today it has a position only after the first event, the
   first heartbeat after a skipped event, or the end of the stream. Together with item 2 (`reset` on a lost
   position) this makes resuming exact in every case.
1. **Position on WebSocket messages** (Velocity, `Q_WebServer_GraphQLWs::receive()`): add the last `id` to every
   `next` message, `{"id":"1","type":"next","payload":{"data":{...},"extensions":{"lastEventId":"3.1045"}}}`, and
   honor `lastEventId` in the `subscribe` payload (the kernel already reads it from the body; the bridge forwards
   the payload as the body). The transport here already reads and sends it.
2. **A lost position is said** (kernel, `expGraphQLSubscriptions::stream()`): when `read()` returns `lost: true`, send
   `event: reset` (data `{"reason":"journal-rotated"}`) once before going on, so a client invalidates everything
   instead of silently missing events. Proposed signature: `stream(..., array $hooks)` returning `reset` in the
   result, and `expGraphQLSubscriptions::sseMessage('reset', '{"reason":"journal-rotated"}', $position)`.
3. **The resume window as a setting and a header** (kernel): `[GraphQLEvents] JournalMinAge=3600` (keep a file at
   least this many seconds even past `JournalKeep`), and `X-Exponential-Journal-Oldest: <position>` on the stream's
   headers so a client knows how far back it can resume.
4. **Several subtrees in one subscription**: `contentEvents(subtreeIds: [Int!])` (the journal filter has `subtrees`
   already; the field does not expose it).
5. **WebSocket on PHP-FPM**: none planned; SSE is the transport there. Velocity's bridge is the WebSocket.
6. **A subscription scope for keys** (`graphql:subscribe`), so a key for the relay can subscribe but not query.

SDK (outside this package):

7. `@exponentialcms/client`: `readEventStream()` should yield id-only blocks (`event: ''`), or `subscribe()` should
   take the id of every block, so `lastEventId` moves with the kernel's heartbeat and reconnect positions. Without
   it, `subscribe()` resumes from its last *delivered* event (correct, but it scans again) or, before the first
   event, from the end of the journal (events between two streams can be lost). This package reads the ids itself.
   `readEventStream()` also keeps a line and an event's data without a limit: it should cap them (this package caps
   lines at `maxLineLength` beside it).
8. `@exponentialcms/mock`: `ContentEvent.purgeTags` and `id:` on heartbeats, as the kernel does.
