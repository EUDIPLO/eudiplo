export const ISSUANCE_WEBHOOK_ENDPOINTS = Symbol("ISSUANCE_WEBHOOK_ENDPOINTS");

/** Who creates a credential offer. */
export interface OfferCreator {
    /** The effective roles of the caller. */
    roles?: readonly string[];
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
 * The webhook endpoints issuance sessions name. Each records the sides it
 * belongs to. An endpoint that issuance sends to must be recorded for the
 * issuance side, so that only a caller with `issuance:manage` can change
 * where its events go, also once the sessions that named it are removed.
 */
export interface IssuanceWebhookEndpoints {
    /**
     * Records the issuance side on the endpoint a credential offer names.
     * Nothing happens when the tenant has no such endpoint.
     *
     * @throws UsedByOtherSideError when the endpoint is recorded for the
     * presentation side alone and the roles of `creator` lack
     * `presentation:manage`
     */
    claimForOffer(
        tenantId: string,
        endpointId: string,
        creator: OfferCreator,
    ): Promise<void>;

    /**
     * Whether the session of a refresh may name the endpoint its grant
     * carries: not one that is recorded for the presentation side alone.
     * An endpoint without a recorded side is recorded for the issuance side.
     */
    usableForRenewal(tenantId: string, endpointId: string): Promise<boolean>;
}
