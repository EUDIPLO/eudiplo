import type { ConfigurationSide } from "../../auth/domain/configuration-side.js";
import type { WebhookEndpointUserSource } from "../../issuer/configuration/webhook-endpoint/ports/webhook-endpoint-user-source.js";
import type { SessionType } from "../../session/domain/session-list.js";
import { targetKeyOf } from "../domain/webhook-event.js";
import type { WebhookOutboxStore } from "../ports/webhook-outbox-store.js";

/** The stored sessions the source reads. */
export interface SessionsNamingEndpoints {
    typesNamingWebhookEndpoint(
        tenantId: string,
        endpointId: string,
    ): Promise<SessionType[]>;
}

/**
 * The sides whose stored sessions name the endpoint, or whose events for it
 * are not delivered yet. A configuration need not name it for that: an
 * offer can name an endpoint for its session alone, and a configuration can
 * stop naming one while its sessions and events are still stored. Their
 * events would follow the endpoint to a new address, and resuming the
 * endpoint sends the failed ones again.
 */
export class StoredWebhookEndpointUsers implements WebhookEndpointUserSource {
    constructor(
        private readonly sessions: SessionsNamingEndpoints,
        private readonly events: Pick<
            WebhookOutboxStore,
            "undeliveredSessionTypes"
        >,
    ) {}

    async sidesUsing(
        tenantId: string,
        endpointId: string,
    ): Promise<ConfigurationSide[]> {
        const types = await Promise.all([
            this.sessions.typesNamingWebhookEndpoint(tenantId, endpointId),
            this.events.undeliveredSessionTypes(
                tenantId,
                targetKeyOf({ kind: "endpoint", endpointId }, null),
            ),
        ]);
        // A session type is the side of its sessions.
        return [...new Set(types.flat())];
    }
}
