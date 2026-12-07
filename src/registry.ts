/**
 * The invalidation registry: queries register the cache tags of their last answer and a way to refetch; a batch of
 * events (or a gap) invalidates exactly the entries whose tags it names.
 */

/**
 * The tag every answer of the API carries and a cache clear purges: a query registered with it is invalidated by
 * every `clear` event.
 *
 * @example
 * ```ts
 * import { ALL_TAG } from '@exponentialcms/realtime';
 *
 * realtime.invalidate([ALL_TAG]); // every query that carries ez-all
 * ```
 */
export const ALL_TAG = 'ez-all';

const TAG = /^[a-z-]+\d*$/;

/**
 * The tags of a list that have the form of a cache tag (lower-case letters and dashes, then digits), without
 * duplicates: `c312`, `l868`, `pl2`, `dq`, `lay12`, `ez-all`.
 *
 * @param tags - Any list.
 *
 * @example
 * ```ts
 * import { cleanTags } from '@exponentialcms/realtime';
 *
 * cleanTags(['c1', 'c1', '<b>', 'lay12']); // ['c1', 'lay12']
 * ```
 */
export function cleanTags(tags: Iterable<unknown> | null | undefined): string[] {
  const out = new Set<string>();
  for (const tag of tags ?? []) {
    if (typeof tag === 'string' && TAG.test(tag)) {
      out.add(tag);
    }
  }
  return [...out];
}

/**
 * Why entries were invalidated: `event` (events of the journal named their tags), `gap` (the connection may have
 * missed events: everything), `reset` (the server or the relay said it lost the position: everything) or `manual`.
 *
 * @example
 * ```ts
 * import type { InvalidationReason } from '@exponentialcms/realtime';
 *
 * const reason: InvalidationReason = 'gap';
 * ```
 */
export type InvalidationReason = 'event' | 'gap' | 'reset' | 'manual';

/**
 * One batch of invalidation: the tags of its events (or `all`), the events, and why. `matches(tags)` says whether
 * an answer with these cache tags is stale.
 *
 * @example
 * ```ts
 * realtime.onInvalidate((batch) => {
 *   if (batch.matches(page.cacheTags)) location.reload();
 * });
 * ```
 */
export interface InvalidationBatch<TEvent = unknown> {
  /** Everything is stale (a gap, a reset, a cache clear). */
  readonly all: boolean;
  readonly tags: ReadonlySet<string>;
  readonly events: readonly TEvent[];
  readonly reason: InvalidationReason;
  /** Whether an answer with these cache tags is stale. An answer without tags is stale only when `all` is. */
  matches(tags: readonly string[] | null | undefined): boolean;
}

/**
 * Makes an invalidation batch.
 *
 * @param tags - The tags (`ez-all` among them makes the batch `all`).
 * @param reason - Why.
 * @param events - The events behind it.
 *
 * @example
 * ```ts
 * import { createBatch } from '@exponentialcms/realtime';
 *
 * const batch = createBatch(['c312', 'dq'], 'manual');
 * batch.matches(['ez-all', 'c312']); // true
 * batch.matches(['ez-all', 'c5']);   // false
 * ```
 */
export function createBatch<TEvent = unknown>(tags: Iterable<string>, reason: InvalidationReason, events: readonly TEvent[] = []): InvalidationBatch<TEvent> {
  const set = new Set(cleanTags(tags));
  const all = reason === 'gap' || reason === 'reset' || set.has(ALL_TAG);
  return {
    all,
    tags: set,
    events,
    reason,
    matches(entryTags) {
      if (all) {
        return true;
      }
      for (const tag of entryTags ?? []) {
        if (set.has(tag)) {
          return true;
        }
      }
      return false;
    },
  };
}

/**
 * An entry of the registry: the cache tags of what a query shows (a list, or a function read at match time) and what
 * to do when they are stale.
 *
 * @example
 * ```ts
 * import { InvalidationEntry } from '@exponentialcms/realtime';
 *
 * const entry: InvalidationEntry = { tags: result.cacheTags, invalidate: () => void refetch() };
 * ```
 */
export interface InvalidationEntry {
  tags: readonly string[] | (() => readonly string[] | null | undefined);
  invalidate(batch: InvalidationBatch): void;
}

/**
 * The handle of a registered entry: change its tags (after a refetch brought new ones), or leave.
 *
 * @example
 * ```ts
 * const registration = registry.register({ tags: [], invalidate: refetch });
 * registration.update(result.cacheTags);
 * registration.unregister();
 * ```
 */
export interface Registration {
  update(tags: readonly string[] | null | undefined): void;
  unregister(): void;
}

/**
 * The registry itself (see {@link createInvalidationRegistry}).
 *
 * @example
 * ```ts
 * import { InvalidationRegistry, createInvalidationRegistry } from '@exponentialcms/realtime';
 *
 * const registry: InvalidationRegistry = createInvalidationRegistry();
 * ```
 */
export interface InvalidationRegistry {
  register(entry: InvalidationEntry): Registration;
  /** Invalidates the entries the batch matches, each once; returns how many. */
  invalidate(batch: InvalidationBatch): number;
  /** The entries registered. */
  readonly size: number;
}

interface Slot {
  entry: InvalidationEntry;
  tags: string[] | undefined;
}

/**
 * Makes a registry. Entries with a list of tags are indexed (tag -> entries), so an event costs the number of its
 * tags, not the number of queries; entries with a function are read at match time. An entry that throws does not
 * keep the others from running.
 *
 * @example
 * ```ts
 * import { createBatch, createInvalidationRegistry } from '@exponentialcms/realtime';
 *
 * const registry = createInvalidationRegistry();
 * const article = registry.register({ tags: ['ez-all', 'c312', 'l868'], invalidate: () => console.log('refetch') });
 * registry.invalidate(createBatch(['c312', 'dq'], 'event')); // 1, and "refetch"
 * article.unregister();
 * ```
 */
export function createInvalidationRegistry(onError: (error: unknown) => void = () => undefined): InvalidationRegistry {
  const slots = new Set<Slot>();
  const index = new Map<string, Set<Slot>>();
  const dynamic = new Set<Slot>();

  const unindex = (slot: Slot): void => {
    for (const tag of slot.tags ?? []) {
      const set = index.get(tag);
      set?.delete(slot);
      if (set && set.size === 0) {
        index.delete(tag);
      }
    }
  };
  const reindex = (slot: Slot, tags: readonly string[]): void => {
    unindex(slot);
    slot.tags = cleanTags(tags);
    for (const tag of slot.tags) {
      let set = index.get(tag);
      if (!set) {
        set = new Set();
        index.set(tag, set);
      }
      set.add(slot);
    }
  };

  return {
    register(entry) {
      const slot: Slot = { entry, tags: undefined };
      slots.add(slot);
      if (typeof entry.tags === 'function') {
        dynamic.add(slot);
      } else {
        reindex(slot, entry.tags);
      }
      return {
        update(tags) {
          if (!slots.has(slot)) {
            return;
          }
          dynamic.delete(slot);
          reindex(slot, tags ?? []);
        },
        unregister() {
          slots.delete(slot);
          dynamic.delete(slot);
          unindex(slot);
        },
      };
    },
    invalidate(batch) {
      const hit = new Set<Slot>();
      if (batch.all) {
        for (const slot of slots) {
          hit.add(slot);
        }
      } else {
        for (const tag of batch.tags) {
          for (const slot of index.get(tag) ?? []) {
            hit.add(slot);
          }
        }
        for (const slot of dynamic) {
          if (typeof slot.entry.tags === 'function') {
            let tags: readonly string[] | null | undefined;
            try {
              tags = slot.entry.tags();
            } catch (error) {
              onError(error);
              continue;
            }
            if (batch.matches(tags)) {
              hit.add(slot);
            }
          }
        }
      }
      for (const slot of hit) {
        try {
          slot.entry.invalidate(batch);
        } catch (error) {
          onError(error);
        }
      }
      return hit.size;
    },
    get size() {
      return slots.size;
    },
  };
}
