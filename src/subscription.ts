/**
 * The subscription this package opens, the messages a transport yields, and the reading of a `next` payload.
 */
import { tagsForEvent, type ContentEvent } from '@exponentialcms/client';
import { cleanTags } from './registry.js';

/**
 * The core kinds of the journal, and `clear`, which a subscription gets only when it names it. The default of
 * {@link SubscriptionOptions.kinds}.
 *
 * @example
 * ```ts
 * import { DEFAULT_KINDS, buildSubscription } from '@exponentialcms/realtime';
 *
 * // every default kind except moves
 * const request = buildSubscription({ kinds: DEFAULT_KINDS.filter((kind) => kind !== 'move') });
 * ```
 */
export const DEFAULT_KINDS: readonly string[] = ['publish', 'update', 'trash', 'delete', 'move', 'hide', 'reveal', 'mutation', 'clear'];

/**
 * What to subscribe to. Every value goes to the server as a GraphQL variable, never into the document.
 *
 * @example
 * ```ts
 * import { SubscriptionOptions } from '@exponentialcms/realtime';
 *
 * const subscription: SubscriptionOptions = {
 *   kinds: ['publish', 'update', 'trash', 'delete', 'move', 'hide', 'reveal', 'clear'],
 *   extraKinds: ['layout.publish'],  // needs [GraphQLSettings] LayoutEditor=enabled on the site
 *   subtreeId: 2,
 * };
 * ```
 */
export interface SubscriptionOptions {
  /** The kinds (default {@link DEFAULT_KINDS}). */
  kinds?: readonly string[];
  /** Kinds of packages, as the journal names them (`layout.publish`): sent as enum values (`layout_publish`). */
  extraKinds?: readonly string[];
  /** Only content of these classes. */
  classes?: readonly string[];
  /** Only content at or below this node. */
  subtreeId?: number;
  /** Ask for the server's purgeTags (Exponential 6.0.15 and later; default true). */
  purgeTags?: boolean;
}

/**
 * A subscription document and its variables.
 *
 * @example
 * ```ts
 * import { buildSubscription } from '@exponentialcms/realtime';
 *
 * const { document, variables } = buildSubscription({ subtreeId: 60 });
 * ```
 */
export interface SubscriptionRequest {
  document: string;
  variables: Record<string, unknown>;
}

/**
 * The name of a kind in the GraphQL enum ContentEventKind: every dot an underscore (`layout.publish` ->
 * `layout_publish`). Anything that cannot be an enum value is refused.
 *
 * @param kind - A kind of the journal.
 *
 * @example
 * ```ts
 * import { kindEnumName } from '@exponentialcms/realtime';
 *
 * kindEnumName('layout.publish'); // 'layout_publish'
 * kindEnumName('publish');        // 'publish'
 * ```
 */
export function kindEnumName(kind: string): string {
  const name = kind.replace(/\./g, '_');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new TypeError(`Not an event kind: ${JSON.stringify(kind)}`);
  }
  return name;
}

const ID_FIELDS = 'id event objectId nodeIds mainNodeId parentNodeIds oldParentNodeId newParentNodeId objectIds';

/**
 * The subscription document of the options: `contentEvents` with the filters given, the ids of each event and, by
 * default, its `purgeTags`. Values are variables.
 *
 * @param options - See {@link SubscriptionOptions}.
 *
 * @example
 * ```ts
 * import { buildSubscription } from '@exponentialcms/realtime';
 *
 * const { document, variables } = buildSubscription({ classes: ['article'] });
 * // subscription Realtime($events: [ContentEventKind!], $classes: [String!]) { contentEvents(events: $events, classes: $classes) { ... purgeTags } }
 * ```
 */
export function buildSubscription(options: SubscriptionOptions = {}): SubscriptionRequest {
  const kinds = [...new Set([...(options.kinds ?? DEFAULT_KINDS), ...(options.extraKinds ?? [])].map(kindEnumName))];
  const declarations = ['$events: [ContentEventKind!]'];
  const args = ['events: $events'];
  const variables: Record<string, unknown> = { events: kinds };
  if (options.classes && options.classes.length > 0) {
    declarations.push('$classes: [String!]');
    args.push('classes: $classes');
    variables['classes'] = [...options.classes];
  }
  if (options.subtreeId !== undefined) {
    if (!Number.isInteger(options.subtreeId) || options.subtreeId < 1) {
      throw new TypeError('subtreeId must be a node id');
    }
    declarations.push('$subtreeId: Int');
    args.push('subtreeId: $subtreeId');
    variables['subtreeId'] = options.subtreeId;
  }
  const fields = options.purgeTags === false ? ID_FIELDS : `${ID_FIELDS} purgeTags`;
  return {
    document: `subscription Realtime(${declarations.join(', ')}) { contentEvents(${args.join(', ')}) { ${fields} } }`,
    variables,
  };
}

/**
 * An event as this package passes it on: its position in the journal (`id`, the SSE id: resume with it), its kind,
 * the cache tags it made stale (the server's purgeTags and the tags of its ids), and the event as it came.
 *
 * @example
 * ```ts
 * import { RealtimeEvent } from '@exponentialcms/realtime';
 *
 * realtime.onEvent((event: RealtimeEvent) => console.log(event.kind, event.tags, event.id));
 * ```
 */
export interface RealtimeEvent {
  id: string | undefined;
  kind: string;
  tags: string[];
  event: Partial<ContentEvent> & { event: string };
}

/**
 * A message of a transport: the connection is `open`, an `event` arrived, or the server said it lost the position
 * (`reset`: invalidate everything).
 *
 * @example
 * ```ts
 * import { TransportMessage } from '@exponentialcms/realtime';
 *
 * const message: TransportMessage = { type: 'open' };
 * ```
 */
export type TransportMessage =
  | { type: 'open' }
  | { type: 'event'; event: RealtimeEvent }
  | { type: 'reset'; reason: string };

/**
 * What a transport is given for one connection.
 *
 * @example
 * ```ts
 * import { buildSubscription } from '@exponentialcms/realtime';
 *
 * for await (const message of transport.connect({ ...buildSubscription(), lastEventId: undefined, signal, onPosition: () => {} })) {
 *   console.log(message.type);
 * }
 * ```
 */
export interface ConnectOptions extends SubscriptionRequest {
  /** Resume after this position (Last-Event-ID). */
  lastEventId: string | undefined;
  signal: AbortSignal;
  /** The server moved the position without an event (a heartbeat or the end of a stream with an id). */
  onPosition(id: string): void;
}

/**
 * A way to the server: each call of `connect` is one connection; it yields messages until the server ends it (the
 * generator returns) or it fails (it throws a {@link RealtimeError}).
 *
 * @example
 * ```ts
 * import { RealtimeTransport, sseTransport } from '@exponentialcms/realtime';
 *
 * const transport: RealtimeTransport = sseTransport({ url: 'https://www.example.com/api/graphql/subscribe' });
 * ```
 */
export interface RealtimeTransport {
  readonly name: string;
  /** The end point (its address), so tabs share a connection only to the same one. */
  readonly scope?: string;
  connect(options: ConnectOptions): AsyncIterable<TransportMessage>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The event of a `next` payload (`{ data: { contentEvents: {...} } }`, whatever the root field is called), with its
 * tags; `undefined` when the payload has none.
 *
 * @param payload - The parsed JSON of a `next`.
 * @param id - Its SSE id.
 *
 * @example
 * ```ts
 * import { eventFromPayload } from '@exponentialcms/realtime';
 *
 * eventFromPayload({ data: { contentEvents: { event: 'publish', objectId: 5, purgeTags: ['c5', 'dq'] } } }, '3.120');
 * // { id: '3.120', kind: 'publish', tags: ['c5', 'dq'], event: {...} }
 * ```
 */
export function eventFromPayload(payload: unknown, id: string | undefined): RealtimeEvent | undefined {
  if (!isRecord(payload) || !isRecord(payload['data'])) {
    return undefined;
  }
  for (const value of Object.values(payload['data'])) {
    if (isRecord(value) && typeof value['event'] === 'string') {
      const event = value as Partial<ContentEvent> & { event: string };
      return { id, kind: event.event, tags: cleanTags(tagsForEvent(event)), event };
    }
  }
  return undefined;
}
