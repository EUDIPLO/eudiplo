export const SessionCleanupMode = {
    Full: "full",
    Anonymize: "anonymize",
} as const;
export type SessionCleanupMode =
    (typeof SessionCleanupMode)[keyof typeof SessionCleanupMode];

/** Longest retention period a setting accepts: 100 years in seconds. */
export const MAX_RETENTION_SECONDS = 100 * 365 * 24 * 3600;

/**
 * Retention of one tenant's sessions, per data category:
 *
 * - claims (`ttlSeconds`): claims, offers, authorization requests and keys;
 * - evidence (`evidenceRetentionSeconds`): presented credentials and their
 *   verification results;
 * - session logs (`logRetentionSeconds`): null keeps them until their
 *   session is deleted;
 * - issuance records (`keepIssuanceRecords`): issuance sessions whose
 *   credentials carry a status are anonymized but never deleted.
 *
 * A session under legal hold is exempt from every category.
 */
export interface SessionRetentionSettings {
    ttlSeconds: number;
    cleanupMode: SessionCleanupMode;
    evidenceRetentionSeconds: number;
    logRetentionSeconds: number | null;
    keepIssuanceRecords: boolean;
}

/** Deployment defaults; a null evidence retention follows the TTL. */
export interface SessionRetentionDefaults
    extends Omit<SessionRetentionSettings, "evidenceRetentionSeconds"> {
    evidenceRetentionSeconds: number | null;
}

/** Current policy for one tenant; absent fields inherit deployment defaults. */
export interface TenantSessionRetention {
    tenantId: string;
    ttlSeconds?: number | null;
    cleanupMode?: SessionCleanupMode | null;
    evidenceRetentionSeconds?: number | null;
    logRetentionSeconds?: number | null;
    keepIssuanceRecords?: boolean | null;
}

export function retentionForTenant(
    tenant: TenantSessionRetention,
    defaults: SessionRetentionDefaults,
): SessionRetentionSettings {
    const ttlSeconds = tenant.ttlSeconds ?? defaults.ttlSeconds;
    return {
        ttlSeconds,
        cleanupMode: tenant.cleanupMode ?? defaults.cleanupMode,
        evidenceRetentionSeconds:
            tenant.evidenceRetentionSeconds ??
            defaults.evidenceRetentionSeconds ??
            ttlSeconds,
        logRetentionSeconds:
            tenant.logRetentionSeconds ?? defaults.logRetentionSeconds,
        keepIssuanceRecords:
            tenant.keepIssuanceRecords ?? defaults.keepIssuanceRecords,
    };
}

/**
 * Sessions created before this instant have their claims due for removal,
 * unless a legal hold names them.
 */
export function claimsCutoff(
    policy: Pick<SessionRetentionSettings, "ttlSeconds">,
    now: number,
): Date {
    return new Date(now - policy.ttlSeconds * 1000);
}

/** The part of the retention settings that protects sessions from deletion. */
export type SessionRetentionProtection = Pick<
    SessionRetentionSettings,
    "keepIssuanceRecords"
>;

/** Why a session may not be deleted, through the API or the retention job. */
export const SessionDeletionProtection = {
    /** A legal hold names the session or its reference. */
    LegalHold: "legal_hold",
    /** An issuance session with status entries while issuance records are kept. */
    IssuanceRecord: "issuance_record",
} as const;
export type SessionDeletionProtection =
    (typeof SessionDeletionProtection)[keyof typeof SessionDeletionProtection];
