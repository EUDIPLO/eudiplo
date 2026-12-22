import {
    Column,
    CreateDateColumn,
    Entity,
    ManyToOne,
    PrimaryColumn,
    UpdateDateColumn,
} from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import { EncryptedJsonTransformer } from "../../../../platform/data-encryption/index.js";
import type { WalletUnitReference } from "../../../status-list/domain/wallet-unit-reference.js";
import type {
    DeferredApproval,
    DeferredRejectionReason,
} from "../domain/deferred-approval.js";
import type { DeferredChecks } from "../domain/deferred-checks.js";
import { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";

/**
 * Entity for tracking deferred credential issuance transactions.
 *
 * According to OID4VCI Section 9, when the credential is not immediately available,
 * the Credential Issuer can return a `transaction_id` for the wallet to poll later.
 *
 * @see https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-deferred-credential-endpoin
 */
@Entity()
export class DeferredTransactionEntity {
    /**
     * Unique identifier for the deferred transaction.
     * This is the `transaction_id` returned to the wallet.
     */
    @PrimaryColumn("uuid")
    transactionId!: string;

    /**
     * Tenant ID for multi-tenancy support.
     */
    @Column("varchar")
    tenantId!: string;

    /**
     * The tenant that owns this transaction.
     */
    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    /**
     * Session ID associated with this deferred transaction.
     */
    @Column("uuid")
    sessionId!: string;

    /**
     * The credential configuration ID being requested.
     */
    @Column("varchar")
    credentialConfigurationId!: string;

    /**
     * Opaque HMAC fingerprint of the access token that authorized this
     * transaction. Preserves active-credential batch grouping when deferred
     * issuance is completed after the original request has ended.
     */
    @Column("varchar", { nullable: true })
    issuanceSetId?: string | null;

    /**
     * The holder's public key (CNF) for key binding.
     * Stored as JSON. Null when the credential configuration needs no key
     * proof, so the credential is bound to no key.
     */
    @Column("json", { nullable: true })
    holderCnf!: Record<string, unknown> | null;

    /**
     * The wallet unit attestation that attested `holderCnf`: status list
     * reference and certificate chain of the key attestation, if it has a
     * reference. Stored as JSON.
     */
    @Column("json", { nullable: true })
    walletUnit?: WalletUnitReference | null;

    /**
     * Current status of the deferred transaction.
     */
    @Column({
        type: "varchar",
        default: DeferredTransactionStatus.Pending,
    })
    status!: DeferredTransactionStatus;

    /**
     * The issued credential, populated when status becomes Ready.
     */
    @Column("text", { nullable: true })
    credential?: string | null;

    /**
     * Recommended polling interval in seconds.
     * Returned to the wallet as `interval` in the deferred response.
     */
    @Column("int", { default: 5 })
    interval!: number;

    /**
     * Error message if the transaction failed.
     */
    @Column("text", { nullable: true })
    errorMessage?: string | null;

    /**
     * The claims to be issued once the transaction is approved: set when the
     * credential configuration requires approval, either when the
     * transaction is created or by `complete`. Null for a transaction that
     * waits for claims from an external system. Encrypted at rest, like the
     * claims of the session.
     */
    @Column("text", { nullable: true, transformer: EncryptedJsonTransformer })
    claims?: Record<string, unknown> | null;

    /**
     * When the data behind `claims` stops being valid (`valid_until` of the
     * claim source or of `complete`): the credential expires then at the
     * latest.
     */
    @Column({ type: Date, nullable: true })
    claimsValidUntil?: Date | null;

    /**
     * SHA-256 digest (base64url) of the canonical dataset: credential
     * configuration, claims, their end of validity if they have one, and
     * holder key. An approval names it, so the
     * data cannot change between review and approval.
     */
    @Column("varchar", { nullable: true })
    datasetDigest?: string | null;

    /**
     * Approvals needed before the credential is issued: 0 (no approval),
     * 1, or 2 with the four-eyes rule. Taken from the credential
     * configuration when the dataset is stored.
     */
    @Column("int", { default: 0 })
    approvalsRequired!: number;

    /** Approvals given so far. */
    @Column("json", { nullable: true })
    approvals?: DeferredApproval[] | null;

    /**
     * Incremented on every approval and dataset change; an update names the
     * revision it read, so concurrent approvals cannot both count.
     */
    @Column("int", { default: 0 })
    revision!: number;

    /** Outcome of the checks before the transaction was deferred. */
    @Column("json", { nullable: true })
    checks?: DeferredChecks | null;

    /** Coded reason of a rejection. */
    @Column("varchar", { nullable: true })
    rejectionReason?: DeferredRejectionReason | null;

    /**
     * Free text the approver gave with a rejection. Recorded only; the
     * wallet receives the description of `rejectionReason`.
     */
    @Column("text", { nullable: true })
    rejectionText?: string | null;

    /** Who rejected the transaction: `user:<subject>` or `client:<client ID>`. */
    @Column("varchar", { nullable: true })
    decidedBy?: string | null;

    /**
     * The timestamp when the deferred transaction was created.
     */
    @CreateDateColumn()
    createdAt!: Date;

    /**
     * The timestamp when the deferred transaction was last updated.
     */
    @UpdateDateColumn()
    updatedAt!: Date;

    /**
     * The timestamp when the transaction expires.
     * After this time, the transaction_id is no longer valid.
     */
    @Column()
    expiresAt!: Date;
}
