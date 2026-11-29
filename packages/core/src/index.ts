/**
 * Public surface of @notifyx/core: the domain (entities, the delivery state machine, use cases
 * and the ports they need). Apps and adapters import from here only, never from inner files.
 *
 * Core depends on nothing outside itself, not even Node.js. Adapters in
 * @notifyx/infrastructure depend on core, never the other way round: that direction is the
 * dependency rule. tsconfig.json's rootDir already stops core reaching outside src/.
 */
export { InvalidDeliveryTransitionError } from './delivery/delivery-errors.js';
export { assertTransition, DeliveryStatus } from './delivery/delivery-status.js';
export { DomainError } from './errors/domain-error.js';
