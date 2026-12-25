import { Injectable } from "@nestjs/common";
import type { ConfigurationSide } from "../../../../auth/domain/configuration-side.js";
import type { WebhookEndpointUserSource } from "../ports/webhook-endpoint-user-source.js";

/**
 * Collects the sides of a tenant that use a webhook endpoint: whose
 * configurations name it, and whose sessions and stored events are sent to
 * it. An endpoint receives what its side sends, credentials included, so
 * only a caller that manages every side using it may change where it
 * points. The features that own those configurations, sessions and events
 * register a source, so this module does not depend on them.
 */
@Injectable()
export class WebhookEndpointUsers {
    private readonly sources: WebhookEndpointUserSource[] = [];

    register(source: WebhookEndpointUserSource): void {
        this.sources.push(source);
    }

    /** The sides that use the endpoint, each once. */
    async sidesUsing(
        tenantId: string,
        endpointId: string,
    ): Promise<ConfigurationSide[]> {
        const found = await Promise.all(
            this.sources.map((source) =>
                source.sidesUsing(tenantId, endpointId),
            ),
        );
        return [...new Set(found.flat())].sort();
    }
}
