export const WEBHOOK_ENDPOINT_OFFER_USE = Symbol("WEBHOOK_ENDPOINT_OFFER_USE");

/** Which webhook endpoint IDs credential offers have named. */
export interface WebhookEndpointOfferUse {
    /**
     * Marks the ID of an endpoint the tenant has, for good; repeating it
     * changes nothing. Any other ID is left alone, so that an invented one
     * is not reserved.
     *
     * @returns whether the ID is marked, also one marked earlier whose
     * endpoint was deleted since
     */
    mark(tenantId: string, endpointId: string): Promise<boolean>;
    isMarked(tenantId: string, endpointId: string): Promise<boolean>;
}
