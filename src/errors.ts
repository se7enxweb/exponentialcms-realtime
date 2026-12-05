/**
 * The error of a realtime connection: what went wrong (`code`), whether trying again can help (`retryable`), how long
 * the server asked to wait (`retryAfterMs`), and whether it happened before the connection was open (`phase`).
 */

/**
 * The phase a connection failed in: `connect` (before the server accepted the subscription) or `stream` (after).
 *
 * @example
 * ```ts
 * import type { RealtimeErrorPhase } from '@exponentialcms/realtime';
 *
 * const phase: RealtimeErrorPhase = 'connect';
 * ```
 */
export type RealtimeErrorPhase = 'connect' | 'stream';

/**
 * A failed realtime connection. `code` is the server's `extensions.code` where it sent one (`FORBIDDEN`, `DISABLED`,
 * `SUBSCRIPTION_LIMIT`, `UNAUTHORIZED`, `BAD_USER_INPUT`), or one of this package: `NETWORK`, `HTTP`,
 * `INVALID_RESPONSE`, `WS_CLOSED`, `WS_UNAVAILABLE`, `ACK_TIMEOUT`, `GRAPHQL`, `INSECURE_URL`.
 *
 * @example
 * ```ts
 * import { RealtimeError } from '@exponentialcms/realtime';
 *
 * realtime.onStatus((status) => {
 *   if (status === 'failed' && realtime.error instanceof RealtimeError && realtime.error.code === 'FORBIDDEN') {
 *     console.warn('This site does not let visitors subscribe (AnonymousSubscriptions=disabled).');
 *   }
 * });
 * ```
 */
export class RealtimeError extends Error {
  readonly code: string;
  readonly status: number | undefined;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;
  readonly phase: RealtimeErrorPhase;

  constructor(
    code: string,
    message: string,
    options: { status?: number | undefined; retryable?: boolean; retryAfterMs?: number | undefined; phase?: RealtimeErrorPhase; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'RealtimeError';
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.retryAfterMs = options.retryAfterMs;
    this.phase = options.phase ?? 'connect';
  }
}

/**
 * Whether an error is a realtime error that trying again cannot fix (a refusal: 400, 403, 404, 405, a bad URL).
 *
 * @param error - Anything thrown.
 *
 * @example
 * ```ts
 * import { isFatalRealtimeError } from '@exponentialcms/realtime';
 *
 * if (isFatalRealtimeError(realtime.error)) showOfflineBanner();
 * ```
 */
export function isFatalRealtimeError(error: unknown): error is RealtimeError {
  return error instanceof RealtimeError && !error.retryable;
}
