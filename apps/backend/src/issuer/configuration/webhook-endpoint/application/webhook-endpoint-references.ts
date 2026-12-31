import { Injectable } from "@nestjs/common";
import {
    type ReferencingChange,
    referencesAfterChange,
} from "../../../../shared/domain/configuration-reference.js";
import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import {
    namesWebhookEndpoint,
    WEBHOOK_ENDPOINT_REFERENCE_SIDES,
    type WebhookEndpointReference,
    type WebhookEndpointReferenceKind,
} from "../domain/webhook-endpoint-reference.js";
import type {
    WebhookEndpointConfigurationSource,
    WebhookEndpointReferenceSource,
} from "../ports/webhook-endpoint-reference-source.js";

/**
 * Collects the sides that use a webhook endpoint: configurations, credential
 * offers, sessions and stored events name it. Only configurations refuse
 * deleting it. The features that store them register a source, so this
 * module does not depend on them.
 */
@Injectable()
export class WebhookEndpointReferences {
    private readonly sources: WebhookEndpointReferenceSource[] = [];
    private readonly configurationSources: WebhookEndpointConfigurationSource[] =
        [];

    register(source: WebhookEndpointReferenceSource): void {
        this.sources.push(source);
    }

    registerConfigurations(source: WebhookEndpointConfigurationSource): void {
        this.configurationSources.push(source);
    }

    /** The sides that use the endpoint, whether or not it exists. */
    async sidesUsing(
        tenantId: string,
        endpointId: string,
    ): Promise<Set<ConfigurationSide>> {
        const [found, configurations] = await Promise.all([
            Promise.all(
                this.sources.map((source) => source(tenantId, endpointId)),
            ),
            this.configurationsNaming(tenantId, endpointId),
        ]);
        return new Set([
            ...found.flat(),
            ...configurations.map(
                ({ kind }) => WEBHOOK_ENDPOINT_REFERENCE_SIDES[kind],
            ),
        ]);
    }

    /** The stored configurations that name the endpoint. */
    async configurationsNaming(
        tenantId: string,
        endpointId: string,
    ): Promise<WebhookEndpointReference[]> {
        const found = await Promise.all(
            this.configurationSources.map((source) =>
                source(tenantId, endpointId),
            ),
        );
        return found.flat();
    }

    /** The configurations that name the endpoint once `change` is applied. */
    async configurationsNamingAfter(
        tenantId: string,
        endpointId: string,
        change: ReferencingChange<WebhookEndpointReferenceKind>,
    ): Promise<WebhookEndpointReference[]> {
        return referencesAfterChange(
            await this.configurationsNaming(tenantId, endpointId),
            change,
            (_kind, content) => namesWebhookEndpoint(content, endpointId),
        );
    }
}
