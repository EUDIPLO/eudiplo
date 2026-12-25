export const WEBHOOK_ENDPOINT_OFFER_USE = Symbol("WEBHOOK_ENDPOINT_OFFER_USE");

/** Which webhook endpoint IDs credential offers have named. */
export interface WebhookEndpointOfferUse {
    /** Marks the ID for good; repeating it changes nothing. */
    mark(tenantId: string, endpointId: string): Promise<void>;
    isMarked(tenantId: string, endpointId: string): Promise<boolean>;
}
