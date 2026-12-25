import { assertMayChangeSharedResource } from "../../../auth/roles/shared-resource-access.js";
import type { TokenPayload } from "../../../auth/token.decorator.js";
import type { WebhookEndpointReferences } from "./application/webhook-endpoint-references.js";

/** Refuses to change the endpoint, or its delivery, without the role of every side that uses it. */
export async function assertMayChangeWebhookEndpoint(
    references: WebhookEndpointReferences,
    token: TokenPayload,
    id: string,
): Promise<void> {
    assertMayChangeSharedResource(
        token.roles,
        `Webhook endpoint ${JSON.stringify(id)}`,
        await references.sidesUsing(token.entity!.id, id),
    );
}
