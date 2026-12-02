import type {
    SessionCleanupMode,
    SessionRetentionDefaults,
} from "./domain/session-retention.js";

export const SESSION_SETTINGS = Symbol("SESSION_SETTINGS");

/** Deployment defaults of the session retention, from the environment. */
export interface SessionSettings {
    defaultTtlSeconds: number;
    defaultCleanupMode: SessionCleanupMode;
    /** Null follows the TTL. */
    defaultEvidenceRetentionSeconds: number | null;
    /** Null keeps session logs until their session is deleted. */
    defaultLogRetentionSeconds: number | null;
    defaultKeepIssuanceRecords: boolean;
}

/** The settings as defaults of {@link retentionForTenant}. */
export function retentionDefaults(
    settings: SessionSettings,
): SessionRetentionDefaults {
    return {
        ttlSeconds: settings.defaultTtlSeconds,
        cleanupMode: settings.defaultCleanupMode,
        evidenceRetentionSeconds: settings.defaultEvidenceRetentionSeconds,
        logRetentionSeconds: settings.defaultLogRetentionSeconds,
        keepIssuanceRecords: settings.defaultKeepIssuanceRecords,
    };
}
