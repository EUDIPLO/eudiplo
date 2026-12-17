import { BitsPerStatus } from "@owf/token-status-list";
import {
    Column,
    CreateDateColumn,
    Entity,
    ManyToOne,
    VersionColumn,
} from "typeorm";
import { TenantEntity } from "../../../auth/tenant/entities/tenant.entity.js";

/**
 * Entity representing a status list for a tenant.
 * Multiple status lists can exist per tenant, optionally bound to specific credential configurations.
 */
@Entity()
export class StatusListEntity {
    /**
     * Unique identifier for the status list.
     */
    @Column("varchar", { primary: true })
    id!: string;

    @Column("varchar", { nullable: true })
    description?: string;

    /**
     * The ID of the tenant to which the status list belongs.
     */
    @Column("varchar", { primary: true })
    tenantId!: string;

    /**
     * The tenant that owns this object.
     */
    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    /**
     * Optional credential configuration ID that this status list is exclusively bound to.
     * If null, this is a shared status list available for any credential configuration.
     */
    @Column("varchar", { nullable: true })
    credentialConfigurationId?: string | null;

    /**
     * Optional key chain ID to use for signing this status list's JWT.
     * If null, uses the tenant's default StatusList key chain.
     */
    @Column("varchar", { nullable: true })
    keyChainId?: string | null;

    /**
     * The elements of the status list.
     */
    @Column("json")
    elements!: number[];

    /**
     * Where releases before `allocationOrder` kept the free indexes, taking
     * one by writing the shorter array. Always empty for a list this release
     * wrote, so an instance of such a release that still runs during a
     * rolling update finds nothing to take here. A list such an instance
     * creates has its free indexes here and no {@link freeCount} until this
     * release takes it over.
     */
    @Column("json")
    stack!: number[];

    /**
     * The list's indexes in the random order they are handed out, written
     * when the list opens for allocation. Only the first {@link freeCount}
     * entries are free; the ones after them were handed out. Read the free
     * ones with `freeStatusIndexes`. Null: see {@link stack}.
     */
    @Column("json", { nullable: true })
    allocationOrder!: number[] | null;

    /**
     * How many entries at the start of {@link allocationOrder} are still
     * free. An allocation takes the last of them and lowers this number, so
     * issuing a credential writes one integer instead of the whole array.
     * Null: see {@link stack}.
     */
    @Column("int", { nullable: true })
    freeCount!: number | null;

    /**
     * The number of bits used for each status in the status list.
     */
    @Column("int")
    bits!: BitsPerStatus;

    /**
     * The JSON Web Token (JWT) for the status list.
     */
    @Column("varchar", { nullable: true })
    jwt?: string;

    /**
     * Base64url-encoded CBOR Web Token (CWT) for the status list.
     * Cached alongside JWT to avoid re-signing on each CWT request.
     */
    @Column("text", { nullable: true })
    cwt?: string;

    /**
     * When the current JWT expires (based on TTL).
     * Used for lazy regeneration - JWT is regenerated on request when expired.
     */
    @Column({ nullable: true })
    expiresAt?: Date;

    /**
     * The URI of the list's JWT token when the list is served from the
     * tenant's publication target (`publicBaseUrl`), fixed when the list is
     * created: it is part of every credential the list was used for. Null:
     * EUDIPLO's own status list endpoint.
     */
    @Column("varchar", { nullable: true })
    uri?: string | null;

    /**
     * The URI of the list's CWT token when the list is served from the
     * publication target; null like {@link uri}. Object storage serves one
     * object per URL, so the two tokens have two URIs there.
     */
    @Column("varchar", { nullable: true })
    cwtUri?: string | null;

    /**
     * Whether the cached tokens were signed after the last push to the
     * tenant's publication target. Set whenever tokens are cached.
     */
    @Column("boolean", { default: true })
    publicationPending!: boolean;

    /**
     * Fingerprint of the target the current tokens were pushed to, so a
     * changed target pushes every list again.
     */
    @Column("varchar", { nullable: true })
    publishedTarget?: string | null;

    /** When the tokens were last pushed. */
    @Column({ type: Date, nullable: true })
    publishedAt?: Date | null;

    /** Failed pushes since the last successful one. */
    @Column("int", { default: 0 })
    publicationAttempts!: number;

    /** Not before this time is a failed push retried. */
    @Column({ type: Date, nullable: true })
    publicationRetryAt?: Date | null;

    /** Why the last push failed; null after a successful one. */
    @Column("varchar", { nullable: true })
    publicationError?: string | null;

    /**
     * `<expiry in ms>:<random>` while one worker pushes this list, so two
     * instances never write an older token over a newer one. Taken and
     * released with a compare-and-set on the whole value.
     */
    @Column("varchar", { nullable: true })
    publicationLease?: string | null;

    /**
     * Optimistic locking version for concurrency control.
     * Incremented on every modification to elements, cached tokens or
     * bindings, so tokens are never cached for values that changed while they
     * were signed. Allocation changes only `freeCount` and does not increment
     * it; it locks the row instead.
     */
    @VersionColumn()
    version!: number;

    /**
     * Timestamp when this status list was created.
     */
    @CreateDateColumn()
    createdAt!: Date;
}
