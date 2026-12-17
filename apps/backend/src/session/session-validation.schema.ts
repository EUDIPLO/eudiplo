import Joi from "joi";
import { MAX_RETENTION_SECONDS } from "./domain/session-retention.js";

/**
 * Module for managing user sessions.
 */

export const SESSION_VALIDATION_SCHEMA = Joi.object({
    SESSION_TIDY_UP_INTERVAL: Joi.number()
        .integer()
        .min(60)
        .default(60 * 60)
        .description(
            "Interval in seconds to run session tidy up, at least 60. A run still in progress when the next one is due delays it to the following interval.",
        )
        .meta({ group: "session", order: 10 }),
    SESSION_TTL: Joi.number()
        .integer()
        .min(60)
        .max(MAX_RETENTION_SECONDS)
        .default(24 * 60 * 60)
        .description(
            "Default retention of session claims in seconds: after it, claims, offers, requests and keys are cleared, or the session is deleted (see SESSION_CLEANUP_MODE). Also limits how long a pre-authorized code is valid. Can be overridden per tenant.",
        )
        .meta({ group: "session", order: 20 }),
    SESSION_CLEANUP_MODE: Joi.string()
        .valid("full", "anonymize")
        .default("full")
        .description(
            "Default cleanup mode. 'full' deletes a session once both its TTL and its evidence retention have passed, except kept issuance records and sessions under legal hold; 'anonymize' never deletes sessions and only clears their personal data. Can be overridden per tenant.",
        )
        .meta({ group: "session", order: 30 }),
    SESSION_EVIDENCE_RETENTION: Joi.number()
        .integer()
        .min(60)
        .max(MAX_RETENTION_SECONDS)
        .optional()
        .description(
            "Default retention in seconds of evidence: presented credentials and their verification results. Unset, evidence follows the session TTL. With SESSION_CLEANUP_MODE=full a session is deleted once both its TTL and its evidence retention have passed. Can be overridden per tenant.",
        )
        .meta({ group: "session", order: 40 }),
    SESSION_LOG_RETENTION: Joi.number()
        .integer()
        .min(60)
        .max(MAX_RETENTION_SECONDS)
        .optional()
        .description(
            "Default retention in seconds of stored session log entries, counted from each entry. Unset, they are kept until their session is deleted. Can be overridden per tenant.",
        )
        .meta({ group: "session", order: 50 }),
    SESSION_KEEP_ISSUANCE_RECORDS: Joi.boolean()
        .default(true)
        .description(
            "Default for keeping issuance records: issuance sessions whose credentials carry a status are never deleted, neither through the API nor by the retention job, which only anonymizes them. Can be overridden per tenant.",
        )
        .meta({ group: "session", order: 60 }),
});
