import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    ManyToOne,
    PrimaryColumn,
} from "typeorm";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import type { LegalHoldActor } from "../domain/legal-hold.js";

/**
 * A legal hold: while it exists, the session it names, or every session of
 * the tenant with the reference it names, is neither deleted nor anonymized.
 * Lifting the hold deletes the row; the audit log keeps both events.
 */
@Entity()
@Index("IDX_legal_hold_tenant_session", ["tenantId", "sessionId"])
@Index("IDX_legal_hold_tenant_reference", ["tenantId", "reference"])
export class LegalHold {
    @ApiProperty({ description: "ID of the legal hold" })
    @PrimaryColumn("uuid")
    id!: string;

    @ApiProperty({ description: "Tenant of the legal hold" })
    @Column("varchar")
    tenantId!: string;

    @ManyToOne(() => TenantEntity, { onDelete: "CASCADE" })
    tenant?: TenantEntity;

    @ApiPropertyOptional({
        description: "The session the hold applies to",
        nullable: true,
        type: String,
    })
    @Column("varchar", { nullable: true })
    sessionId?: string | null;

    @ApiPropertyOptional({
        description:
            "The session reference the hold applies to: every session of the tenant with this reference, also sessions created later",
        nullable: true,
        type: String,
    })
    @Column("varchar", { nullable: true })
    reference?: string | null;

    @ApiProperty({ description: "Why the hold was set" })
    @Column("text")
    reason!: string;

    @ApiProperty({ description: "When the hold was set" })
    @CreateDateColumn()
    createdAt!: Date;

    @ApiProperty({
        description:
            "Who set the hold: `type` (`user`, `client` or `system`) and the `id` of the user or client",
        type: "object",
        properties: {
            type: { type: "string", enum: ["user", "client", "system"] },
            id: { type: "string" },
        },
        required: ["type"],
    })
    @Column("json")
    createdBy!: LegalHoldActor;
}
