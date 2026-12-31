import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import type { WebhookEndpointReference } from "../domain/webhook-endpoint-reference.js";

/**
 * Finds the sides whose events go to a webhook endpoint of the tenant, by one
 * kind of reference that is no configuration, such as sessions. Implemented
 * by the feature that stores the reference, which registers it with
 * `WebhookEndpointReferences`.
 */
export type WebhookEndpointReferenceSource = (
    tenantId: string,
    endpointId: string,
) => Promise<ConfigurationSide[]>;

/**
 * Finds the configurations of one kind that name a webhook endpoint of the
 * tenant. They count for the side they belong to and, unlike the references
 * of a {@link WebhookEndpointReferenceSource}, refuse deleting the endpoint.
 */
export type WebhookEndpointConfigurationSource = (
    tenantId: string,
    endpointId: string,
) => Promise<WebhookEndpointReference[]>;
