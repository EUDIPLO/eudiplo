import {
    TRUST_LIST_IDENTIFIERS_DESCRIPTION,
    TRUST_LIST_PROFILE_DESCRIPTION,
    TRUST_LIST_PROFILES,
    TRUST_LIST_SCHEME_DESCRIPTION,
    type TrustListProfile,
} from "@eudiplo/config-format/trust-list-profile.js";
import { ApiHideProperty, ApiProperty } from "@nestjs/swagger";
import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    UpdateDateColumn,
} from "typeorm";
import { TenantEntity } from "../../../auth/tenant/entities/tenant.entity.js";
import { KeyChainEntity } from "../../../crypto/key/entities/key-chain.entity.js";
import type { TrustListEntity } from "../dto/trust-list-create.dto.js";
import {
    TrustListIdentifiers,
    TrustListScheme,
    TrustListUpgradeIssue,
} from "../dto/trust-list-scheme.dto.js";

/**
 * Entity representing a Trust List used for credential verification.
 */
@Entity()
export class TrustList {
    /**
     * Unique identifier for the trust list
     * */
    @Column("varchar", { primary: true })
    id!: string;

    @Column("varchar", { nullable: true })
    description?: string;

    /**
     * The profile of the list, which decides the identifiers it publishes
     */
    @ApiProperty({
        enum: TRUST_LIST_PROFILES,
        required: false,
        default: "eaa-providers",
        description: TRUST_LIST_PROFILE_DESCRIPTION,
    })
    @Column("varchar", { default: "eaa-providers" })
    profile?: TrustListProfile;

    /**
     * Scheme information of the list. Lists stored by 10.x have none until
     * they are updated (see `upgradeIssues`).
     */
    @ApiProperty({
        type: () => TrustListScheme,
        required: false,
        nullable: true,
        description: `${TRUST_LIST_SCHEME_DESCRIPTION} Null on a list stored by an earlier release until it is updated.`,
    })
    @Column({ type: "json", nullable: true })
    scheme!: TrustListScheme | null;

    /**
     * Identifiers an `eaa-providers` list publishes instead of the defaults
     */
    @ApiProperty({
        type: () => TrustListIdentifiers,
        required: false,
        description: TRUST_LIST_IDENTIFIERS_DESCRIPTION,
    })
    @Column({ type: "json", nullable: true })
    identifiers?: TrustListIdentifiers | null;

    /**
     * What a list stored by an earlier release lacks to be published to the
     * requirements of this release. Such a list stays published as before,
     * and is renewed with its stored content, until an update supplies the
     * fields; the update clears this field. Absent for every other list.
     */
    @ApiProperty({
        type: () => [TrustListUpgradeIssue],
        required: false,
        nullable: true,
        description:
            "Set on a list stored by an earlier release that lacks fields this release needs (for example the scheme information, or the wallet solution of a wallet provider). The list stays published with its previous content until an update with the missing fields clears this.",
    })
    @Column({ type: "json", nullable: true })
    upgradeIssues?: TrustListUpgradeIssue[] | null;

    /**
     * What a create or update noticed but did not refuse, for example a
     * signing certificate whose subject does not match the scheme (clause
     * 6.8.0). Only in the response of that request; not stored.
     */
    @ApiProperty({
        type: [String],
        required: false,
        description:
            "Only in the response of a create or update: what it noticed but did not refuse, for example that the subject of the signing certificate does not name the scheme territory EU and the scheme operator (ETSI TS 119 602 clause 6.8.0).",
    })
    warnings?: string[];

    /**
     * The tenant ID for which the VP request is made.
     */
    @Column("varchar", { primary: true })
    tenantId!: string;

    /**
     * The tenant that owns this object. Not part of any API response.
     */
    @ApiHideProperty()
    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    @Column("varchar")
    keyChainId!: string;

    @ManyToOne(() => KeyChainEntity, {
        cascade: true,
        onDelete: "CASCADE",
    })
    @JoinColumn([
        { name: "keyChainId", referencedColumnName: "id" },
        { name: "tenantId", referencedColumnName: "tenantId" },
    ])
    keyChain!: KeyChainEntity;

    /**
     * The full trust list JSON (generated LoTE structure)
     */
    @Column({ type: "json", nullable: true })
    data?: object;

    /**
     * The original entity configuration used to create this trust list.
     * Stored for round-tripping when editing.
     */
    @Column({ type: "json", nullable: true })
    entityConfig?: TrustListEntity[];

    /**
     * The sequence number for versioning (incremented on updates)
     */
    @Column({ type: "int", default: 1 })
    sequenceNumber!: number;

    /**
     * The signed JWT representation of this trust list
     */
    @Column({ type: "varchar" })
    jwt!: string;

    @CreateDateColumn()
    createdAt!: Date;

    @UpdateDateColumn()
    updatedAt!: Date;
}
