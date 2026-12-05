/**
 * @exponentialcms/realtime: live updates for front ends of an Exponential site. One shared connection (SSE, or a
 * WebSocket through Velocity), resumed with Last-Event-ID, and the invalidation of exactly the queries an event made
 * stale, by their cache tags.
 *
 *   import { createRealtime, sseTransport } from '@exponentialcms/realtime';
 *   const realtime = createRealtime({ transport: sseTransport({ url: '/api/realtime' }) });
 *   realtime.register({ tags: result.cacheTags, invalidate: refetch });
 */

export { createRealtime } from './realtime.js';
export type { DevtoolsSink, Realtime, RealtimeOptions, RealtimeStatus, VisibilityLike } from './realtime.js';
export { ALL_TAG, cleanTags, createBatch, createInvalidationRegistry } from './registry.js';
export type { InvalidationBatch, InvalidationEntry, InvalidationReason, InvalidationRegistry, Registration } from './registry.js';
export { DEFAULT_KINDS, buildSubscription, eventFromPayload, kindEnumName } from './subscription.js';
export type { ConnectOptions, RealtimeEvent, RealtimeTransport, SubscriptionOptions, SubscriptionRequest, TransportMessage } from './subscription.js';
export { sseTransport } from './sse.js';
export type { HeadersSource, SseTransportOptions } from './sse.js';
export { WS_PROTOCOL, wsTransport } from './ws.js';
export type { WebSocketConstructor, WebSocketLike, WsTransportOptions } from './ws.js';
export { autoTransport, clientTransport } from './transports.js';
export type { AutoTransportOptions } from './transports.js';
export { createTabCoordinator } from './coordinator.js';
export type { BroadcastChannelLike, CoordinatorHandlers, CoordinatorMessage, LockManagerLike, TabCoordinator, TabCoordinatorOptions } from './coordinator.js';
export { RealtimeError, isFatalRealtimeError } from './errors.js';
export type { RealtimeErrorPhase } from './errors.js';
