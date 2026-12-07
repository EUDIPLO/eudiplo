import { KMS_CREDENTIAL_PATHS } from "@eudiplo/config-format/secret-fields.js";
import { Column, Entity, ManyToOne, PrimaryColumn } from "typeorm";
import { TenantEntity } from "../../../auth/tenant/entities/tenant.entity.js";
import { epochMilliseconds } from "../../../database/epoch-milliseconds.transformer.js";
import { encryptedJsonPaths } from "../../../platform/data-encryption/encrypted-column.transformer.js";
import type { KmsConfig } from "../schemas/kms-config.schema.js";

/**
 * A tenant's own KMS configuration (`/api/key-chain/providers/config`, the
 * `KmsConfig` document of a tenant folder or bundle). One row per tenant
 * once the configuration was written, also after it was removed: the row
 * then has no `config` and keeps the one-time import of a 10.x `kms.json`
 * from running again.
 */
@Entity("tenant_kms_config_entity")
export class TenantKmsConfigEntity {
    @PrimaryColumn("varchar")
    tenantId!: string;

    @ManyToOne(() => TenantEntity, { onDelete: "CASCADE" })
    tenant!: TenantEntity;

    /**
     * The configuration as stored: `${VAR}` placeholders unresolved, secret
     * references kept, literal credentials encrypted at rest. Null while the
     * tenant has no providers of its own.
     */
    @Column("json", {
        nullable: true,
        transformer: encryptedJsonPaths(...KMS_CREDENTIAL_PATHS),
    })
    config?: KmsConfig | null;

    /**
     * Changes, to a random number, with every write, so that every process
     * notices a change another one made.
     */
    @Column("int")
    revision!: number;

    @Column({ type: "bigint", transformer: epochMilliseconds })
    updatedAt!: Date;

    /** When the tenant's 10.x `kms.json` was imported, or null. */
    @Column({ type: "bigint", nullable: true, transformer: epochMilliseconds })
    fileImportedAt?: Date | null;

    /**
     * Why the one-time import of the tenant's `kms.json` failed, or null.
     * While it is set, the tenant's key operations fail with it, and the next
     * startup tries the import again.
     */
    @Column("text", { nullable: true })
    fileImportError?: string | null;
}
