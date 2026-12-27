import type { SessionCleanupMode } from "../../../session/domain/session-retention.js";
import { ConflictError } from "../../../shared/domain/conflict-error.js";
import { NotFoundError } from "../../../shared/domain/not-found-error.js";
import type { ClientData } from "../../client/domain/client-data.js";
import type { StatusListPublication } from "../schemas/status-list-publication.schema.js";

/**
 * The tenant's key chain per usage type, used where no configuration names
 * one.
 */
export interface DefaultKeyChains {
    access?: string;
    authorizationServer?: string;
}

/** The usage types `defaultKeyChains` has an entry for. */
export const DEFAULT_KEY_CHAIN_ENTRIES = [
    "access",
    "authorizationServer",
] as const;

/** The map, or null when it names no key chain. */
export function defaultKeyChainsOrNull(
    value: DefaultKeyChains | null | undefined,
): DefaultKeyChains | null {
    return value && Object.keys(value).length > 0 ? value : null;
}

export interface TenantData {
    id: string;
    name: string;
    description?: string | null;
    status: "active" | null;
    sessionConfig?: {
        ttlSeconds?: number;
        cleanupMode?: SessionCleanupMode;
        evidenceRetentionSeconds?: number;
        logRetentionSeconds?: number;
        keepIssuanceRecords?: boolean;
    } | null;
    statusListConfig?: {
        capacity?: number;
        bits?: 1 | 2 | 4 | 8;
        ttl?: number;
        immediateUpdate?: boolean;
        enableAggregation?: boolean;
    } | null;
    defaultKeyChains?: DefaultKeyChains | null;
    /**
     * Written by imports only; never read back into tenant data, so it
     * cannot reach a response or an audit entry.
     */
    statusListPublication?: StatusListPublication | null;
    /**
     * Refuses tokens of the identity provider issued before the tenant was
     * created with the ID of a deleted one or before its delete
     * failed after accounts were removed, and every token while the tenant
     * is deleted (`deleteClaim`). Only read by `getForToken`, so it cannot
     * reach a response or an audit entry.
     */
    tokensValidAfter?: Date | null;
    clients?: ClientData[];
}
export type TenantUpdate = Partial<Omit<TenantData, "id" | "clients">>;
export class TenantNotFound extends NotFoundError {
    constructor(readonly tenantId: string) {
        super(`Tenant '${tenantId}' not found`);
        this.name = "TenantNotFound";
    }
}

/**
 * The identity provider still holds accounts for a tenant ID no tenant has,
 * such as those of a tenant an earlier version deleted: the new tenant would
 * admit them.
 */
export class TenantIdentitiesRemain extends ConflictError {
    constructor(tenantId: string, users: number, clients: number) {
        super(
            `Keycloak still has accounts for the tenant ID '${tenantId}' (${users} user(s), ${clients} client(s)), which could use the new tenant. Choose another ID, or remove them: DELETE /api/tenant/${tenantId} removes all but clients that were created directly in Keycloak.`,
        );
        this.name = "TenantIdentitiesRemain";
    }
}

/**
 * How long a delete keeps other deletes of the tenant away without a sign of
 * life. A delete that a crash interrupted can be repeated after that.
 */
export const DELETE_CLAIM_MS = 10 * 60 * 1000;

const LAST_DATE_MS = 8.64e15;

/**
 * The `tokensValidAfter` by which a delete claims its tenant: no token is that
 * new, so all are refused. It counts back from the last possible date to tell
 * when the claim was made, and so belongs to one delete.
 */
export function deleteClaim(claimedAt: Date): Date {
    return new Date(LAST_DATE_MS - claimedAt.getTime());
}

/** Whether a delete claimed the tenant, also when it was interrupted. */
export function isDeleteClaim(tokensValidAfter: Date | null): boolean {
    return (
        tokensValidAfter !== null &&
        tokensValidAfter.getTime() > LAST_DATE_MS / 2
    );
}

/** Whether a delete claimed the tenant and may still run. */
export function isBeingDeleted(
    tokensValidAfter: Date | null,
    now: Date,
): boolean {
    if (!tokensValidAfter || !isDeleteClaim(tokensValidAfter)) return false;
    const claimedAt = LAST_DATE_MS - tokensValidAfter.getTime();
    return now.getTime() < claimedAt + DELETE_CLAIM_MS;
}

/** Another delete of the tenant runs, or was interrupted a moment ago. */
export class TenantDeleteRunning extends ConflictError {
    constructor(readonly tenantId: string) {
        super(
            `Tenant '${tenantId}' is already being deleted. If the tenant is still there in ${DELETE_CLAIM_MS / 60_000} minutes, that delete was interrupted: delete the tenant again.`,
        );
        this.name = "TenantDeleteRunning";
    }
}

/**
 * A delete made no progress for so long that another one took over, after
 * which the tenant may even have been created again.
 */
export class TenantDeleteSuperseded extends ConflictError {
    constructor(readonly tenantId: string) {
        super(
            `The delete of tenant '${tenantId}' took too long and stopped, because another delete took over. If the tenant is still there, check whether it was created again before you delete it.`,
        );
        this.name = "TenantDeleteSuperseded";
    }
}

/**
 * A tenant ID maps to the same variable prefix, `EUDIPLO_<TENANT>__`, as the
 * ID of a stored tenant, such as `acme_shop` and `acme-shop`: the two could
 * name each other's environment variables.
 */
export class TenantVariablePrefixTaken extends ConflictError {
    constructor(
        readonly tenantId: string,
        readonly other: string,
    ) {
        super(
            `Tenant ID '${tenantId}' maps to the same variable prefix as the tenant '${other}', so the two could name each other's environment variables. Choose an ID that differs from '${other}' in more than '-' and '_'.`,
        );
        this.name = "TenantVariablePrefixTaken";
    }
}
