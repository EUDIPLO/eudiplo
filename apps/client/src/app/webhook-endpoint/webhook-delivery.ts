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
export const WEBHOOK_EVENT_REDELIVER_ROLES: Role[] = SESSION_CHANGER_ROLES;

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
