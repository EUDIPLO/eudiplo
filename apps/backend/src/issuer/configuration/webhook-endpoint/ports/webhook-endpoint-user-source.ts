import type { ConfigurationSide } from "../../../../auth/domain/configuration-side.js";

/**
 * Finds the sides of a tenant that use a webhook endpoint. Implemented by
 * the features that send to endpoints, which register it with
 * `WebhookEndpointUsers`.
 */
export interface WebhookEndpointUserSource {
    /** The sides whose events go, or are waiting to go, to the endpoint. */
    sidesUsing(
        tenantId: string,
        endpointId: string,
    ): Promise<ConfigurationSide[]>;
}
