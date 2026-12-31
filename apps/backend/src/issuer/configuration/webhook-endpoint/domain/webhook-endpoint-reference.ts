import {
    type ConfigurationKindNames,
    type ConfigurationReference,
    describeConfigurationReferences,
} from "../../../../shared/domain/configuration-reference.js";
import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";

/** The side each kind of configuration that can name an endpoint belongs to. */
export const WEBHOOK_ENDPOINT_REFERENCE_SIDES = {
    PresentationConfig: "presentation",
    CredentialConfig: "issuance",
} as const satisfies Record<string, ConfigurationSide>;

export type WebhookEndpointReferenceKind =
    keyof typeof WEBHOOK_ENDPOINT_REFERENCE_SIDES;

export function isWebhookEndpointReferenceKind(
    kind: string,
): kind is WebhookEndpointReferenceKind {
    return Object.hasOwn(WEBHOOK_ENDPOINT_REFERENCE_SIDES, kind);
}

/** A configuration of the endpoint's tenant that names the endpoint. */
export type WebhookEndpointReference =
    ConfigurationReference<WebhookEndpointReferenceKind>;

const kindNames: ConfigurationKindNames<WebhookEndpointReferenceKind> = {
    PresentationConfig: {
        singular: "presentation config",
        plural: "presentation configs",
    },
    CredentialConfig: {
        singular: "credential config",
        plural: "credential configs",
    },
};

/**
 * True when a configuration, in its stored shape (the `spec` of a
 * configuration document), names the endpoint in `webhookEndpointId`.
 */
export function namesWebhookEndpoint(
    config: unknown,
    endpointId: string,
): boolean {
    return (
        (config as { webhookEndpointId?: unknown } | null)
            ?.webhookEndpointId === endpointId
    );
}

/** Names the configurations, such as `1 presentation config ("pid")`. */
export function describeWebhookEndpointReferences(
    references: WebhookEndpointReference[],
): string {
    return describeConfigurationReferences(references, kindNames);
}

/** Thrown when a webhook endpoint that configurations name is deleted. */
export class WebhookEndpointInUseError extends Error {
    constructor(
        readonly endpointId: string,
        readonly references: WebhookEndpointReference[],
    ) {
        super(
            `Webhook endpoint ${JSON.stringify(endpointId)} is still used by ${describeWebhookEndpointReferences(references)}. Remove these references before deleting the webhook endpoint.`,
        );
        this.name = "WebhookEndpointInUseError";
    }
}
