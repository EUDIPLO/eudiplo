import { In, IsNull, Not, type Repository } from "typeorm";
import type { WebhookEndpointReferenceSource } from "../../issuer/configuration/webhook-endpoint/ports/webhook-endpoint-reference-source.js";
import { OPEN_SESSION_STATUSES } from "../domain/session-state.js";
import type { Session } from "../entities/session.entity.js";

/**
 * Sessions that still send events to the endpoint: every stored issuance
 * session, since the status of its credentials can change later, and
 * presentation sessions without a result. A finished presentation session
 * sends nothing more; its undelivered events count on their own.
 */
export const sessionWebhookEndpointReferences =
    (sessions: Repository<Session>): WebhookEndpointReferenceSource =>
    async (tenantId, webhookEndpointId) => {
        const [issuance, presentation] = await Promise.all([
            // Issuance sessions have no `requestId`.
            sessions.existsBy({
                tenantId,
                webhookEndpointId,
                requestId: IsNull(),
            }),
            sessions.existsBy({
                tenantId,
                webhookEndpointId,
                requestId: Not(IsNull()),
                status: In([...OPEN_SESSION_STATUSES]),
            }),
        ]);
        return [
            ...(issuance ? (["issuance"] as const) : []),
            ...(presentation ? (["presentation"] as const) : []),
        ];
    };
