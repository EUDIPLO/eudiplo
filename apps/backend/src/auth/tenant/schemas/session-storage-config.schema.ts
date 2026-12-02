import { z } from "zod";
import { MAX_RETENTION_SECONDS } from "../../../session/domain/session-retention.js";

const SessionCleanupModeSchema = z
    .enum(["full", "anonymize"])
    .describe("Cleanup strategy for expired sessions.");

export const SessionStorageConfigSchema = z
    .strictObject({
        ttlSeconds: z.coerce
            .number()
            .int()
            .min(60)
            .max(MAX_RETENTION_SECONDS)
            .optional()
            .describe("Retention of session claims in seconds."),
        cleanupMode: SessionCleanupModeSchema.optional().describe(
            "Whether sessions are deleted once their retention ends ('full', except kept issuance records and sessions under legal hold) or only anonymized.",
        ),
        evidenceRetentionSeconds: z.coerce
            .number()
            .int()
            .min(60)
            .max(MAX_RETENTION_SECONDS)
            .optional()
            .describe(
                "Retention in seconds of presented credentials and their verification results; unset follows the TTL.",
            ),
        logRetentionSeconds: z.coerce
            .number()
            .int()
            .min(60)
            .max(MAX_RETENTION_SECONDS)
            .optional()
            .describe(
                "Retention in seconds of session log entries, counted from each entry; unset keeps them until their session is deleted.",
            ),
        keepIssuanceRecords: z
            .boolean()
            .optional()
            .describe(
                "Never delete issuance sessions whose credentials carry a status; the retention job only anonymizes them.",
            ),
    })
    .describe("Tenant session storage configuration.");
