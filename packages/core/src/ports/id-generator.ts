/**
 * Port: creates new IDs.
 *
 * Core cannot create a UUID itself: that needs a platform API (node:crypto), which the
 * dependency rule keeps out. So it asks for one. The adapter in packages/infrastructure makes
 * UUIDv7s: they start with a timestamp, so new rows land at the end of a B-tree index instead
 * of at random places in it, which keeps inserts fast and the index compact.
 *
 * IDs are created by the application, not by a database default, so an entity has its ID
 * before it is saved, and a delivery and its first event can be built together in memory.
 */
export interface IdGenerator {
  /** A new, globally unique ID. The caller brands it, e.g. `toDeliveryId(ids.newId())`. */
  newId(): string;
}
