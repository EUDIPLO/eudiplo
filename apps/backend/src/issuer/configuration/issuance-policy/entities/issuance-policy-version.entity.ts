import {
    Column,
    CreateDateColumn,
    Entity,
    ManyToOne,
    PrimaryColumn,
} from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import type { IssuancePolicyRules } from "../domain/issuance-policy.js";

/**
 * One version of an issuance policy, kept so that the rules a session was
 * issued under stay readable after the policy changed.
 */
@Entity()
export class IssuancePolicyVersionEntity {
    @PrimaryColumn("varchar")
    tenantId!: string;

    @PrimaryColumn("varchar")
    policyId!: string;

    @PrimaryColumn("int")
    version!: number;

    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    @Column("varchar")
    oid!: string;

    @Column("varchar", { nullable: true })
    description?: string | null;

    @Column("json")
    rules!: IssuancePolicyRules;

    @CreateDateColumn()
    createdAt!: Date;
}
