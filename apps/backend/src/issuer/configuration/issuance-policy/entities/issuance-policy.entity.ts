import { Column, Entity, ManyToOne, PrimaryColumn } from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import type { IssuancePolicyRules } from "../domain/issuance-policy.js";

/**
 * The current version of a tenant's issuance policy. Every version, the
 * current one included, is also kept in {@link IssuancePolicyVersionEntity}.
 */
@Entity()
export class IssuancePolicyEntity {
    @PrimaryColumn("varchar")
    id!: string;

    @Column("varchar", { primary: true })
    tenantId!: string;

    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    @Column("varchar")
    oid!: string;

    @Column("varchar", { nullable: true })
    description?: string | null;

    @Column("json")
    rules!: IssuancePolicyRules;

    @Column("int")
    version!: number;
}
