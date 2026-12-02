import { ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import {
    MAX_RETENTION_SECONDS,
    SessionCleanupMode,
} from "../domain/session-retention.js";

const UpdateSessionConfigSchema = z
    .object({
        ttlSeconds: z.coerce
            .number()
            .int()
            .min(60)
            .max(MAX_RETENTION_SECONDS)
            .nullable()
            .optional(),
        cleanupMode: z.enum(SessionCleanupMode).optional(),
        evidenceRetentionSeconds: z.coerce
            .number()
            .int()
            .min(60)
            .max(MAX_RETENTION_SECONDS)
            .nullable()
            .optional(),
        logRetentionSeconds: z.coerce
            .number()
            .int()
            .min(60)
            .max(MAX_RETENTION_SECONDS)
            .nullable()
            .optional(),
        keepIssuanceRecords: z.boolean().nullable().optional(),
    })
    .strict();

/**
 * DTO for updating session storage configuration.
 */
export class UpdateSessionConfigDto extends createZodDto(
    UpdateSessionConfigSchema,
) {
    /**
     * Time-to-live for sessions in seconds.
     * After this period, sessions are eligible for cleanup.
     * If not set or null, uses the global SESSION_TTL environment variable.
     */
    @ApiPropertyOptional({
        description:
            "Retention of session claims in seconds; see SessionStorageConfig. Set to null to use global default.",
        example: 86400,
        minimum: 60,
    })
    ttlSeconds?: number | null;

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

    @ApiPropertyOptional({
        description:
            "Retention in seconds of evidence: presented credentials and their verification results. Set to null to use the global default (SESSION_EVIDENCE_RETENTION, or the TTL).",
        example: 31536000,
        minimum: 60,
        nullable: true,
        type: Number,
    })
    evidenceRetentionSeconds?: number | null;

    @ApiPropertyOptional({
        description:
            "Retention in seconds of stored session log entries. Set to null to use the global default (SESSION_LOG_RETENTION, or until the session is deleted).",
        example: 2592000,
        minimum: 60,
        nullable: true,
        type: Number,
    })
    logRetentionSeconds?: number | null;

    @ApiPropertyOptional({
        description:
            "Keep issuance records: issuance sessions whose credentials carry a status cannot be deleted, and the retention job only anonymizes them. Set to null to use the global default (SESSION_KEEP_ISSUANCE_RECORDS).",
        nullable: true,
        type: Boolean,
    })
    keepIssuanceRecords?: boolean | null;
}
