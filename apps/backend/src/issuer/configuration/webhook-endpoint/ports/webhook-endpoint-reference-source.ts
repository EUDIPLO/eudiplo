import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";

/**
 * Finds the sides whose events go to a webhook endpoint of the tenant, by one
 * kind of reference. Implemented by the feature that stores the reference,
 * which registers it with `WebhookEndpointReferences`.
 */
export type WebhookEndpointReferenceSource = (
    tenantId: string,
    endpointId: string,
) => Promise<ConfigurationSide[]>;
