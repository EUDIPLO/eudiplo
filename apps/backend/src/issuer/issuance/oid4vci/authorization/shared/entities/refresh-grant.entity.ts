import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    ManyToOne,
    PrimaryColumn,
} from "typeorm";
import { TenantEntity } from "../../../../../../auth/tenant/entities/tenant.entity.js";

/**
 * A refresh grant of the built-in authorization server whose refresh token
 * carries the claims (`refreshTokenClaims: "token"`). It holds no claims and
 * no personal data: only the tenant, the expiry and the hash of the ID of
 * the current token. A sealed token is refused without its row.
 */
@Entity("refresh_grant")
@Index("IDX_refresh_grant_expires_at", ["expiresAt"])
export class RefreshGrantEntity {
    /** Grant ID, as the sealed token names it (`gid`). */
    @PrimaryColumn("uuid")
    id!: string;

    @Column("varchar")
    tenantId!: string;

    @ManyToOne(() => TenantEntity, { onDelete: "CASCADE" })
    tenant?: TenantEntity;

    /** SHA-256 of the ID of the current token (`jti`). */
    @Column("varchar")
    tokenIdHash!: string;

    /** The grant ends here; refreshing keeps it. */
    @Column()
    expiresAt!: Date;

    @CreateDateColumn()
    createdAt!: Date;
}
