import type { WebhookEndpointEntity } from '@eudiplo/sdk-core';

/** An event EUDIPLO can send to a webhook endpoint. */
export type WebhookEvent = NonNullable<WebhookEndpointEntity['events']>[number];

/** The events, in the order the form and the endpoint page list them. */
export const WEBHOOK_EVENT_OPTIONS: readonly {
  value: WebhookEvent;
  label: string;
  /** Sent to an endpoint that lists no events. */
  byDefault: boolean;
}[] = [
  { value: 'presentation.result', label: 'Presentation result', byDefault: true },
  { value: 'credential.notification', label: 'Issuance notification', byDefault: true },
  { value: 'session.cancelled', label: 'Session cancelled', byDefault: true },
  { value: 'credentials.revoked', label: 'Credentials revoked', byDefault: true },
  { value: 'session.fetched', label: 'Session fetched by the wallet', byDefault: false },
  { value: 'session.expired', label: 'Session expired', byDefault: false },
  {
    value: 'credentials.status_changed',
    label: 'Credential status changed (any change, with reason)',
    byDefault: false,
  },
  {
    value: 'deferred.pending',
    label: 'Deferred issuance started (with transaction ID)',
    byDefault: false,
  },
  { value: 'deferred.completed', label: 'Deferred credential issued', byDefault: false },
  { value: 'deferred.failed', label: 'Deferred issuance failed', byDefault: false },
  { value: 'deferred.approved', label: 'Deferred issuance approved', byDefault: false },
  { value: 'deferred.rejected', label: 'Deferred issuance rejected', byDefault: false },
  {
    value: 'deferred.delivered',
    label: 'Deferred credential fetched by the wallet',
    byDefault: false,
  },
];

/** The labels of the default events, for hints. */
export const DEFAULT_WEBHOOK_EVENT_LABELS = WEBHOOK_EVENT_OPTIONS.filter((o) => o.byDefault)
  .map((o) => o.label.toLowerCase())
  .join(', ');

/** The label of an event; the event itself when it is unknown. */
export function webhookEventLabel(event: string): string {
  return WEBHOOK_EVENT_OPTIONS.find((o) => o.value === event)?.label ?? event;
}

/**
 * Whether the endpoint lists its events without this one, so it does not
 * receive it. An endpoint without events gets the default ones.
 */
export function leavesOutWebhookEvent(
  endpoint: { events?: readonly string[] | null } | undefined,
  event: WebhookEvent
): boolean {
  return !!endpoint?.events?.length && !endpoint.events.includes(event);
}

/**
 * The default events that the endpoint's own list leaves out, so it no longer
 * receives them; none for an endpoint without events.
 */
export function leftOutDefaultEvents(
  events: readonly string[] | null | undefined
): typeof WEBHOOK_EVENT_OPTIONS {
  if (!events?.length) return [];
  return WEBHOOK_EVENT_OPTIONS.filter((o) => o.byDefault && !events.includes(o.value));
}
