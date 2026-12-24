import type { RegisterEvent } from "@eudiplo/config-format/event-register.js";
import type { EventType } from "../domain/event-types.js";

/** Events of one type with one text member of `details`. */
export interface EventDetailFilter {
    type: EventType;
    /** A top-level member of `details`, letters and digits only. */
    key: string;
    value: string;
    order?: "ASC" | "DESC";
    /** Only events with a greater sequence number. */
    afterSequence?: number;
    /** Only events with a smaller sequence number. */
    beforeSequence?: number;
    /** Only events recorded at or after this ISO 8601 time. */
    fromTimestamp?: string;
}

/**
 * Reads a tenant's event register for a capability that keeps its own
 * record there, such as the publication history of status lists.
 */
export interface EventReader {
    /**
     * Events of one type whose `details[key]` is `value`, at most `limit`.
     * Newest first with `order: "DESC"`, oldest first otherwise.
     */
    listByDetail(
        tenantId: string,
        filter: EventDetailFilter,
        limit: number,
    ): Promise<RegisterEvent[]>;
    /** Events of the tenant in sequence order, at most `limit`. */
    list(
        tenantId: string,
        filter: { sessionId?: string; type?: EventType[] },
        limit: number,
    ): Promise<RegisterEvent[]>;
}

export const EVENT_READER = Symbol("EVENT_READER");
