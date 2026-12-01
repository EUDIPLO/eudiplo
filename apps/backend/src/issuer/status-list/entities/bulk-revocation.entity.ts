import { Column, Entity, Index, JoinColumn, ManyToOne } from "typeorm";
import { TenantEntity } from "../../../auth/tenant/entities/tenant.entity.js";
import { epochMilliseconds } from "../../../database/epoch-milliseconds.transformer.js";

/** Where a bulk revocation job stands. */
export type BulkRevocationState =
    | "pending"
    | "running"
    | "completed"
    | "failed";

/** Which status entries a bulk revocation job revokes; every given filter must match. */
export interface BulkRevocationFilter {
    keyChainId?: string;
    credentialConfigurationId?: string;
    issuedFrom?: string;
    issuedTo?: string;
    references?: string[];
}

/**
 * A bulk revocation job: revokes every status entry of the tenant that
 * matches its filter and was allocated before the job was created, one
 * status list at a time. The cursor (`lastStatusListId`) and the counts are
 * stored after each list, so a job interrupted by a restart continues where
 * it stopped and revoking a list again changes nothing.
 */
@Entity("bulk_revocation")
@Index("IDX_bulk_revocation_tenant_created", ["tenantId", "createdAt"])
@Index("IDX_bulk_revocation_state", ["state"])
export class BulkRevocationEntity {
    @Column({ type: "varchar", primary: true })
    id!: string;

    @Column({ type: "varchar" })
    tenantId!: string;

    @ManyToOne(() => TenantEntity, { onDelete: "CASCADE" })
    @JoinColumn({ name: "tenantId" })
    tenant?: TenantEntity;

    @Column({ type: "json" })
    filter!: BulkRevocationFilter;

    /**
     * The credential configurations the requesting client was limited to
     * (`allowedIssuanceConfigs`); null for no limit.
     */
    @Column({ type: "json", nullable: true })
    allowedCredentialConfigurationIds?: string[] | null;

    @Column({ type: "varchar" })
    reason!: string;

    @Column({ type: "varchar", length: 500, nullable: true })
    comment?: string | null;

    @Column({ type: "varchar" })
    actorType!: "user" | "client" | "system";

    @Column({ type: "varchar", nullable: true })
    actorId?: string | null;

    @Column({ type: "varchar", nullable: true })
    actorDisplay?: string | null;

    @Column({ type: "varchar", nullable: true })
    requestId?: string | null;

    @Column({ type: "varchar" })
    state!: BulkRevocationState;

    /** Matching entries when the job was created. */
    @Column({ type: "int" })
    requested!: number;

    /** Matching entries handled so far, revoked by this job or before. */
    @Column({ type: "int", default: 0 })
    processed!: number;

    /** Entries this job revoked (that were not revoked before). */
    @Column({ type: "int", default: 0 })
    revoked!: number;

    /** Handled entries whose status list tokens were signed again right away. */
    @Column({ type: "int", default: 0 })
    published!: number;

    /** The last status list the job finished; lists are handled in ID order. */
    @Column({ type: "varchar", nullable: true })
    lastStatusListId?: string | null;

    @Column({ type: "varchar", length: 1000, nullable: true })
    error?: string | null;

    @Column({ type: "bigint", transformer: epochMilliseconds })
    createdAt!: Date;

    /** Last progress of a running job; a running job without progress for a while is taken over. */
    @Column({ type: "bigint", transformer: epochMilliseconds })
    updatedAt!: Date;

    @Column({ type: "bigint", nullable: true, transformer: epochMilliseconds })
    completedAt?: Date | null;
}
