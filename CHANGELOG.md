# Changelog

## 1.0.0 (not released yet)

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
- Added: `docs/design.md` (what the kernel, Velocity and the SDK offer, and the missing kernel pieces) and
  `docs/guide.md`.
