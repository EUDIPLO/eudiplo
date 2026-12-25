import type { WebhookEndpointSides } from "../../../configuration/webhook-endpoint/application/webhook-endpoint-sides.js";
import type {
    IssuanceWebhookEndpoints,
    OfferCreator,
} from "../ports/issuance-webhook-endpoints.js";

/** Records the issuance side on the webhook endpoints of the tenant. */
export class RecordedIssuanceWebhookEndpoints
    implements IssuanceWebhookEndpoints
{
    constructor(
        private readonly sides: Pick<
            WebhookEndpointSides,
            "claim" | "claimUnrecorded"
        >,
    ) {}

    claimForOffer(
        tenantId: string,
        endpointId: string,
        creator: OfferCreator,
    ): Promise<void> {
        return this.sides.claim(
            tenantId,
            endpointId,
            "issuance",
            creator,
            "naming it in a credential offer",
        );
    }

    usableForRenewal(tenantId: string, endpointId: string): Promise<boolean> {
        // No caller: the wallet redeems its refresh token.
        return this.sides.claimUnrecorded(tenantId, endpointId, "issuance", {
            type: "system",
            display: "Refresh token renewal",
        });
    }
}
