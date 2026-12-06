import type { RegisterEvent } from "@eudiplo/config-format/event-register.js";

/**
 * Reads a tenant's event register, for reconciling the status lists with
 * the status changes it recorded. Implemented by the event register.
 */
export interface EventRegisterReader {
    /** The tenant's last event, or `undefined` for an empty register. */
    head(
        tenantId: string,
    ): Promise<{ sequence: number; hash: string } | undefined>;
    /** The hash of the tenant's event at `sequence`, if it is stored. */
    hashAt(tenantId: string, sequence: number): Promise<string | undefined>;
    /** Events of the given types in sequence order, at most `limit`. */
    list(
        tenantId: string,
        filter: { type?: string[]; afterSequence?: number },
        limit: number,
    ): Promise<RegisterEvent[]>;
}

export const EVENT_REGISTER_READER = Symbol("EVENT_REGISTER_READER");
