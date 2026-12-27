import Joi from "joi";

export const AUDIT_LOG_VALIDATION_SCHEMA = Joi.object({
    AUDIT_LOG_RETENTION_DAYS: Joi.number()
        .integer()
        .min(0)
        .default(0)
        .description(
            "Delete tenant activity audit log entries older than N days. Set to 0 to disable time-based pruning.",
        )
        .meta({ group: "log", order: 80 }),
    AUDIT_LOG_MAX_ENTRIES_PER_TENANT: Joi.number()
        .integer()
        .min(0)
        .default(0)
        .description(
            "Keep only the newest N tenant activity audit log entries per tenant in each of six groups (access, exports of the register and the tenant, exports of configuration, exports of key chains, actions on sessions, credentials and deliveries, changes), and the newest N records of pruning runs. Set to 0 to disable count-based pruning.",
        )
        .meta({ group: "log", order: 90 }),
    AUDIT_LOG_READS: Joi.boolean()
        .default(false)
        .description(
            "Record reads of sessions, session logs, session events and the credential status of a session, and of the event register and the audit log, in the tenant audit log. Identical reads are recorded at most once per minute.",
        )
        .meta({ group: "log", order: 91 }),
    AUDIT_LOG_DENIALS: Joi.boolean()
        .default(true)
        .description(
            "Record management API requests answered 401 or 403 for a known tenant, and failed client authentication at the token endpoint, in the tenant audit log. Identical entries are recorded at most once per minute.",
        )
        .meta({ group: "log", order: 92 }),
});
