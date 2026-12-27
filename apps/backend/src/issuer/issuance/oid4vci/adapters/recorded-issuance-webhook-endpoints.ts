import {
    WebhookEndpointKeptForOtherSide,
    type WebhookEndpointSides,
} from "../../../configuration/webhook-endpoint/application/webhook-endpoint-sides.js";
import type { WebhookEndpointOfferUse } from "../../../configuration/webhook-endpoint/ports/webhook-endpoint-offer-use.js";
import {
    type IssuanceWebhookEndpoints,
    type OfferCreator,
    WebhookEndpointOfOtherSide,
} from "../ports/issuance-webhook-endpoints.js";

/**
 * Keeps the webhook endpoints of the tenant for the issuance side: the side
 * recorded on the endpoint, and the mark on its ID that outlasts it.
 */
export class RecordedIssuanceWebhookEndpoints
    implements IssuanceWebhookEndpoints
{
    constructor(
        private readonly sides: Pick<
            WebhookEndpointSides,
            "claim" | "claimUnrecorded"
        >,
        private readonly offerUse: Pick<WebhookEndpointOfferUse, "mark">,
    ) {}

    async claimForOffer(
        tenantId: string,
        endpointId: string,
        creator: OfferCreator,
    ): Promise<void> {
        // First: a refused offer keeps nothing.
        try {
            await this.sides.claim(tenantId, endpointId, "issuance", creator);
        } catch (error) {
            if (error instanceof WebhookEndpointKeptForOtherSide)
                throw new WebhookEndpointOfOtherSide(endpointId, error.side);
            throw error;
        }
        await this.offerUse.mark(tenantId, endpointId);
    }

    async usableForRenewal(
        tenantId: string,
        endpointId: string,
    ): Promise<boolean> {
        // No caller: a wallet is issued a refresh token or redeems one.
        const usable = await this.sides.claimUnrecorded(
            tenantId,
            endpointId,
            "issuance",
            { type: "system", display: "Refresh token" },
        );
        // An ID without an endpoint is not marked, and so not usable.
        return usable && (await this.offerUse.mark(tenantId, endpointId));
    }
}
