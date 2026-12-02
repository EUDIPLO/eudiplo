import {
    type SessionConfigLimits,
    type SessionType,
    withinConfigLimits,
} from "../../session/domain/session-list.js";
import type { WebhookEventRecord } from "./webhook-event.js";
import { WebhookEvent } from "./webhook-events.js";

/**
 * Who may see or redeliver webhook events, as for reading or changing their
 * sessions: the session types, the types read only through
 * `sessions:read`, and the configuration limits of the client.
 */
export interface WebhookEventReader {
    types: readonly SessionType[];
    /** Types whose `session.fetched` events are hidden: their session may still be open for a wallet. */
    readOnly: readonly SessionType[];
    limits: SessionConfigLimits;
}

/** Whether the reader may see the event. */
export function mayReadWebhookEvent(
    reader: WebhookEventReader,
    event: Pick<WebhookEventRecord, "type" | "scope">,
): boolean {
    const { sessionType, requestId, credentialConfigurationIds } = event.scope;
    if (!reader.types.includes(sessionType)) return false;
    if (
        event.type === WebhookEvent.SessionFetched &&
        reader.readOnly.includes(sessionType)
    ) {
        return false;
    }
    return withinConfigLimits(
        sessionType === "presentation"
            ? { requestId: requestId ?? "" }
            : { requestId: null, credentialConfigurationIds },
        reader.limits,
    );
}
