import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import type { StoredWebhookAuth } from "../../../../webhook/domain/webhook-configuration.js";
import type { WebhookEvent } from "../../../../webhook/domain/webhook-events.js";

/** Stored tenant-owned webhook-endpoint configuration, without persistence relations. */
export interface WebhookEndpointData {
    id: string;
    tenantId: string;
    name: string;
    description?: string | null;
    url: string;
    auth: StoredWebhookAuth;
    /** The events sent to it; when not set, the default events. */
    events?: WebhookEvent[] | null;
    /**
     * The sides the endpoint is recorded for, sorted; none when not set. A
     * side is recorded when a caller that manages only that side creates
     * the endpoint, changes it or gives it a new signing secret, and the
     * issuance side when a credential offer names it.
     * A recorded side stays, also when no configuration, session or event
     * of that side names the endpoint any more: an offer leaves no lasting
     * row, and the refresh tokens of its wallets still name the endpoint.
     */
    sides?: ConfigurationSide[];
}
