import { Column, Entity, Index, JoinColumn, ManyToOne, Unique } from "typeorm";
import { TenantEntity } from "../../../auth/tenant/entities/tenant.entity.js";
import { epochMilliseconds } from "../../../database/epoch-milliseconds.transformer.js";
import { StatusListEntity } from "./status-list.entity.js";

@Entity()
// Revocation by reference and bulk revocation by references.
@Index("IDX_status_mapping_tenant_reference", ["tenantId", "reference"])
// The status check of a sealed refresh grant.
@Index("IDX_status_mapping_tenant_refresh_grant", [
    "tenantId",
    "refreshGrantId",
])
@Unique("UQ_status_mapping_tenant_list_index", [
    "tenantId",
    "statusListId",
    "index",
])
export class StatusMapping {
    @Column({ type: "varchar", primary: true })
    tenantId!: string;

    /**
     * The tenant that owns this object.
     */
    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    @Column({ type: "varchar", primary: true })
    sessionId!: string;

    /**
     * The ID of the status list this mapping belongs to.
     */
    @Column({ type: "varchar", primary: true })
    statusListId!: string;

    /**
     * The status list entity.
     */
    @ManyToOne(() => StatusListEntity, { onDelete: "CASCADE" })
    @JoinColumn([
        { name: "statusListId", referencedColumnName: "id" },
        { name: "tenantId", referencedColumnName: "tenantId" },
    ])
    statusList!: StatusListEntity;

    /**
     * The full URI of the status list (for backward compatibility and quick lookups).
     */
    @Column({ type: "varchar" })
    list!: string;

    @Column({ type: "int", primary: true })
    index!: number;

    @Column({ type: "varchar", primary: true })
    credentialConfigurationId!: string;

    /**
     * Opaque identifier grouping all status entries allocated for one issuance
     * (one Credential Response, including batch issuance).
     *
     * Used by the active-credential-limit policy (issue #843) to find the
     * entries belonging to a subject's previously active issuance so they can
     * be revoked as a set. Deliberately opaque and subject-independent: no
     * subject-derived value is stored on historical status mappings.
     *
     * Null for issuance that predates the policy or does not use it.
     */
    @Column({ type: "varchar", nullable: true })
    @Index("IDX_status_mapping_issuance_set")
    issuanceSetId?: string | null;

    /**
     * When the status value at `index` last changed. Null if it has not
     * changed since issuance, or only changed before this was recorded.
     */
    @Column({
        type: "bigint",
        nullable: true,
        transformer: epochMilliseconds,
    })
    statusUpdatedAt?: Date | null;

    /**
     * The `reference` of the offer the credential was issued for, copied at
     * issuance so that a revocation by reference still finds the entry after
     * the session is deleted. Null for entries issued before it was recorded.
     */
    @Column({ type: "varchar", nullable: true })
    reference?: string | null;

    /**
     * The sealed refresh grant (`refreshTokenClaims: "token"`) the credential
     * was issued under, copied from the session at issuance, so that a
     * refresh is refused once a credential of the grant is revoked or
     * suspended, also after the session is deleted. Null otherwise.
     */
    @Column({ type: "varchar", nullable: true })
    refreshGrantId?: string | null;

    /**
     * Whether the last status change other than a renewal
     * (`RENEWAL_STATUS_CHANGE_CAUSES`) left the credential revoked or
     * suspended. A sealed refresh grant refuses to refresh while one of its
     * entries holds it, also when EUDIPLO later revokes a suspended
     * credential for a renewal; so does the refresh token of the session
     * (`refreshTokenClaims: "session"`). Null until such a change.
     */
    @Column({ type: "boolean", nullable: true })
    holdsRefreshGrant?: boolean | null;

    /** The key chain that signed the credential. Null for entries issued before it was recorded. */
    @Column({ type: "varchar", nullable: true })
    keyChainId?: string | null;

    /** When the entry was allocated, at issuance. Null for entries issued before it was recorded. */
    @Column({
        type: "bigint",
        nullable: true,
        transformer: epochMilliseconds,
    })
    issuedAt?: Date | null;

    /** The reason code of the last status change. */
    @Column({ type: "varchar", nullable: true })
    statusReason?: string | null;

    /** The comment of the last status change. */
    @Column({ type: "varchar", length: 500, nullable: true })
    statusComment?: string | null;

    /** What caused the last status change (see `STATUS_CHANGE_CAUSES`). */
    @Column({ type: "varchar", nullable: true })
    statusCause?: string | null;

    /** Who made the last status change: `user`, `client` or `system`. */
    @Column({ type: "varchar", nullable: true })
    statusChangedByType?: string | null;

    /** The user or client ID that made the last status change. */
    @Column({ type: "varchar", nullable: true })
    statusChangedById?: string | null;

    /** The client the user made the last status change with. */
    @Column({ type: "varchar", nullable: true })
    statusChangedByDisplay?: string | null;

    /** The bulk revocation job that made the last status change. */
    @Column({ type: "varchar", nullable: true })
    bulkRevocationId?: string | null;
}
