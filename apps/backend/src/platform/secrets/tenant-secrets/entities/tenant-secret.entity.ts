import { Column, Entity, Index, ManyToOne, PrimaryColumn } from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import { epochMilliseconds } from "../../../../database/epoch-milliseconds.transformer.js";
import { EncryptedStringTransformer } from "../../../data-encryption/encrypted-column.transformer.js";
import type { SecretField } from "../../domain/secret-fields.js";
import type { TenantSecretSource } from "../domain/tenant-secret.js";

/** The index that finds the secret of a tenant reading a source. */
const TENANT_SECRET_SOURCE_INDEX = "IDX_tenant_secret_entity_tenant_source";

/** A secret a tenant defined (`/api/secrets`). */
@Entity("tenant_secret_entity")
@Index(TENANT_SECRET_SOURCE_INDEX, ["tenantId", "sourceIdentity"])
export class TenantSecretEntity {
    @PrimaryColumn("varchar")
    id!: string;

    @Column("varchar", { primary: true })
    tenantId!: string;

    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    @Column("varchar", { nullable: true })
    description?: string | null;

    /** Where the value is read; never the value. */
    @Column("json")
    source!: TenantSecretSource;

    /**
     * What names the source of an `env` or `vault` secret
     * (`secretSourceIdentity`), so that the secret reading a source is
     * found by an index; null for a stored secret. Written with `source`.
     */
    @Column("varchar", { nullable: true })
    sourceIdentity?: string | null;

    /**
     * The value of a `stored` secret, encrypted at rest. Not selected by
     * default, so that no read of the resource loads it.
     */
    @Column("text", {
        nullable: true,
        select: false,
        transformer: EncryptedStringTransformer,
    })
    value?: string | null;

    @Column("json")
    uses!: SecretField[];

    @Column("json", { nullable: true })
    destinations?: string[] | null;

    /** The value may go to any address the outbound URL policy allows. */
    @Column("boolean", { default: false })
    allowAnyDestination!: boolean;

    /** When the stored value was last written. */
    @Column({ type: "bigint", nullable: true, transformer: epochMilliseconds })
    valueUpdatedAt?: Date | null;

    /** Counts the changes, so that a replace applies to what it read. */
    @Column("int", { default: 0 })
    revision!: number;

    @Column({ type: "bigint", transformer: epochMilliseconds })
    createdAt!: Date;

    @Column({ type: "bigint", transformer: epochMilliseconds })
    updatedAt!: Date;
}
