import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import type { WebhookEndpointData } from "../domain/webhook-endpoint-data.js";

export const WEBHOOK_ENDPOINT_REPOSITORY = Symbol(
    "WEBHOOK_ENDPOINT_REPOSITORY",
);
export interface WebhookEndpointRepository {
    listForTenant(tenantId: string): Promise<WebhookEndpointData[]>;
    findForTenant(
        tenantId: string,
        id: string,
    ): Promise<WebhookEndpointData | null>;
    /** Whether the tenant has one with this ID, without loading it. */
    existsForTenant(tenantId: string, id: string): Promise<boolean>;
    /**
     * Stores a new one; never replaces a stored one, also not under
     * concurrent creates of the same ID.
     * @throws ResourceIdTaken when the tenant already has one with this ID.
     */
    create(config: WebhookEndpointData): Promise<WebhookEndpointData>;
    /**
     * Stores it, replacing a stored one with the same ID. The recorded
     * sides of a stored one are kept, whatever `config.sides` says: only
     * {@link create} and {@link addSide} set them.
     */
    save(config: WebhookEndpointData): Promise<WebhookEndpointData>;
    /**
     * Records `side` on the endpoint next to the sides `onto`, in one
     * step, only while those are the sides recorded on it: the caller
     * decided on them.
     * @returns the recorded sides afterwards; `undefined` when nothing was
     * recorded, because the tenant has no such endpoint or its recorded
     * sides are not `onto` (any more). The caller then reads the endpoint
     * and decides again.
     */
    addSide(
        tenantId: string,
        id: string,
        side: ConfigurationSide,
        onto: readonly ConfigurationSide[],
    ): Promise<ConfigurationSide[] | undefined>;
    deleteForTenant(tenantId: string, id: string): Promise<void>;
}
