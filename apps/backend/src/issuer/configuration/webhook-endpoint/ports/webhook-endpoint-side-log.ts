import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";

/** Who recorded a side, as the audit log names them. */
export interface SideRecordActor {
    type: "user" | "client" | "system";
    id?: string;
    display?: string;
}

/** A side that was recorded on a webhook endpoint. */
export interface RecordedSide {
    tenantId: string;
    endpointId: string;
    /** The sides recorded before and afterwards. */
    before: ConfigurationSide[];
    after: ConfigurationSide[];
    actor: SideRecordActor;
    /** The `X-Request-Id` of the request that recorded it, when it had one. */
    requestId?: string;
}

/**
 * Keeps track of the sides recorded on webhook endpoints: a recorded side
 * decides who may change the endpoint from then on.
 */
export interface WebhookEndpointSideLog {
    sideRecorded(record: RecordedSide): Promise<void>;
}
