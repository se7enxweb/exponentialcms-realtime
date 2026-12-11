# Changelog

## 1.0.3 (2026-12-10)

- Updated: Published from GitHub Actions with npm provenance: the package page on npmjs.com links the commit
  and the workflow run that built this version. The code is the same as in 1.0.2.

## 1.0.2 (2026-12-09)

The first release on npm. The GitHub tag v1.0.0 marks an earlier state of this work and was never published
to npm; everything since the start of the package is listed here.

- Updated: `close()` stops the position too: bytes of the stream that were already read no longer move
  `lastEventId` after the close (seen on Deno, where the runtime case failed now and then).
- Updated: The license expression is `MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later`, in that order everywhere.
  LICENSING.md explains the choice, the texts are in the root (LICENSE-*) and in LICENSES/ with REUSE.toml, so
  GitHub and npm both detect the licenses.
- Added: CONTRIBUTING.md, and the release workflow: a tag `v<version>` on main publishes the package to npm with
  provenance after the release gates (metadata, license, docs, npm pack contents, publint, Are the types wrong?).
- Added: `createRealtime()`: one shared connection per app that connects with the first query and closes after the
  last, reconnects with full-jitter backoff (Retry-After honored), resumes with Last-Event-ID, pauses in hidden tabs,
  and reports status, errors and invalidations (also to `@exponentialcms/devtools`).
- Added: tag-based invalidation: `register({ tags, invalidate })`, `onInvalidate()`, `invalidate()`,
  `invalidateAll()`; an event's `purgeTags` and the tags of its ids invalidate exactly the matching queries, once per
  batch; a reconnect that cannot resume, a reset or a cache clear invalidates everything.
- Added: `createInvalidationRegistry()`, `createBatch()` and `cleanTags()`: the indexed registry on its own.
- Added: `sseTransport()`: graphql-sse over fetch to `/api/graphql/subscribe` or a relay, which also follows the
  positions the kernel sends without an event (heartbeats after skipped events, the end of a stream).
- Added: `wsTransport()`: graphql-transport-ws through Velocity's WebSocket bridge, ready to resume once the bridge
  sends `extensions.lastEventId`; `autoTransport()` falls back to SSE when the WebSocket is not acknowledged;
  `clientTransport()` runs over `client.subscribe()`.
- Added: `buildSubscription()`, `eventFromPayload()` and `kindEnumName()`: the subscription with every filter as a
  variable (`kinds`, `extraKinds` such as `layout.publish`, `classes`, `subtreeId`, `purgeTags`).
- Added: `createTabCoordinator()`: one connection per browser, with a leader tab chosen by Web Locks or by heartbeats
  over BroadcastChannel, events and positions passed to the other tabs.
- Added: `@exponentialcms/realtime/react`: `RealtimeProvider`, `useRealtime`, `useInvalidate`, `useRealtimeStatus`,
  `useRealtimeEvents`, `useRealtimeInvalidations`.
- Added: `@exponentialcms/realtime/vue`: `createRealtimePlugin`, `provideRealtime`, `useRealtime`, `useInvalidate`,
  `useRealtimeStatus`, `useRealtimeEvents`, `useRealtimeInvalidations`.
- Added: `@exponentialcms/realtime/tanstack` (`bindTanStackQuery`), `/swr` (`bindSWR`), `/next` (`refreshRouterOn`,
  `bindRevalidateTag`), `/nuxt` (`bindNuxtData`) and `/sveltekit` (`dependencyKeys`, `bindSvelteKit`), with
  structural types instead of framework imports.
- Added: `@exponentialcms/realtime/server`: `createEventRelay()`, one upstream subscription with the server's key fanned
  out to browsers as a projection (kind and purge tags), with a replay buffer for Last-Event-ID, `reset` for positions
  older than it, heartbeats with positions, a connection limit, `authorize` and `project`.
- Updated: Where there is no `document` the connection opens only with `autoConnect: true` or `connect()`, and the
  Vue composables register after mount, so server rendering opens no stream and leaves no listener.
- Updated: A refusal in the leader tab is passed to the other tabs and frees the lock, so no tab retries it in
  turn; tabs share a connection only for the same end point and subscription.
- Updated: A stream shorter than `stableAfterMs` is opened again after `minReconnectDelayMs` (1 s) at least; an event
  without an id forgets the stored position, so the next reconnect counts as a gap.
- Updated: The SSE transport keeps only `id:` lines and ends a stream with a line longer than `maxLineLength`
  (INVALID_RESPONSE).
- Updated: The relay compares positions as numbers when browsers resume, answers CORS for the origins of `cors`,
  limits streams per client (`clientKey`, `maxPerClient`), drops browsers that stop reading (`maxQueuedChunks`),
  answers 503 while its upstream is refused and tries it again after `upstreamRetryMs`, and warns without
  `authorize` unless `audience: 'public'`.
- Updated: `bindRevalidateTag` takes the `profile` of Next.js 16 and says it needs a request scope.
- Added: `docs/design.md` (what the kernel, Velocity and the SDK offer, and the missing kernel pieces) and
  `docs/guide.md`.
- Updated: The SSE transport passes on no event once its connection was aborted, also when one chunk of the stream
  holds several events (before, the rest of that chunk still arrived after the abort; seen in Node.js, Bun, Deno and
  workerd).
- Added: `docs/api-reference.md`, generated from the TSDoc of every entry point by `npm run docs:api`; `npm run
  docs:check` type-checks every TypeScript example of the README and docs/ against the built package. Every export
  has a summary and an example.
- Added: Runtime cases (`test/runtime/cases.mjs`) run in CI in Node.js, Bun, Deno and workerd: the SSE transport
  over real HTTP (resuming with Last-Event-ID, backoff, `close()`, `AbortSignal`), invalidation by tags, and the
  relay answering a Web Request.
- Updated: The README follows the package standard (install with peers, configuration, errors, runtime
  compatibility, security, related packages); the docs name Exponential 6.0.15 or later instead of open kernel pull
  requests.
- Updated: `createRealtime({ lastEventId })` accepts `undefined`, so a position read from storage
  (`sessionStorage.getItem(...) ?? undefined`) type-checks with `exactOptionalPropertyTypes`.
- Updated: CI runs the release gates as blocking.
