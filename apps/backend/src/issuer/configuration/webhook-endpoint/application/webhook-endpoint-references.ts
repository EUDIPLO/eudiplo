import { Injectable } from "@nestjs/common";
import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import type { WebhookEndpointReferenceSource } from "../ports/webhook-endpoint-reference-source.js";

/**
 * Collects the sides that use a webhook endpoint: configurations, credential
 * offers, sessions and stored events name it. The features that store them
 * register a source, so this module does not depend on them.
 */
@Injectable()
export class WebhookEndpointReferences {
    private readonly sources: WebhookEndpointReferenceSource[] = [];

    register(source: WebhookEndpointReferenceSource): void {
        this.sources.push(source);
    }

    /** The sides that use the endpoint, whether or not it exists. */
    async sidesUsing(
        tenantId: string,
        endpointId: string,
    ): Promise<Set<ConfigurationSide>> {
        const found = await Promise.all(
            this.sources.map((source) => source(tenantId, endpointId)),
        );
        return new Set(found.flat());
    }
}
