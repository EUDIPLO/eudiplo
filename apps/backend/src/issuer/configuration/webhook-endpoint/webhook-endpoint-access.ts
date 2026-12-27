import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { resolveAuditActor } from "../../../audit-log/audit-log-context.util.js";
import {
    assertMayChangeSharedResource,
    referencedByOtherSide,
    sidesManagedBy,
    soleSideManagedBy,
} from "../../../auth/roles/shared-resource-access.js";
import type { TokenPayload } from "../../../auth/token.decorator.js";
import type { WebhookEndpointReferences } from "./application/webhook-endpoint-references.js";
import {
    WebhookEndpointKeptForOtherSide,
    type WebhookEndpointSides,
} from "./application/webhook-endpoint-sides.js";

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

/**
 * Answers a side that could not be recorded on the endpoint like a change
 * of it without the role of every side: recording a side is one.
 *
 * @throws ForbiddenException with `REFERENCED_BY_OTHER_SIDE` for a
 * {@link WebhookEndpointKeptForOtherSide}; every other error as it is
 */
function throwKeptForOtherSide(error: unknown): never {
    if (error instanceof WebhookEndpointKeptForOtherSide)
        throw referencedByOtherSide(
            `Webhook endpoint ${JSON.stringify(error.endpointId)}`,
            error.side,
        );
    throw error;
}

/**
 * Records the side of a caller that manages one side alone on the endpoint
 * it changes, as creating it does. An endpoint without a recorded side that
 * nothing references is open to both manage roles, also when refresh
 * tokens of the issuance side from before offers were kept still name it.
 * Whoever points it elsewhere, or replaces the secret its receiver checks
 * deliveries with, takes it for their side: the other side then no longer
 * sends to it, instead of sending to an address it did not choose. A caller
 * that manages both sides records none.
 *
 * @throws ForbiddenException with `REFERENCED_BY_OTHER_SIDE` when the other
 * side was recorded since the caller was checked
 */
export async function recordSideOfChange(
    sides: Pick<WebhookEndpointSides, "claim">,
    tenantId: string,
    id: string,
    token: TokenPayload,
    requestMeta?: AuditLogRequestMeta,
): Promise<void> {
    const side = soleSideManagedBy(token.roles);
    if (!side) return;
    try {
        await sides.claim(tenantId, id, side, {
            manages: sidesManagedBy(token.roles),
            actor: resolveAuditActor(token),
            requestId: requestMeta?.requestId,
        });
    } catch (error) {
        throwKeptForOtherSide(error);
    }
}
