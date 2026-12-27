import {
    ApiHideProperty,
    ApiProperty,
    ApiPropertyOptional,
} from "@nestjs/swagger";
import { Column, Entity, OneToMany, PrimaryColumn } from "typeorm";
import { epochMilliseconds } from "../../../database/epoch-milliseconds.transformer.js";
import { encryptedJsonPaths } from "../../../platform/data-encryption/encrypted-column.transformer.js";
import { ClientEntity } from "../../client/entities/client.entity.js";
import type { StatusListPublication } from "../schemas/status-list-publication.schema.js";
import { DefaultKeyChains } from "./default-key-chains.js";
import { SessionStorageConfig } from "./session-storage-config.js";
import { StatusListConfig } from "./status-list-config.js";

export type TenantStatus = "active";

/**
 * Represents a tenant in the system.
 */
@Entity()
export class TenantEntity {
    /**
     * The unique identifier for the tenant.
     */
    @ApiProperty({ description: "Unique tenant identifier" })
    @PrimaryColumn()
    id!: string;

    /**
     * The name of the tenant.
     */
    @ApiProperty({ description: "Tenant display name" })
    @Column({ default: "EUDIPLO" })
    name!: string;

    /**
     * The description of the tenant.
     */
    @ApiPropertyOptional({
        description: "Tenant description",
        nullable: true,
    })
    @Column("varchar", { nullable: true })
    description?: string | null;

    /**
     * The current status of the tenant.
     */
    @ApiProperty({ description: "Tenant status", example: "active" })
    @Column("varchar", { nullable: true })
    status!: TenantStatus | null;

    /**
     * Session storage configuration for this tenant.
     * Controls how long sessions are kept and how they are cleaned up.
     */
    @ApiPropertyOptional({
        description:
            "Session storage configuration for this tenant. Controls TTL and cleanup behavior.",
        type: () => SessionStorageConfig,
    })
    @Column("json", { nullable: true })
    sessionConfig?: SessionStorageConfig | null;

    /**
     * Status list configuration for this tenant.
     * Capacity and bits apply to status lists created afterwards; TTL, update
     * mode and aggregation apply to all status lists of the tenant.
     */
    @ApiPropertyOptional({
        description:
            "Status list configuration for this tenant. Capacity and bits apply to status lists created afterwards; TTL, update mode and aggregation apply to all status lists of the tenant.",
        type: () => StatusListConfig,
    })
    @Column("json", { nullable: true })
    statusListConfig?: StatusListConfig | null;

    /**
     * Where the tenant's status list tokens are pushed after every update,
     * or null. Not part of any API response: it holds a credential, which is
     * encrypted at rest, and only loaded where a query selects it. Read and
     * written through `/api/status-list-config/publication`.
     */
    @ApiHideProperty()
    @Column("json", {
        nullable: true,
        select: false,
        transformer: encryptedJsonPaths("secretAccessKey"),
    })
    statusListPublication?: StatusListPublication | null;

    /**
     * The tenant's key chain per usage type, used where no configuration
     * names one.
     */
    @ApiPropertyOptional({
        description:
            "The tenant's key chain per usage type, used where no configuration names one. A usage type without an entry uses a key chain picked by rule.",
        type: () => DefaultKeyChains,
        nullable: true,
    })
    @Column("json", { nullable: true })
    defaultKeyChains?: DefaultKeyChains | null;

    /**
     * Tokens of the identity provider issued before then are refused: when
     * the tenant was created, for one whose ID a deleted tenant had, or when
     * its delete failed. Also holds the claim of a running delete
     * (`deleteClaim`). Otherwise null.
     */
    @ApiHideProperty()
    @Column({
        type: "bigint",
        nullable: true,
        select: false,
        transformer: epochMilliseconds,
    })
    tokensValidAfter?: Date | null;

    /**
     * The clients associated with the tenant.
     */
    @ApiPropertyOptional({
        description: "Clients associated with the tenant",
        type: () => [ClientEntity],
    })
    @OneToMany(
        () => ClientEntity,
        (client) => client.tenant,
    )
    clients!: ClientEntity[];
}
