import type { WebhookConfiguration } from "../../../../webhook/domain/webhook-configuration.js";
import type { WebhookEvent } from "../../../../webhook/domain/webhook-events.js";

/** Stored tenant-owned webhook-endpoint configuration, without persistence relations. */
export interface WebhookEndpointData {
    id: string;
    tenantId: string;
    name: string;
    description?: string | null;
    url: string;
    auth: WebhookConfiguration["auth"];
    /** The events sent to it; when not set, the default events. */
    events?: WebhookEvent[] | null;
}
