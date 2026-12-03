/**
 * The events EUDIPLO posts to a session webhook. Each delivery carries its
 * event as `type`, and a webhook may list the events it wants in `events`.
 */
export const WebhookEvent = {
    /** A presentation finished (`completed` or `failed`); the answer may carry a `redirectUri`. */
    PresentationResult: "presentation.result",
    /** A wallet sent an OID4VCI notification (`credential_accepted`, `credential_failure`, `credential_deleted`). */
    CredentialNotification: "credential.notification",
    /** An operator cancelled the session. */
    SessionCancelled: "session.cancelled",
    /** Credentials were revoked with the wallet unit they were bound to. */
    CredentialsRevoked: "credentials.revoked",
    /**
     * A wallet fetched the presentation request, or received the credentials
     * of an offer and has not sent its notification yet.
     */
    SessionFetched: "session.fetched",
    /** The session cleanup marked an unfinished session as expired. */
    SessionExpired: "session.expired",
    /**
     * The status of issued credentials changed: through the API, a bulk
     * revocation or automatically (replaced, wallet unit revoked, disclosure
     * policy changed).
     */
    CredentialsStatusChanged: "credentials.status_changed",
    /**
     * Issuance was deferred: a deferred transaction was created and the
     * wallet received its `transaction_id`.
     */
    DeferredPending: "deferred.pending",
    /** The credential of a deferred transaction was issued and waits for the wallet. */
    DeferredCompleted: "deferred.completed",
    /** A deferred transaction failed; the wallet receives `credential_request_denied`. */
    DeferredFailed: "deferred.failed",
    /** A person approved the dataset of a deferred transaction. */
    DeferredApproved: "deferred.approved",
    /** A person rejected a deferred transaction. */
    DeferredRejected: "deferred.rejected",
    /** The wallet fetched the credential of a deferred transaction. */
    DeferredDelivered: "deferred.delivered",
} as const;
export type WebhookEvent = (typeof WebhookEvent)[keyof typeof WebhookEvent];

export const WEBHOOK_EVENTS = Object.values(WebhookEvent) as [
    WebhookEvent,
    ...WebhookEvent[],
];

/**
 * The events of a webhook that lists none: the ones EUDIPLO sent before
 * webhooks could choose, so that existing receivers get nothing new.
 */
const DEFAULT_WEBHOOK_EVENTS: readonly WebhookEvent[] = [
    WebhookEvent.PresentationResult,
    WebhookEvent.CredentialNotification,
    WebhookEvent.SessionCancelled,
    WebhookEvent.CredentialsRevoked,
];

/** Whether the webhook receives the event, by its `events` or the default. */
export function wantsWebhookEvent(
    webhook: { events?: readonly WebhookEvent[] | null },
    event: WebhookEvent,
): boolean {
    return (webhook.events ?? DEFAULT_WEBHOOK_EVENTS).includes(event);
}
