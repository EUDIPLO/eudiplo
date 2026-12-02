import { ApiPropertyOptional } from "@nestjs/swagger";

import { SessionCleanupMode } from "../../../session/domain/session-retention.js";

/**
 * Configuration for session storage and cleanup behavior per tenant.
 */
export class SessionStorageConfig {
    /**
     * Time-to-live for sessions in seconds.
     * After this period, sessions are eligible for cleanup.
     * If not set, uses the global SESSION_TTL environment variable (default: 86400 = 24h).
     */
    @ApiPropertyOptional({
        description:
            "Retention of session claims in seconds: after it, claims, offers, requests and keys are cleared, or the session is deleted in cleanupMode 'full'. If not set, uses global SESSION_TTL.",
        example: 86400,
        minimum: 60,
    })
    ttlSeconds?: number;

    /**
     * Cleanup mode when sessions expire.
     * - 'full': Delete the entire session record (default)
     * - 'anonymize': Keep session metadata but remove personal data
     */
    @ApiPropertyOptional({
        description:
            "Cleanup mode: 'full' deletes a session once both its TTL and its evidence retention have passed, except kept issuance records and sessions under legal hold; 'anonymize' never deletes and only clears personal data.",
        enum: SessionCleanupMode,
        default: SessionCleanupMode.Full,
    })
    cleanupMode?: SessionCleanupMode;

    /**
     * Retention of presented credentials and their verification results
     * (evidence) in seconds. If not set, uses SESSION_EVIDENCE_RETENTION, or
     * the TTL when that is not set either.
     */
    @ApiPropertyOptional({
        description:
            "Retention in seconds of evidence: presented credentials and their verification results. If not set, uses SESSION_EVIDENCE_RETENTION, or the TTL. With cleanupMode 'full' a session is deleted once both its TTL and its evidence retention have passed.",
        example: 31536000,
        minimum: 60,
    })
    evidenceRetentionSeconds?: number;

    /**
     * Retention of stored session log entries in seconds. If not set, uses
     * SESSION_LOG_RETENTION, or keeps them until their session is deleted.
     */
    @ApiPropertyOptional({
        description:
            "Retention in seconds of stored session log entries. If not set, uses SESSION_LOG_RETENTION, or keeps them until their session is deleted.",
        example: 2592000,
        minimum: 60,
    })
    logRetentionSeconds?: number;

    /**
     * Whether issuance sessions whose credentials carry a status are kept:
     * never deleted through the API or by the retention job, which only
     * anonymizes them. If not set, uses SESSION_KEEP_ISSUANCE_RECORDS
     * (default true).
     */
    @ApiPropertyOptional({
        description:
            "Keep issuance records: issuance sessions whose credentials carry a status cannot be deleted, and the retention job only anonymizes them. If not set, uses SESSION_KEEP_ISSUANCE_RECORDS (default true).",
    })
    keepIssuanceRecords?: boolean;
}
