import type { EventOutcome } from "@eudiplo/config-format/event-register.js";
import { Column, Entity, Index, PrimaryColumn } from "typeorm";

/** Reads a `bigint` column as a number; sequences stay far below 2^53. */
const bigintNumber = {
    to: (value?: number | null) => value,
    from: (value?: string | number | null) =>
        value === null || value === undefined ? value : Number(value),
};

/**
 * One event of a tenant's event register. Rows are only ever inserted: no
 * code path updates or deletes them, and no foreign key ties them to the
 * session, so deleting or anonymizing a session leaves its events in place.
 * The columns are the members of `RegisterEvent` in
 * `@eudiplo/config-format/event-register.js`, which defines the hash.
 */
@Entity("register_event")
// Decides between concurrent appends: one sequence number per tenant.
@Index("UQ_register_event_tenant_sequence", ["tenantId", "sequence"], {
    unique: true,
})
@Index("IDX_register_event_tenant_timestamp", ["tenantId", "timestamp"])
@Index("IDX_register_event_tenant_session", ["tenantId", "sessionId"])
export class RegisterEventEntity {
    @PrimaryColumn("varchar", { length: 36 })
    eventId!: string;

    @Column("varchar")
    tenantId!: string;

    @Column("bigint", { transformer: bigintNumber })
    sequence!: number;

    /**
     * ISO 8601 in UTC with milliseconds (`Date.toISOString()`), stored as
     * text so the hashed value reads back unchanged on every database; the
     * fixed format keeps text order equal to time order.
     */
    @Column("varchar", { length: 24 })
    timestamp!: string;

    @Column("varchar", { nullable: true })
    sessionId!: string | null;

    @Column("varchar", { nullable: true })
    reference!: string | null;

    @Column("varchar")
    type!: string;

    @Column("varchar")
    outcome!: EventOutcome;

    @Column("text", { nullable: true })
    reason!: string | null;

    @Column("json", { nullable: true })
    details!: Record<string, unknown> | null;

    @Column("varchar", { length: 64 })
    prevHash!: string;

    @Column("varchar", { length: 64 })
    hash!: string;
}
