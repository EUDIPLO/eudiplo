import type { WebhookEventDto } from '@eudiplo/sdk-core';
import type { Role } from '../services/role-grants';
import { SESSION_CHANGER_ROLES, SESSION_READER_ROLES } from '../session-management/session-roles';

/**
 * Reading webhook events needs the roles that read their sessions
 * (`GET /api/webhook-events`).
 */
export const WEBHOOK_EVENT_READ_ROLES: Role[] = SESSION_READER_ROLES;

/**
 * Sending an event again needs the roles that cancel sessions of its type
 * (`POST /api/webhook-events/{id}/redeliver`).
 */
const WEBHOOK_EVENT_REDELIVER_ROLES: Role[] = SESSION_CHANGER_ROLES;

/**
 * The roles that may send this event again: those of its session type where
 * the event names it, otherwise either side's.
 */
export function redeliverRolesFor(type: WebhookEventDto['type']): Role[] {
  switch (type) {
    case 'presentation.result':
      return ['presentation:request'];
    case 'credential.notification':
    case 'credentials.revoked':
      return ['issuance:offer'];
    default:
      return WEBHOOK_EVENT_REDELIVER_ROLES;
  }
}

export type WebhookDeliveryStatus = WebhookEventDto['delivery']['status'];

/** The delivery state of an event as words, since its chip does not rely on colour. */
export function deliveryStatusLabel(status: WebhookDeliveryStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending';
    case 'delivered':
      return 'Delivered';
    case 'failed':
      return 'Failed';
  }
}

/** The badge class of a delivery state, from the page's shared tones. */
export function deliveryStatusClass(status: WebhookDeliveryStatus): string {
  switch (status) {
    case 'pending':
      return 'status-warning';
    case 'delivered':
      return 'status-active';
    case 'failed':
      return 'status-danger';
  }
}

/** A count with its noun, such as "1 event" or "3 events". */
export function countEvents(count: number): string {
  return `${count} ${count === 1 ? 'event' : 'events'}`;
}

/** Why a pending event has not gone out yet. */
export type PendingDelivery =
  /** An earlier pending event of the endpoint goes first. */
  | { kind: 'waits'; sequence: number }
  /** It failed and is retried at `at`. */
  | { kind: 'retry'; at: string }
  /**
   * Due: the delivery job sends it on its next run, unless an earlier
   * pending event the caller may not list goes first (`maybeBehind`).
   */
  | { kind: 'due'; maybeBehind: boolean }
  /** Deliveries to the endpoint are paused. */
  | { kind: 'held' };

/**
 * Why each pending event of the list has not gone out yet, by `event_id`.
 * The events of an endpoint go out in sequence order, so an event waits
 * behind the first earlier pending one; `events` are oldest first.
 * @param pendingTotal the endpoint's pending events, also those the caller
 * may not list; undefined when unknown or when later pages are still to be
 * read. When more than the listed ones, the first listed one may wait
 * behind one of them.
 */
export function pendingDeliveries(
  events: readonly WebhookEventDto[],
  now: number,
  pendingTotal?: number
): Map<string, PendingDelivery> {
  const listed = events.filter((event) => event.delivery.status === 'pending').length;
  const maybeBehind = pendingTotal !== undefined && pendingTotal > listed;
  const reasons = new Map<string, PendingDelivery>();
  let first: number | undefined;
  for (const event of events) {
    if (event.delivery.status !== 'pending') continue;
    const at = event.delivery.nextAttemptAt;
    if (!at) {
      reasons.set(event.event_id, { kind: 'held' });
    } else if (first !== undefined && first < event.sequence) {
      reasons.set(event.event_id, { kind: 'waits', sequence: first });
    } else if (Date.parse(at) > now) {
      reasons.set(event.event_id, { kind: 'retry', at });
    } else {
      reasons.set(event.event_id, { kind: 'due', maybeBehind });
    }
    first ??= event.sequence;
  }
  return reasons;
}
