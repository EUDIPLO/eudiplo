import { Column, Entity, ManyToOne, PrimaryColumn } from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import { epochMilliseconds } from "../../../../database/epoch-milliseconds.transformer.js";
import { EncryptedStringTransformer } from "../../../data-encryption/encrypted-column.transformer.js";
import type { SecretField } from "../../domain/secret-fields.js";
import type { TenantSecretSource } from "../domain/tenant-secret.js";

/** A secret a tenant defined (`/api/secrets`). */
@Entity("tenant_secret_entity")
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
