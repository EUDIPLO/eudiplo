import type { WebhookEndpointRepository } from "../../issuer/configuration/webhook-endpoint/ports/webhook-endpoint.repository.js";
import type { SessionData } from "../../session/domain/session-data.js";
import {
    storedWebhook,
    type WebhookConfiguration,
} from "../domain/webhook-configuration.js";

/**
 * The webhook that receives the events of a session: the webhook passed with
 * a presentation request, otherwise the webhook endpoint stored on the
 * session. `undefined` when the session has neither or the endpoint is gone.
 */
export async function resolveSessionWebhook(
    session: Pick<
        SessionData,
        "tenantId" | "parsedWebhook" | "webhookEndpointId"
    >,
    endpoints: Pick<WebhookEndpointRepository, "findForTenant">,
): Promise<WebhookConfiguration | undefined> {
    if (session.parsedWebhook) return session.parsedWebhook;
    if (!session.webhookEndpointId) return undefined;
    const endpoint = await endpoints.findForTenant(
        session.tenantId,
        session.webhookEndpointId,
    );
    return endpoint ? storedWebhook("WebhookEndpoint", endpoint) : undefined;
}
