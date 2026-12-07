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
