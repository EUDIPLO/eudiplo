import {
    Column,
    CreateDateColumn,
    Entity,
    ManyToOne,
    PrimaryColumn,
} from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import type { CredentialConfigVersionContent } from "../domain/credential-config-version.js";

/**
 * One version of a credential configuration, kept so that the content a
 * session was issued under stays readable after the configuration changed
 * or was deleted.
 */
@Entity()
export class CredentialConfigVersionEntity {
    @PrimaryColumn("varchar")
    tenantId!: string;

    @PrimaryColumn("varchar")
    credentialConfigId!: string;

    @PrimaryColumn("int")
    version!: number;

    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    /** The versioned fields of the configuration in this version. */
    @Column("json")
    content!: CredentialConfigVersionContent;

    @CreateDateColumn()
    createdAt!: Date;
}
