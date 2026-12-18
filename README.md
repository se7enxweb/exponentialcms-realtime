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

## Other clients

The same contract, generated for other platforms. The contract itself is described in the
[headless guides](https://github.com/se7enxweb/exponential/tree/main/doc/eng-us/headless) and on
[eZpedia](https://ezpedia.exponential.earth/en/exp/headless).

Every client, integration, library and tool with its registry, version and status, and every platform app of the Exponential app, in one list: [exponentialcms-clients](https://github.com/se7enxweb/exponentialcms-clients).

- **TypeScript**: typed client for browsers, Node.js and edge runtimes. `npm install @exponentialcms/client-typescript` from [npm](https://www.npmjs.com/package/@exponentialcms/client-typescript), source [exponentialcms-client-typescript](https://github.com/se7enxweb/exponentialcms-client-typescript).
- **Dart and Flutter**: client for Dart and Flutter apps on every Flutter platform. `dart pub add exponentialcms_client` from [pub.dev](https://pub.dev/packages/exponentialcms_client), source [exponentialcms-client-dart](https://github.com/se7enxweb/exponentialcms-client-dart).
- **PHP**: client for PHP applications. `composer require se7enxweb/exponentialcms-client-php` from [Packagist](https://packagist.org/packages/se7enxweb/exponentialcms-client-php), source [exponentialcms-client-php](https://github.com/se7enxweb/exponentialcms-client-php).
- **Python**: client for Python, also from PyQt and PyGObject applications. `pip install exponentialcms-client` from [PyPI](https://pypi.org/project/exponentialcms-client/), source [exponentialcms-client-python](https://github.com/se7enxweb/exponentialcms-client-python).
- **Swift and Objective-C**: Swift package for Linux and Apple platforms, with an Objective-C bridge and SwiftUI examples. `.package(url: "https://github.com/se7enxweb/exponentialcms-client-swift.git", from: "0.0.3")` from [Swift Package Index](https://swiftpackageindex.com/se7enxweb/exponentialcms-client-swift), source [exponentialcms-client-swift](https://github.com/se7enxweb/exponentialcms-client-swift).
- **.NET (C#)**: client for .NET 8 and .NET Standard 2.0 (.NET Framework 4.6.2+, Unity, MAUI). `dotnet add package ExponentialCMS.Client` from [NuGet](https://www.nuget.org/packages/ExponentialCMS.Client), source [exponentialcms-client-dotnet](https://github.com/se7enxweb/exponentialcms-client-dotnet).
- **PowerShell**: module on the .NET client for Windows PowerShell 5.1 and PowerShell 7. `Install-Module ExponentialCMS` from [PowerShell Gallery](https://www.powershellgallery.com/packages/ExponentialCMS), source [exponentialcms-powershell](https://github.com/se7enxweb/exponentialcms-powershell).
- **Rust**: async client on reqwest and Tokio, with an optional blocking feature ([docs.rs](https://docs.rs/exponentialcms-client/0.0.1/exponentialcms_client/)). `cargo add exponentialcms-client` from [crates.io](https://crates.io/crates/exponentialcms-client), source [exponentialcms-client-rust](https://github.com/se7enxweb/exponentialcms-client-rust).
- **Go**: client on the standard library's net/http. `go get github.com/se7enxweb/exponentialcms-client-go@v0.0.2` from [pkg.go.dev](https://pkg.go.dev/github.com/se7enxweb/exponentialcms-client-go), source [exponentialcms-client-go](https://github.com/se7enxweb/exponentialcms-client-go).
- **Zig**: native client on std.http.Client and std.json for Zig 0.17 and 0.16. `zig fetch --save git+https://github.com/se7enxweb/exponentialcms-client-zig#v0.0.2` from [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-zig/releases), source [exponentialcms-client-zig](https://github.com/se7enxweb/exponentialcms-client-zig).
- **WebAssembly (WASI)**: WASI 0.2 component built from the Rust client on wasi-http, for wasmtime, jco (Node.js and browsers), Spin and wasmCloud. `wkg oci pull ghcr.io/se7enxweb/exponentialcms-client-wasm:0.0.2` from [GitHub Container Registry](https://github.com/se7enxweb/exponentialcms-client-wasm/pkgs/container/exponentialcms-client-wasm), source [exponentialcms-client-wasm](https://github.com/se7enxweb/exponentialcms-client-wasm).
- **Kotlin and Java**: client for Android (API 24+) and the JVM (11+). `implementation("earth.exponential:exponentialcms-client:0.0.3")` from [Maven Central](https://central.sonatype.com/artifact/earth.exponential/exponentialcms-client), source [exponentialcms-client-kotlin](https://github.com/se7enxweb/exponentialcms-client-kotlin).
- **Java**: pure Java client for Java 11+ on java.net.http and Jackson, synchronous and CompletableFuture, with a JPMS module. `implementation("earth.exponential:exponentialcms-client-java:0.0.2")` from [Maven Central](https://central.sonatype.com/artifact/earth.exponential/exponentialcms-client-java), source [exponentialcms-client-java](https://github.com/se7enxweb/exponentialcms-client-java).
- **Ruby**: client for Ruby 3.1+ on Faraday 2. `gem install exponentialcms-client` from [RubyGems](https://rubygems.org/gems/exponentialcms-client), source [exponentialcms-client-ruby](https://github.com/se7enxweb/exponentialcms-client-ruby).
- **CFML**: components for Lucee 5.4 and 6, Adobe ColdFusion 2021 to 2025 and BoxLang on cfhttp, also a ColdBox and CommandBox module. Source on GitHub; the ForgeBox release is pending, source [exponentialcms-client-cfml](https://github.com/se7enxweb/exponentialcms-client-cfml).
- **Elixir and Erlang**: client on Req and Finch with Telemetry events, and the module exponentialcms for Erlang and rebar3. `{:exponentialcms_client, "~> 0.0.2"}` from [Hex](https://hex.pm/packages/exponentialcms_client), source [exponentialcms-client-elixir](https://github.com/se7enxweb/exponentialcms-client-elixir).
- **Lua**: client for Lua 5.1 to 5.4 and LuaJIT, on OpenResty (lua-resty-http), LuaSocket and Neovim. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-lua/releases), source [exponentialcms-client-lua](https://github.com/se7enxweb/exponentialcms-client-lua).
- **Perl**: CPAN distribution for Perl 5.16 and later, on HTTP::Tiny, LWP or Mojo::UserAgent. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-perl/releases), source [exponentialcms-client-perl](https://github.com/se7enxweb/exponentialcms-client-perl).
- **Tcl**: package for Tcl 8.6 and 9, on the http and tls packages. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-tcl/releases), source [exponentialcms-client-tcl](https://github.com/se7enxweb/exponentialcms-client-tcl).
- **R**: R package on httr2, with content lists as data frames (tibbles when installed). From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-r/releases), source [exponentialcms-client-r](https://github.com/se7enxweb/exponentialcms-client-r).
- **Julia**: Julia package ExponentialCMS on HTTP.jl and JSON3, with typed results. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-julia/releases), source [exponentialcms-client-julia](https://github.com/se7enxweb/exponentialcms-client-julia).
- **D**: DUB package on Phobos (std.net.curl, std.json) for DMD and LDC on Linux, macOS and Windows. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-d/releases), source [exponentialcms-client-d](https://github.com/se7enxweb/exponentialcms-client-d).
- **Pascal**: client for Free Pascal 3.2+ and Delphi, with a Lazarus package; fphttpclient and fpjson. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-pascal/releases), source [exponentialcms-client-pascal](https://github.com/se7enxweb/exponentialcms-client-pascal).
- **Nim**: client on std/httpclient and std/json for Nim 2.2 and 2.0. `requires "https://github.com/se7enxweb/exponentialcms-client-nim#v0.0.1"` from [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-nim/releases), source [exponentialcms-client-nim](https://github.com/se7enxweb/exponentialcms-client-nim).
- **Crystal**: shard on HTTP::Client and JSON::Serializable for Crystal 1.10+, no dependencies. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-crystal/releases), source [exponentialcms-client-crystal](https://github.com/se7enxweb/exponentialcms-client-crystal).
- **Ada**: Alire crate for Ada 2012 and later on the Ada Web Server client (HTTP and HTTPS) and GNATCOLL.JSON. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-ada/releases), source [exponentialcms-client-ada](https://github.com/se7enxweb/exponentialcms-client-ada).
- **C++/Qt**: library for KDE and other Qt 5 and Qt 6 applications, built with CMake. From [GitHub releases](https://exponential.gateway.scarf.sh/exponentialcms-client-qt/releases), source [exponentialcms-client-qt](https://github.com/se7enxweb/exponentialcms-client-qt).
- **Vala/GObject**: library for GNOME applications, built with Meson. From [GitHub releases](https://exponential.gateway.scarf.sh/exponentialcms-client-vala/releases), source [exponentialcms-client-vala](https://github.com/se7enxweb/exponentialcms-client-vala).
- **Haiku**: native C++ on the Network Kit, with a HaikuPorts recipe. From [GitHub releases](https://exponential.gateway.scarf.sh/exponentialcms-client-haiku/releases), source [exponentialcms-client-haiku](https://github.com/se7enxweb/exponentialcms-client-haiku).
- **Amiga**: C89 library for AmigaOS 3.x with HTTPS through AmiSSL, also AmigaOS 4.x and MorphOS, as LHA archives. From [GitHub releases](https://exponential.gateway.scarf.sh/exponentialcms-client-amiga/releases), source [exponentialcms-client-amiga](https://github.com/se7enxweb/exponentialcms-client-amiga).
- **C++/WinRT**: header-only client for Windows 10 1809+ desktop and packaged apps, with a vcpkg port. From [GitHub releases](https://exponential.gateway.scarf.sh/exponentialcms-client-cppwinrt/releases), source [exponentialcms-client-cppwinrt](https://github.com/se7enxweb/exponentialcms-client-cppwinrt).
- **C++**: standard C++17 library on libcurl and nlohmann/json for Linux, macOS and Windows, with a CMake package, pkg-config, a vcpkg port and a Conan recipe. From [GitHub releases](https://exponential.gateway.scarf.sh/exponentialcms-client-cpp/releases), source [exponentialcms-client-cpp](https://github.com/se7enxweb/exponentialcms-client-cpp).
- **C for Windows**: WinHTTP client from Windows 7 SP1 to 11, with a legacy build for Windows 2000 to Vista. From [GitHub releases](https://exponential.gateway.scarf.sh/exponentialcms-client-win32/releases), source [exponentialcms-client-win32](https://github.com/se7enxweb/exponentialcms-client-win32).
- **C for DOS**: client for 32-bit DOS with DJGPP and Watt-32, TLS through Mbed TLS. From [GitHub releases](https://exponential.gateway.scarf.sh/exponentialcms-client-dos/releases), source [exponentialcms-client-dos](https://github.com/se7enxweb/exponentialcms-client-dos).
- **C for POSIX and embedded systems**: libexponentialcms for Linux, the BSDs, macOS and illumos (libcurl or Mbed TLS) and for ESP-IDF, Zephyr and FreeRTOS with lwIP, with expcat and the curses reader expread; the canonical copy of the shared C core. From [GitHub releases](https://exponential.gateway.scarf.sh/exponentialcms-client-c/releases), source [exponentialcms-client-c](https://github.com/se7enxweb/exponentialcms-client-c).
- **COBOL**: batch programs on fixed-length records generated from the contract: GnuCOBOL 3.x on libexponentialcms (Linux, the BSDs, macOS, Windows) and a z/OS Enterprise COBOL set on the Client Web Enablement Toolkit (HWTHTTP, HWTJSON). From [GitHub releases](https://github.com/se7enxweb/exponentialcms-client-cobol/releases), source [exponentialcms-client-cobol](https://github.com/se7enxweb/exponentialcms-client-cobol).
- **OCaml**: client on cohttp-lwt-unix and Yojson, records and variants for every schema, results with the API's problem details. Source on GitHub; the opam release is pending, source [exponentialcms-client-ocaml](https://github.com/se7enxweb/exponentialcms-client-ocaml).
- **Haskell**: client on http-client and http-client-tls with aeson records, errors as values with the API's problem details, and a replaceable transport for tests. Source on GitHub; the Hackage release is pending, source [exponentialcms-client-haskell](https://github.com/se7enxweb/exponentialcms-client-haskell).
- **F#**: records, Async and Task functions with Result errors, on top of the .NET client ExponentialCMS.Client. Source on GitHub; the NuGet release is pending, source [exponentialcms-client-fsharp](https://github.com/se7enxweb/exponentialcms-client-fsharp).
- **Scala**: client for Scala 3 and 2.13 on sttp client 4 and circe, for any sttp backend (JDK HTTP client, Futures, cats-effect, ZIO). `libraryDependencies += "earth.exponential" %% "exponentialcms-client-scala" % "0.0.1"` from [Maven Central](https://central.sonatype.com/artifact/earth.exponential/exponentialcms-client-scala_3), source [exponentialcms-client-scala](https://github.com/se7enxweb/exponentialcms-client-scala).
- **Clojure**: data-oriented client on hato (the JDK's HttpClient) and jsonista, with the contract as data, for Clojure 1.11+ on JDK 11+. Source on GitHub; the Clojars release is pending, source [exponentialcms-client-clojure](https://github.com/se7enxweb/exponentialcms-client-clojure).
- **Flutter example**: a reader app built on the Dart client, source [exponentialcms-example-flutter](https://github.com/se7enxweb/exponentialcms-example-flutter).
- **Swift server example**: a Vapor web server that renders a site and serves JSON for apps, built on the Swift client, source [exponential-swift-server](https://github.com/se7enxweb/exponential-swift-server).

### Framework integrations

- **React**: React bindings for the Exponential CMS: provider, query hook, rich text and image components. `npm install @exponentialcms/react` from [npm](https://www.npmjs.com/package/@exponentialcms/react), source [exponentialcms-react](https://github.com/se7enxweb/exponentialcms-react).
- **Next.js**: Next.js App Router integration for the Exponential CMS: revalidation by cache tags and draft previews. `npm install @exponentialcms/next` from [npm](https://www.npmjs.com/package/@exponentialcms/next), source [exponentialcms-next](https://github.com/se7enxweb/exponentialcms-next).
- **React Router and Remix**: React Router 7 (framework mode) and Remix integration for the Exponential CMS: queries in loaders with the purge tags of the page, header merging for routes, the webhook action and the draft preview loaders. `npm install @exponentialcms/react-router` from [npm](https://www.npmjs.com/package/@exponentialcms/react-router), source [exponentialcms-react-router](https://github.com/se7enxweb/exponentialcms-react-router).
- **Vue**: Vue 3 integration for the Exponential CMS: a plugin that provides the client, a query composable that follows reactive variables and drops stale answers, and rich text and image components built with render functions. `npm install @exponentialcms/vue` from [npm](https://www.npmjs.com/package/@exponentialcms/vue), source [exponentialcms-vue](https://github.com/se7enxweb/exponentialcms-vue).
- **Nuxt**: Nuxt integration for the Exponential CMS: query composable on useAsyncData and a tag index for the Nitro cache. `npm install @exponentialcms/nuxt` from [npm](https://www.npmjs.com/package/@exponentialcms/nuxt), source [exponentialcms-nuxt](https://github.com/se7enxweb/exponentialcms-nuxt).
- **Angular**: Angular integration for the Exponential CMS: the client as a provider, queries that hydrate through TransferState, the page's purge tags. `npm install @exponentialcms/angular` from [npm](https://www.npmjs.com/package/@exponentialcms/angular), source [exponentialcms-angular](https://github.com/se7enxweb/exponentialcms-angular).
- **SvelteKit**: SvelteKit integration for the Exponential CMS: queries in load functions with the page's purge tags, the webhook route and draft previews. `npm install @exponentialcms/sveltekit` from [npm](https://www.npmjs.com/package/@exponentialcms/sveltekit), source [exponentialcms-sveltekit](https://github.com/se7enxweb/exponentialcms-sveltekit).
- **Astro**: Astro integration for the Exponential CMS: content loader, webhook endpoint and cache tag header. `npm install @exponentialcms/astro` from [npm](https://www.npmjs.com/package/@exponentialcms/astro), source [exponentialcms-astro](https://github.com/se7enxweb/exponentialcms-astro).
- **SolidJS and SolidStart**: SolidJS and SolidStart integration for the Exponential CMS: a query resource that aborts stale requests and exposes cache tags, webhook and preview routes, cache-tag headers for server functions, and safe rich text and image helpers. `npm install @exponentialcms/solid` from [npm](https://www.npmjs.com/package/@exponentialcms/solid), source [exponentialcms-solid](https://github.com/se7enxweb/exponentialcms-solid).
- **Qwik City**: Qwik City integration for the Exponential CMS: queries in routeLoader$ with the purge tags of the page, the webhook end point as onPost and the draft preview routes as onGet. `npm install @exponentialcms/qwik` from [npm](https://www.npmjs.com/package/@exponentialcms/qwik), source [exponentialcms-qwik](https://github.com/se7enxweb/exponentialcms-qwik).
- **Lit**: Lit integration for the Exponential CMS: a reactive controller for queries that aborts on disconnect and drops stale answers, and rich text and image templates. `npm install @exponentialcms/lit` from [npm](https://www.npmjs.com/package/@exponentialcms/lit), source [exponentialcms-lit](https://github.com/se7enxweb/exponentialcms-lit).
- **Ember**: Ember integration for the Exponential CMS: plain-function template helpers for rich text and images, a deduplicating, tag-invalidated store for route model hooks, and live invalidation over subscriptions. `npm install @exponentialcms/ember` from [npm](https://www.npmjs.com/package/@exponentialcms/ember), source [exponentialcms-ember](https://github.com/se7enxweb/exponentialcms-ember).
- **Gatsby**: Gatsby 5 source plugin for the Exponential CMS: ExponentialContent nodes from a cursor walk that deletes nothing when it fails, explicit base types, and incremental builds through the plugin cache. `npm install @exponentialcms/gatsby` from [npm](https://www.npmjs.com/package/@exponentialcms/gatsby), source [exponentialcms-gatsby](https://github.com/se7enxweb/exponentialcms-gatsby).
- **Eleventy**: Eleventy 3 integration for the Exponential CMS: rich text and image filters, an async shortcode, global data, and collections for _data files built on a cursor walk that fails the build instead of publishing a partial site. `npm install @exponentialcms/eleventy` from [npm](https://www.npmjs.com/package/@exponentialcms/eleventy), source [exponentialcms-eleventy](https://github.com/se7enxweb/exponentialcms-eleventy).
- **Docusaurus**: Docusaurus 3 integration for the Exponential CMS: a plugin that loads content into global data, and an exporter that writes Markdown docs with escaped frontmatter and MDX-safe bodies, removing only files it wrote, after a complete walk. `npm install @exponentialcms/docusaurus` from [npm](https://www.npmjs.com/package/@exponentialcms/docusaurus), source [exponentialcms-docusaurus](https://github.com/se7enxweb/exponentialcms-docusaurus).
- **VitePress**: VitePress integration for the Exponential CMS: data loaders for *.data.ts files and dynamic route paths with rich text as Markdown that VitePress's Vue compiler cannot misread, built on a cursor walk that fails the build when incomplete. `npm install @exponentialcms/vitepress` from [npm](https://www.npmjs.com/package/@exponentialcms/vitepress), source [exponentialcms-vitepress](https://github.com/se7enxweb/exponentialcms-vitepress).
- **Deno Fresh**: Fresh 2 (Deno) integration for the Exponential CMS: a middleware with a query function on ctx.state that tags responses with the purge tags of every answer, the webhook handler and the draft preview handlers. `npm install @exponentialcms/deno-fresh` from [npm](https://www.npmjs.com/package/@exponentialcms/deno-fresh), source [exponentialcms-deno-fresh](https://github.com/se7enxweb/exponentialcms-deno-fresh).
- **Web components**: Framework-free custom elements for the Exponential CMS: <exp-node> fills a template with the text of a node, <exp-richtext> renders rich text safely and <exp-image> renders an image alias. `npm install @exponentialcms/web-components` from [npm](https://www.npmjs.com/package/@exponentialcms/web-components), source [exponentialcms-web-components](https://github.com/se7enxweb/exponentialcms-web-components).
- **Expo and React Native**: Expo and React Native bindings for the Exponential CMS: native rich text, image sources and secure-store auth. `npm install @exponentialcms/expo` from [npm](https://www.npmjs.com/package/@exponentialcms/expo), source [exponentialcms-expo](https://github.com/se7enxweb/exponentialcms-expo).
- **Electron**: Electron integration for the Exponential CMS: the client and its API key stay in the main process, renderers run named operations of an allow-list over IPC, and the key is stored encrypted with safeStorage. `npm install @exponentialcms/electron` from [npm](https://www.npmjs.com/package/@exponentialcms/electron), source [exponentialcms-electron](https://github.com/se7enxweb/exponentialcms-electron).
- **Tauri**: Tauri integration for the Exponential CMS: the web view's client sends requests through a Tauri command that adds the API key from the OS keyring on the Rust side, so the key never reaches the web view. `npm install @exponentialcms/tauri` from [npm](https://www.npmjs.com/package/@exponentialcms/tauri), source [exponentialcms-tauri](https://github.com/se7enxweb/exponentialcms-tauri).
- **Edge runtimes**: Edge runtime integration for the Exponential CMS (Cloudflare Workers, Vercel and Netlify edge functions, Deno Deploy): the webhook fetch handler, query answers cached in the Cache API by purge tag, and tag purges for Cloudflare and Netlify. `npm install @exponentialcms/edge` from [npm](https://www.npmjs.com/package/@exponentialcms/edge), source [exponentialcms-edge](https://github.com/se7enxweb/exponentialcms-edge).
- **Node servers**: Node server integration for the Exponential CMS: the webhook route that drops cached pages on content changes, draft previews and CDN cache tags for Express, Fastify, Hono and NestJS, on shared raw-body and Web Request helpers. `npm install @exponentialcms/node` from [npm](https://www.npmjs.com/package/@exponentialcms/node), source [exponentialcms-node](https://github.com/se7enxweb/exponentialcms-node).

### Libraries and tooling

- **GraphQL client**: Typed, dependency-free TypeScript client for the Exponential CMS GraphQL API. `npm install @exponentialcms/client` from [npm](https://www.npmjs.com/package/@exponentialcms/client), source [exponentialcms-client](https://github.com/se7enxweb/exponentialcms-client).
- **Feature-set API client**: The typed client of the Exponential feature sets, generated from the kernel's reference OpenAPI document. `npm install @exponentialcms/api` from [npm](https://www.npmjs.com/package/@exponentialcms/api), source [exponentialcms-api](https://github.com/se7enxweb/exponentialcms-api).
- **Code generator**: TypeScript types for the content classes of an Exponential CMS siteaccess. `npm install @exponentialcms/codegen` from [npm](https://www.npmjs.com/package/@exponentialcms/codegen), source [exponentialcms-codegen](https://github.com/se7enxweb/exponentialcms-codegen).
- **Field types**: Field value types and mutation value formats of the Exponential CMS GraphQL API. `npm install @exponentialcms/datatypes` from [npm](https://www.npmjs.com/package/@exponentialcms/datatypes), source [exponentialcms-datatypes](https://github.com/se7enxweb/exponentialcms-datatypes).
- **Query builder**: A typed query builder for the Exponential CMS GraphQL API. `npm install @exponentialcms/query` from [npm](https://www.npmjs.com/package/@exponentialcms/query), source [exponentialcms-query](https://github.com/se7enxweb/exponentialcms-query).
- **Mutations**: Typed mutations of the Exponential CMS GraphQL API. `npm install @exponentialcms/write` from [npm](https://www.npmjs.com/package/@exponentialcms/write), source [exponentialcms-write](https://github.com/se7enxweb/exponentialcms-write).
- **Rich text**: The rich text of the Exponential CMS as a typed tree, rendered to HTML, text or Markdown. `npm install @exponentialcms/richtext` from [npm](https://www.npmjs.com/package/@exponentialcms/richtext), source [exponentialcms-richtext](https://github.com/se7enxweb/exponentialcms-richtext).
- **Forms**: Forms of an Exponential site (information collection) for any front end: per-class form definitions, Zod and Valibot schemas generated from the content classes, validation by the kernel's own rules, submit with typed errors, a honeypot and idempotency keys, and adapters for React, Vue, Solid and Qwik. `npm install @exponentialcms/forms` from [npm](https://www.npmjs.com/package/@exponentialcms/forms), source [exponentialcms-forms](https://github.com/se7enxweb/exponentialcms-forms).
- **Sign-in (OAuth and OpenID Connect)**: Sign users of an Exponential site, or any OpenID Connect provider, into apps: authorization code with PKCE where the site's own web form does login and two-step sign-in, single-flight token refresh, a browser redirect flow, a back end for front end with an encrypted HttpOnly cookie, and id_token validation with JWKS. `npm install @exponentialcms/auth` from [npm](https://www.npmjs.com/package/@exponentialcms/auth), source [exponentialcms-auth](https://github.com/se7enxweb/exponentialcms-auth).
- **Live updates** (this repo): Live updates for front ends of an Exponential site: one shared SSE or WebSocket connection per tab or per browser, resumed with Last-Event-ID, and cache-tag invalidation that refetches exactly the queries an event made stale, with adapters for React, Vue, TanStack Query, SWR, Next.js, Nuxt and SvelteKit and a server relay for back ends fo. `npm install @exponentialcms/realtime` from [npm](https://www.npmjs.com/package/@exponentialcms/realtime), source [exponentialcms-realtime](https://github.com/se7enxweb/exponentialcms-realtime).
- **Commerce**: The shop of an Exponential site for any front end: exact money with the kernel's rounding, VAT per country, prices of ezprice and ezmultiprice fields, a basket, checkout, order and business-customer client over the proposed shop API, a back end for front end that keeps the basket token on the server and never trusts client totals, and Rea. `npm install @exponentialcms/commerce` from [npm](https://www.npmjs.com/package/@exponentialcms/commerce), source [exponentialcms-commerce](https://github.com/se7enxweb/exponentialcms-commerce).
- **Exponential Layouts**: Exponential Layouts (the page builder of the Exponential CMS) in React, Vue, Svelte and Astro: a typed layout, zone and block model, a block registry, zone linking and cache tags; and a click-to-edit overlay that writes drafts, updates the preview over postMessage without a reload, and publishes with a separate Publish button. `npm install @exponentialcms/layouts` from [npm](https://www.npmjs.com/package/@exponentialcms/layouts), source [exponentialcms-layouts](https://github.com/se7enxweb/exponentialcms-layouts).
- **Mock API**: An in-memory mock of Exponential's GraphQL API for unit and end-to-end tests: real GraphQL execution against the site's schema, fixture and generated content, mutations, cache tags, persisted queries, keys, faults, subscriptions and signed webhooks, with a fetch and an HTTP server. `npm install @exponentialcms/mock` from [npm](https://www.npmjs.com/package/@exponentialcms/mock), source [exponentialcms-mock](https://github.com/se7enxweb/exponentialcms-mock).
- **Developer tools**: Developer tools for the Exponential CMS TypeScript SDK, without a browser extension: a client middleware that records each request (cache tags, schema hash, request id, cache state, rate limit, error codes), an overlay element for development, and the exponential-devtools command line. `npm install @exponentialcms/devtools` from [npm](https://www.npmjs.com/package/@exponentialcms/devtools), source [exponentialcms-devtools](https://github.com/se7enxweb/exponentialcms-devtools).
- **AI agent tools**: Typed tools for AI agents on the Exponential CMS: read tools, Exponential Tron's tools and their types, adapters for the Vercel AI SDK, LangChain.js and Mastra. `npm install @exponentialcms/ai-tools` from [npm](https://www.npmjs.com/package/@exponentialcms/ai-tools), source [exponentialcms-ai-tools](https://github.com/se7enxweb/exponentialcms-ai-tools).
- **Shared CI**: the shared CI of the @exponentialcms TypeScript packages: the reusable package workflow, the cross-repository version and type sync check, and the internal pin updates, source [exponentialcms-ci](https://github.com/se7enxweb/exponentialcms-ci).

### Tools

- **Command line and shells**: `exp`, the content tree as a file system, with an interactive shell and completion for bash, zsh and fish. `pipx install exponentialcms-cli` from [PyPI](https://pypi.org/project/exponentialcms-cli/), source [exponentialcms-cli](https://github.com/se7enxweb/exponentialcms-cli).
- **DuckDB extension**: table functions exp_children, exp_search, exp_content, exp_resolve and exp_classes, with filter pushdown, paging and secrets. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-duckdb/releases), source [exponentialcms-duckdb](https://github.com/se7enxweb/exponentialcms-duckdb).
- **PostgreSQL foreign data wrapper**: foreign tables exp_locations, exp_content and exp_search, IMPORT FOREIGN SCHEMA per content class, qual and LIMIT pushdown. From [GitHub releases](https://github.com/se7enxweb/exponentialcms-pg-fdw/releases), source [exponentialcms-pg-fdw](https://github.com/se7enxweb/exponentialcms-pg-fdw).
- **Exponential Edge (Swift web front end)**: a Vapor server in front of one Exponential installation or a cluster: SSR with Leaf, static pages renewed by the publish webhook, API and GraphQL routes, image aliases, preview, Valkey/Redis cache, failover between backend nodes. `docker pull ghcr.io/se7enxweb/exponential-edge:0.1.0` from [GitHub Container Registry](https://github.com/se7enxweb/exponential-edge/pkgs/container/exponential-edge), source [exponential-edge](https://github.com/se7enxweb/exponential-edge).
- **The Exponential app**: read, edit and administer any Exponential site; eight apps from one specification: Flutter, the web (PWA), SwiftUI, WinUI 3, Qt for KDE, GTK for GNOME, Jetpack Compose and Haiku. From [GitHub releases](https://github.com/se7enxweb/exponential-app/releases), source [exponential-app](https://github.com/se7enxweb/exponential-app).
- **fork-exponential**: forks the official Exponential repositories into a GitHub organization or user account, keeps the forks in sync and reports how far each is ahead or behind; a PHP 8.0 to 8.6 command line tool. From [Packagist](https://packagist.org/packages/se7enxweb/fork-exponential), source [fork-exponential](https://github.com/se7enxweb/fork-exponential).

<img referrerpolicy="no-referrer-when-downgrade" src="https://static.scarf.sh/a.png?x-pxid=869297bb-1dda-405a-a9e2-5536a4422dde" alt="" />

## License

Available under the MIT License, the GNU Lesser General Public License v2.1 or later, or the GNU General Public
License v2.0 or later, at your choice: `MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later`.

Copyright (c) 2026 7x (se7enx.com); Copyright (C) Exponential Foundation and 7x. See [LICENSING.md](LICENSING.md)
and the license texts [LICENSE-MIT](LICENSE-MIT), [LICENSE-LGPL-2.1-or-later](LICENSE-LGPL-2.1-or-later) and
[LICENSE-GPL-2.0-or-later](LICENSE-GPL-2.0-or-later).

The peer packages this one works with (`@exponentialcms/client`, React, Vue) come under their own licenses, which
apply to them as you install them.
