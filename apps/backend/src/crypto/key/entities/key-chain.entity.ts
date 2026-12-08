import { JWK } from "jose";
import {
    Column,
    CreateDateColumn,
    Entity,
    ManyToOne,
    UpdateDateColumn,
} from "typeorm";
import { TenantEntity } from "../../../auth/tenant/entities/tenant.entity.js";
import { EncryptedJsonTransformer } from "../../../platform/data-encryption/index.js";
import type { CredentialHeaders } from "../domain/credential-headers.js";
import {
    type RetiredSigningKey,
    retiredKeysOf,
} from "../domain/retired-keys.js";
import { KeyUsageType } from "../types/key-usage-type.js";

/**
 * Key usage types for cryptographic operations.
 */
export enum KeyUsage {
    Sign = "sign",
    Encrypt = "encrypt",
}

/**
 * KeyChainEntity represents a complete signing key setup.
 *
 * This unified model encapsulates:
 * - An optional root CA key (for internal certificate chains)
 * - An active signing key with its certificate
 * - The previous key (the one the last rotation replaced)
 * - Retired keys (public material until their certificates expire)
 * - Rotation policy
 *
 * External consumers (e.g., issuance config) reference this entity by its `id`.
 * The embedded root CA (if present) signs the signing key's certificates.
 * This eliminates orphaned keys and simplifies lifecycle management.
 */
@Entity("key_chain")
export class KeyChainEntity {
    /**
     * Unique identifier for the key chain.
     * This is the ID referenced by other entities (e.g., a credential configuration's keyChainId).
     */
    @Column("varchar", { primary: true })
    id!: string;

    /**
     * Tenant ID for the key chain.
     */
    @Column("varchar", { primary: true })
    tenantId!: string;

    /**
     * The tenant that owns this key chain.
     */
    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    /**
     * Human-readable description of the key chain.
     */
    @Column("varchar", { nullable: true })
    description?: string;

    /**
     * The purpose/role of this key chain in the system.
     */
    @Column("varchar")
    usageType!: KeyUsageType;

    /**
     * The usage type of the keys (sign or encrypt).
     */
    @Column("varchar", { default: "sign" })
    usage!: KeyUsage;

    /**
     * The KMS provider used for this key chain.
     * References a configured KMS provider name.
     */
    @Column("varchar", { default: "db" })
    kmsProvider!: string;

    /**
     * External key identifier for cloud KMS providers.
     * This field stores the provider-specific key reference for the active signing key.
     */
    @Column("varchar", { nullable: true })
    externalKeyId?: string;

    /**
     * External key identifier for cloud KMS providers for the root CA key.
     * Used when rotating internal-chain key chains backed by external KMS.
     */
    @Column("varchar", { nullable: true })
    rootExternalKeyId?: string;

    // ─────────────────────────────────────────────────────────
    // ROOT CA (optional - for internal certificate chains)
    // ─────────────────────────────────────────────────────────

    /**
     * Root CA key material (JWK).
     * Encrypted at rest using AES-256-GCM.
     * Null for standalone keys that use self-signed or externally issued certificates.
     */
    @Column("text", {
        transformer: EncryptedJsonTransformer,
        nullable: true,
    })
    rootJwk?: JWK;

    /**
     * Root CA certificate in PEM format.
     * Self-signed certificate for the root CA key.
     */
    @Column("text", { nullable: true })
    rootCertificate?: string;

    // ─────────────────────────────────────────────────────────
    // ACTIVE SIGNING KEY
    // ─────────────────────────────────────────────────────────

    /**
     * Active signing key material (JWK).
     * Encrypted at rest using AES-256-GCM.
     * This is the key used for signing operations.
     */
    @Column("text", { transformer: EncryptedJsonTransformer })
    activeJwk!: JWK;

    /**
     * Certificate for the active signing key in PEM format.
     * Either CA-signed (if rootKey exists) or self-signed.
     */
    @Column("text")
    activeCertificate!: string;

    // ─────────────────────────────────────────────────────────
    // ROTATION
    // ─────────────────────────────────────────────────────────

    /**
     * Whether automatic key rotation is enabled.
     */
    @Column("boolean", { default: false })
    rotationEnabled!: boolean;

    /**
     * Rotation interval in days. Key material will be rotated after this many days.
     */
    @Column("int", { nullable: true })
    rotationIntervalDays?: number;

    /**
     * Certificate validity in days when generating new certificates.
     */
    @Column("int", { nullable: true })
    certValidityDays?: number;

    /**
     * Timestamp of when the key was last rotated.
     */
    @Column({ nullable: true })
    lastRotatedAt?: Date;

    // ─────────────────────────────────────────────────────────
    // PREVIOUS KEY (the key the last rotation replaced)
    // ─────────────────────────────────────────────────────────

    /**
     * Previous signing key material (JWK).
     * Encrypted at rest using AES-256-GCM.
     * Kept after rotation; its public part stays published with the
     * retired keys until its certificate chain expires.
     */
    @Column("text", {
        transformer: EncryptedJsonTransformer,
        nullable: true,
    })
    previousJwk?: JWK;

    /**
     * Certificate for the previous signing key in PEM format.
     */
    @Column("text", { nullable: true })
    previousCertificate?: string;

    /**
     * End of the previous key's certificate chain: until then the key
     * stays published.
     */
    @Column({ nullable: true })
    previousKeyExpiry?: Date;

    // ─────────────────────────────────────────────────────────
    // RETIRED KEYS (public material, kept until their certificate expires)
    // ─────────────────────────────────────────────────────────

    /**
     * Signing keys replaced by rotation, oldest first: public key and
     * certificate chain, kept until the chain expires so that what they
     * signed still verifies. Never private material. A previous key of the
     * single slot above is folded in by {@link retiredKeysOf}.
     */
    @Column("json", { nullable: true })
    retiredKeys?: RetiredSigningKey[] | null;

    // ─────────────────────────────────────────────────────────
    // CREDENTIAL HEADERS
    // ─────────────────────────────────────────────────────────

    /**
     * Headers that credentials signed with this attestation key chain carry
     * besides the certificate chain: `x5u` and the certificate thumbprint,
     * and where an mDOC carries `x5chain`.
     * Null when none is set.
     */
    @Column("json", { nullable: true })
    credentialHeaders?: CredentialHeaders | null;

    // ─────────────────────────────────────────────────────────
    // TIMESTAMPS
    // ─────────────────────────────────────────────────────────

    /**
     * The timestamp when the key chain was created.
     */
    @CreateDateColumn()
    createdAt!: Date;

    /**
     * The timestamp when the key chain was last updated.
     */
    @UpdateDateColumn()
    updatedAt!: Date;

    // ─────────────────────────────────────────────────────────
    // HELPER METHODS
    // ─────────────────────────────────────────────────────────

    /**
     * Returns true if this key chain has an internal CA (root key).
     */
    hasInternalCa(): boolean {
        return this.rootJwk != null && this.rootCertificate != null;
    }

    /**
     * Returns the public keys for JWKS: the active key and every retired key
     * whose certificate chain has not expired at `now`.
     */
    getPublicKeys(now: Date = new Date()): JWK[] {
        const keys: JWK[] = [];
        if (this.activeJwk) {
            keys.push(this.getPublicJwk(this.activeJwk));
        }
        for (const retired of retiredKeysOf(this, now)) {
            keys.push(retired.publicJwk);
        }
        return keys;
    }

    private getPublicJwk(jwk: JWK): JWK {
        // Remove private key components
        const { d, p, q, dp, dq, qi, k, ...publicJwk } = jwk as Record<
            string,
            unknown
        >;
        return publicJwk as JWK;
    }
}
