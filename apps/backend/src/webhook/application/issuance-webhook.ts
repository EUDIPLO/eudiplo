import type { CredentialConfigurationRepository } from "../../issuer/configuration/credentials/ports/credential-configuration.repository.js";
import type { WebhookEndpointRepository } from "../../issuer/configuration/webhook-endpoint/ports/webhook-endpoint.repository.js";
import type { SessionData } from "../../session/domain/session-data.js";
import {
    storedWebhook,
    type WebhookConfiguration,
} from "../domain/webhook-configuration.js";
import { resolveSessionWebhook } from "./session-webhook.js";

/**
 * The webhook that receives the events of issued or deferred credentials of
 * one credential configuration: the webhook endpoint of the credential
 * configuration when it names one that exists, otherwise the webhook of the
 * issuance session, loaded only then and only while it exists.
 */
export async function resolveIssuanceWebhook(
    target: { tenantId: string; credentialConfigurationId: string },
    session: () => Promise<
        | Pick<SessionData, "tenantId" | "parsedWebhook" | "webhookEndpointId">
        | undefined
    >,
    repositories: {
        endpoints: Pick<WebhookEndpointRepository, "findForTenant">;
        credentialConfigurations: Pick<
            CredentialConfigurationRepository,
            "findForTenant"
        >;
    },
): Promise<WebhookConfiguration | undefined> {
    const configuration =
        await repositories.credentialConfigurations.findForTenant(
            target.tenantId,
            target.credentialConfigurationId,
        );
    if (configuration?.webhookEndpointId) {
        const endpoint = await repositories.endpoints.findForTenant(
            target.tenantId,
            configuration.webhookEndpointId,
        );
        if (endpoint) return storedWebhook("WebhookEndpoint", endpoint);
    }
    const found = await session();
    return found
        ? resolveSessionWebhook(found, repositories.endpoints)
        : undefined;
}
