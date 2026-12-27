import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";

export const ISSUANCE_WEBHOOK_ENDPOINTS = Symbol("ISSUANCE_WEBHOOK_ENDPOINTS");

/**
 * The webhook endpoint an offer names is kept for the presentation side,
 * which its creator does not manage: the offer would make it one of
 * issuance.
 */
export class WebhookEndpointOfOtherSide extends Error {
    constructor(
        readonly endpointId: string,
        /** The side the creator does not manage. */
        readonly side: ConfigurationSide,
    ) {
        super(
            `Webhook endpoint ${JSON.stringify(endpointId)} is kept for the ${side} side`,
        );
        this.name = "WebhookEndpointOfOtherSide";
    }
}

/** Who creates a credential offer. */
export interface OfferCreator {
    /** The sides the caller manages. */
    manages: readonly ConfigurationSide[];
    /** The caller, as the audit log names them. */
    actor: {
        type: "user" | "client" | "system";
        id?: string;
        display?: string;
    };
    /** The `X-Request-Id` of the creator's request. */
    requestId?: string;
}

/**
 * The webhook endpoints issuance sessions name. An endpoint that issuance
 * sends to is kept for the issuance side, so that only a caller with
 * `issuance:manage` can change where its events go, also once the sessions
 * that named it are removed.
 */
export interface IssuanceWebhookEndpoints {
    /**
     * Keeps the endpoint a credential offer names for the issuance side,
     * also once it is deleted and created again, and records the side on
     * it. An ID the tenant has no endpoint under is left alone, so that an
     * invented one is not reserved.
     *
     * @throws WebhookEndpointOfOtherSide when the endpoint is recorded
     * for the presentation side alone and `creator` does not manage it;
     * nothing is kept then
     */
    claimForOffer(
        tenantId: string,
        endpointId: string,
        creator: OfferCreator,
    ): Promise<void>;

    /**
     * Whether a refresh token may carry the endpoint ID, and the session
     * of a refresh may name the one its grant carries. Not an ID the tenant
     * has no endpoint under, unless an offer kept it earlier: somebody else
     * may still create an endpoint there. And not an endpoint recorded for
     * the presentation side alone. Otherwise the endpoint is kept for the
     * issuance side like that of an offer, which one created after the
     * offer, or a grant from before offers were kept, may still lack.
     */
    usableForRenewal(tenantId: string, endpointId: string): Promise<boolean>;
}
