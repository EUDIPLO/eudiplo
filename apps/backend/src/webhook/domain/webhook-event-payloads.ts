import type { DeferralCause } from "../../issuer/issuance/oid4vci/domain/deferred-transaction-event.js";
import type { DeferredTransactionStatus } from "../../issuer/issuance/oid4vci/domain/deferred-transaction-status.js";
import type {
    Notification,
    SessionData,
} from "../../session/domain/session-data.js";
import type { SessionOutcome } from "../../session/domain/session-outcome.js";
import { SessionStatus } from "../../session/domain/session-state.js";
import { extractRawTokenFromSubmission } from "./raw-token.js";
import type { WebhookConfiguration } from "./webhook-configuration.js";
import { WebhookEvent } from "./webhook-events.js";

/**
 * The fields of each event body, without the envelope (`event_id`,
 * `sequence`, `occurredAt`) that the outbox adds. Each body starts with its
 * `type`.
 */

/** An event body without the envelope; `type` names the event. */
export type WebhookEventPayload = Record<string, unknown> & {
    type: WebhookEvent;
};

/** The caller reference of the session, only when one was set. */
function referenceOf(session: { reference?: string | null }) {
    return session.reference ? { reference: session.reference } : {};
}

/** Terminal status and outcome of a presentation. */
export interface PresentationWebhookResult {
    status: string;
    outcome: SessionOutcome;
}

/**
 * `presentation.result`: the optional credentials, with the raw token of
 * every credential the webhook lists in `includeRawTokensFor`, and
 * `status` and `outcome` when `result` is given.
 */
export function presentationResultPayload(values: {
    webhook: Pick<WebhookConfiguration, "includeRawTokensFor">;
    session: Pick<SessionData, "id" | "reference" | "transaction_data">;
    credentials?: any[];
    rawPresentationPayload?: any;
    result?: PresentationWebhookResult;
}): WebhookEventPayload {
    let credentials = values.credentials;
    const requestedIds = values.webhook.includeRawTokensFor;
    if (credentials && requestedIds?.length && values.rawPresentationPayload) {
        const rawPayload = values.rawPresentationPayload;
        credentials = credentials.map((cred) =>
            requestedIds.includes(cred.id)
                ? {
                      ...cred,
                      rawToken: extractRawTokenFromSubmission(
                          cred.id,
                          rawPayload,
                      ),
                  }
                : cred,
        );
    }
    return {
        type: WebhookEvent.PresentationResult,
        ...(values.result
            ? { status: values.result.status, outcome: values.result.outcome }
            : {}),
        credentials,
        session: values.session.id,
        ...referenceOf(values.session),
        transaction_data: values.session.transaction_data,
    };
}

/** `credential.notification`: a wallet's OID4VCI notification. */
export function credentialNotificationPayload(
    session: Pick<SessionData, "id" | "reference">,
    notification: Notification,
): WebhookEventPayload {
    return {
        type: WebhookEvent.CredentialNotification,
        notification,
        session: session.id,
        ...referenceOf(session),
    };
}

/** `session.cancelled`, with `status: "cancelled"` and the reason if given. */
export function sessionCancelledPayload(
    session: Pick<SessionData, "id" | "reference">,
    reason?: string,
): WebhookEventPayload {
    return {
        type: WebhookEvent.SessionCancelled,
        status: SessionStatus.Cancelled,
        session: session.id,
        ...referenceOf(session),
        ...(reason ? { reason } : {}),
    };
}

/**
 * `credentials.revoked`: credentials revoked with their wallet unit. The
 * issuance session may already be gone, so the fields come from the caller.
 */
export function credentialsRevokedPayload(values: {
    session: string;
    reference?: string;
    credentialConfigurationId: string;
    statusEntries: { uri: string; idx: number }[];
}): WebhookEventPayload {
    return {
        type: WebhookEvent.CredentialsRevoked,
        status: "revoked",
        reason: "wallet_unit_revoked",
        ...values,
    };
}

/** The fields of a `credentials.status_changed` event. */
export interface CredentialStatusChange {
    session: string;
    reference?: string;
    credentialConfigurationId: string;
    status: number;
    previousStatus: number[];
    reason?: string;
    cause: string;
    statusEntries: { uri: string; idx: number }[];
    changedAt: string;
    publishedAt?: string;
    bulkRevocationId?: string;
}

/**
 * `credentials.status_changed`: the status of issued credentials changed.
 * The issuance session may already be gone, so the fields come from the
 * caller.
 */
export function credentialStatusChangedPayload(
    change: CredentialStatusChange,
): WebhookEventPayload {
    return { type: WebhookEvent.CredentialsStatusChanged, ...change };
}

/** `session.fetched` or `session.expired`, with the new status and time. */
export function sessionStatusPayload(
    session: Pick<SessionData, "id" | "reference">,
    status: SessionStatus.Fetched | SessionStatus.Expired,
    updatedAt: Date,
): WebhookEventPayload {
    return {
        type:
            status === SessionStatus.Fetched
                ? WebhookEvent.SessionFetched
                : WebhookEvent.SessionExpired,
        status,
        session: session.id,
        ...referenceOf(session),
        updatedAt: updatedAt.toISOString(),
    };
}

/** The fields of a `deferred.*` event. */
export interface DeferredTransactionPayload {
    type:
        | typeof WebhookEvent.DeferredPending
        | typeof WebhookEvent.DeferredCompleted
        | typeof WebhookEvent.DeferredFailed
        | typeof WebhookEvent.DeferredApproved
        | typeof WebhookEvent.DeferredRejected
        | typeof WebhookEvent.DeferredDelivered;
    /** The transaction's status after the change. */
    status: DeferredTransactionStatus;
    /** The OID4VCI `transaction_id` the wallet received. */
    transaction_id: string;
    session: string;
    reference?: string;
    credentialConfigurationId: string;
    cause?: DeferralCause;
    interval?: number;
    expiresAt?: string;
    reason?: string;
    approvalsGiven?: number;
    approvalsRequired?: number;
    changedAt: string;
}

/**
 * `deferred.*`: a deferred transaction was created, completed, failed,
 * approved, rejected or delivered. Identifiers and outcomes only, no claim
 * values.
 */
export function deferredTransactionPayload(
    change: DeferredTransactionPayload,
): WebhookEventPayload {
    return { ...change };
}
