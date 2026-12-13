/**
 * Delivery: one channel of one notification, and the only object allowed to change a status.
 *
 * This is an *aggregate* (a domain-driven design term): an object that protects its own rules.
 * Its status is private, and `transitionTo` is the only way to change it. That one method does
 * three things together: checks the move against the state machine, changes the status, and
 * records the DeliveryEvent describing the change. Because no code path does one without the
 * others, "every status change writes a delivery_events row" (hard rule 5) holds by
 * construction, not by everyone remembering.
 *
 * The repository's `save` then writes the new status and the recorded events in one go.
 */
import type {
  DeliveryEventId,
  DeliveryId,
  NotificationId,
  OrganizationId,
  TemplateVersionId,
} from '../shared/ids.js';
import type { Channel } from './channel.js';
import { assertTransition, DeliveryStatus } from './delivery-status.js';

/** One row of the delivery's timeline (the `delivery_events` table). Never changed once written. */
export interface DeliveryEvent {
  readonly id: DeliveryEventId;
  readonly organizationId: OrganizationId;
  readonly deliveryId: DeliveryId;
  /** null only for the first event, when the delivery is created. */
  readonly fromStatus: DeliveryStatus | null;
  readonly toStatus: DeliveryStatus;
  readonly reason: string;
  readonly createdAt: Date;
}

/**
 * What a caller supplies with every status change. The ID and time come from the IdGenerator
 * and Clock ports, passed in rather than created here: core cannot generate UUIDs or read the
 * system clock without a platform API, and tests can pin both to fixed values.
 */
export interface StatusChange {
  readonly eventId: DeliveryEventId;
  /** Why it happened, in words a person reads on the timeline: "provider timeout, retry 2 of 5". */
  readonly reason: string;
  readonly at: Date;
  /**
   * The machine-readable why ('missing_contact', 'smtp_550'), required when moving to a failure
   * status and refused for any other. `reason` is for people and may change wording; this is
   * what code, filters and the API compare.
   */
  readonly errorCode?: string;
}

/** Everything a delivery holds. Repositories read it to write a row and build it back from one. */
export interface DeliverySnapshot {
  readonly id: DeliveryId;
  readonly organizationId: OrganizationId;
  readonly notificationId: NotificationId;
  readonly channel: Channel;
  readonly status: DeliveryStatus;
  /** The exact template version it is rendered with. Versions are immutable (plan Section 6). */
  readonly templateVersionId: TemplateVersionId;
  /** The provider that handled it, once one has (M4). */
  readonly provider: string | null;
  /**
   * Why it is in a failure status (FAILED, RETRY_WAITING, DEAD_LETTER), e.g. 'missing_contact';
   * null in every other status. It describes the CURRENT status, so leaving a failure status
   * clears it. A CHECK in the database holds the same rule.
   */
  readonly errorCode: string | null;
  /** When it should be sent; null means as soon as possible. */
  readonly scheduledAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What creating a new delivery needs. Status, provider and timestamps are decided here, not by the caller. */
export interface NewDelivery {
  readonly id: DeliveryId;
  readonly organizationId: OrganizationId;
  readonly notificationId: NotificationId;
  readonly channel: Channel;
  readonly templateVersionId: TemplateVersionId;
  readonly scheduledAt: Date | null;
}

const CREATED_REASON = 'created';

/**
 * The statuses a delivery is in because something went wrong; each one carries an error code.
 * RETRY_WAITING and DEAD_LETTER are unused until M6, but listed now so the rule (and the
 * database CHECK that mirrors it) does not have to change when they arrive.
 */
const FAILURE_STATUSES: ReadonlySet<DeliveryStatus> = new Set([
  DeliveryStatus.FAILED,
  DeliveryStatus.RETRY_WAITING,
  DeliveryStatus.DEAD_LETTER,
]);

export class Delivery {
  #state: DeliverySnapshot;
  /**
   * The version the database holds for this delivery, as far as this copy knows; null if it has
   * never been saved. Every save adds 1, and the repository updates the row only if it still has
   * this version (optimistic concurrency). Without it, two workers holding copies of the same
   * delivery could each save and the second would overwrite the first one's change unnoticed.
   *
   * Why a version number and not the status: statuses repeat (PROCESSING → RETRY_WAITING →
   * PROCESSING), so a copy loaded at the first PROCESSING would still match at the second one
   * and overwrite a newer attempt (the ABA problem). A version only ever grows, so it cannot.
   */
  #savedVersion: number | null;
  /** Events recorded since the last save, waiting to be written with it. */
  #unsavedEvents: DeliveryEvent[];

  // Private: the only ways to get a Delivery are create (new) and restore (loaded), so no code
  // can build one in an arbitrary state.
  private constructor(
    state: DeliverySnapshot,
    savedVersion: number | null,
    unsavedEvents: DeliveryEvent[],
  ) {
    this.#state = state;
    this.#savedVersion = savedVersion;
    this.#unsavedEvents = unsavedEvents;
  }

  /**
   * A brand-new delivery. It starts SCHEDULED when it has a send time and PENDING otherwise, and
   * its first timeline event (null → that status) is recorded now, so the timeline has no gap
   * at the start.
   */
  static create(input: NewDelivery, created: Omit<StatusChange, 'reason'>): Delivery {
    const status = input.scheduledAt === null ? DeliveryStatus.PENDING : DeliveryStatus.SCHEDULED;
    // Fields are picked one by one instead of spreading `input`: TypeScript accepts an argument
    // that has extra properties, and a spread would copy them into the delivery's state.
    const state: DeliverySnapshot = {
      id: input.id,
      organizationId: input.organizationId,
      notificationId: input.notificationId,
      channel: input.channel,
      templateVersionId: input.templateVersionId,
      scheduledAt: input.scheduledAt,
      status,
      provider: null,
      errorCode: null,
      createdAt: created.at,
      updatedAt: created.at,
    };
    const firstEvent: DeliveryEvent = {
      id: created.eventId,
      organizationId: input.organizationId,
      deliveryId: input.id,
      fromStatus: null,
      toStatus: status,
      reason: CREATED_REASON,
      createdAt: created.at,
    };
    return new Delivery(state, null, [firstEvent]);
  }

  /**
   * A delivery loaded from storage, at the version stored with it. Nothing is unsaved.
   *
   * The version is passed beside the snapshot, not inside it: it is bookkeeping for saving, not
   * a fact about the delivery, and no domain rule reads it.
   */
  static restore(snapshot: DeliverySnapshot, version: number): Delivery {
    return new Delivery(snapshot, version, []);
  }

  get id(): DeliveryId {
    return this.#state.id;
  }

  get organizationId(): OrganizationId {
    return this.#state.organizationId;
  }

  get status(): DeliveryStatus {
    return this.#state.status;
  }

  /** A read-only copy of the current state. Changing it changes nothing here. */
  snapshot(): DeliverySnapshot {
    return { ...this.#state };
  }

  /**
   * Moves the delivery to `to` and records the event, or throws and changes nothing:
   * InvalidDeliveryTransitionError for a move the lifecycle does not have, a plain Error for a
   * missing or unexpected error code (a caller bug). Both checks come first on purpose: if one
   * threw halfway through, the object would be left with a new status and no event.
   */
  transitionTo(to: DeliveryStatus, change: StatusChange): void {
    const from = this.#state.status;
    assertTransition(from, to);
    const errorCode = change.errorCode ?? null;
    // Enforced here, at the one place statuses change, so a FAILED delivery can never be saved
    // without saying why; the API's answer (and a replay of it) depends on that code.
    if (FAILURE_STATUSES.has(to) !== (errorCode !== null)) {
      throw new Error(
        FAILURE_STATUSES.has(to)
          ? `Moving to ${to} needs an error code`
          : `Moving to ${to} takes no error code (got '${String(errorCode)}')`,
      );
    }

    this.#state = { ...this.#state, status: to, errorCode, updatedAt: change.at };
    this.#unsavedEvents.push({
      id: change.eventId,
      organizationId: this.#state.organizationId,
      deliveryId: this.#state.id,
      fromStatus: from,
      toStatus: to,
      reason: change.reason,
      createdAt: change.at,
    });
  }

  /**
   * Records which provider is sending this delivery (deliveries.provider), so the dashboard and
   * support can see who was asked. Only while PROCESSING: that is the moment a provider is
   * chosen, and a provider on a delivery that never reached one would be a lie. Not a status
   * change, so no event: the attempt row (delivery_attempts.provider) is the provider's record.
   */
  assignProvider(provider: string): void {
    if (this.#state.status !== DeliveryStatus.PROCESSING) {
      throw new Error(
        `A provider can only be assigned while PROCESSING, not ${this.#state.status}`,
      );
    }
    this.#state = { ...this.#state, provider };
  }

  /** null means the delivery has never been saved, so saving it is an insert. */
  get savedVersion(): number | null {
    return this.#savedVersion;
  }

  get unsavedEvents(): readonly DeliveryEvent[] {
    return [...this.#unsavedEvents];
  }

  /**
   * Called by the repository after it wrote the row (at `version`) and the events. The next save
   * then expects that version in the database and writes only events recorded after this point.
   * Without it, a second save would fail the version check and insert the same events again.
   */
  markSaved(version: number): void {
    this.#savedVersion = version;
    this.#unsavedEvents = [];
  }
}
