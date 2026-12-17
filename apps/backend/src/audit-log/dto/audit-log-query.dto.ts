import { z } from "zod";
import {
    orderedRange,
    repeatable,
    timestamp,
} from "../../shared/common/zod/query-params.js";
import {
    AUDIT_ACTION_TYPES,
    AUDIT_ACTOR_TYPES,
    AUDIT_OBJECT_TYPES,
} from "../audit-action-types.js";
import type { AuditLogFilter } from "../audit-log.service.js";

const MAX_ID_LENGTH = 255;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

const identifier = z.string().trim().min(1).max(MAX_ID_LENGTH);

// The descriptions are the query parameters' OpenAPI documentation.
const filterFields = {
    from: timestamp.optional().meta({
        description:
            "Only entries recorded at or after this time (ISO 8601 with offset)",
    }),
    to: timestamp.optional().meta({
        description:
            "Only entries recorded at or before this time (ISO 8601 with offset)",
    }),
    actionType: repeatable(z.enum(AUDIT_ACTION_TYPES)).optional().meta({
        description:
            "Filter by action. Repeat the parameter to match any of several actions.",
    }),
    objectType: z.enum(AUDIT_OBJECT_TYPES).optional().meta({
        description:
            "Filter by the kind of object an action is about, e.g. `oidc_client` for the actions on OpenID Connect clients but not on their secrets. Combined with `actionType`, both must match.",
    }),
    actorType: z.enum(AUDIT_ACTOR_TYPES).optional().meta({
        description: "Filter by the kind of actor",
    }),
    actorId: identifier.optional().meta({
        description: "Id of the user or client that acted (exact match)",
    }),
    requestId: identifier.optional().meta({
        description:
            "The `X-Request-Id` header of the call that caused the entry (exact match). Recorded only when the caller or a reverse proxy sets the header.",
    }),
    q: identifier.optional().meta({
        description:
            "Text to find, ignoring case, in the action (as written, `credential_config_created`, or as the web client shows it, `Credential Config Created`), in the id of the actor or the client it used (`actorId`, `actorDisplay`), or in the name of a changed field. SQLite ignores case only for ASCII letters",
    }),
};

/**
 * Query of `GET /admin/audit-logs`: the newest entries that match the
 * filters, at most `limit`. Unknown parameters are ignored, as they were
 * before the filters existed.
 */
export const AuditLogListQueryDto = z
    .object({
        // Read with parseInt as before the filters existed: a missing or
        // unreadable limit means the default, an out-of-range one is clamped.
        limit: z
            .preprocess(
                (value) => {
                    const parsed = Number.parseInt(String(value ?? ""), 10);
                    return Number.isNaN(parsed) ? undefined : parsed;
                },
                // parseInt already gave an integer; any size is clamped.
                z
                    .number()
                    .default(DEFAULT_LIMIT)
                    .transform((limit) =>
                        Math.max(1, Math.min(limit, MAX_LIMIT)),
                    ),
            )
            .meta({
                description: `Maximum number of entries to return (1–${MAX_LIMIT}, default ${DEFAULT_LIMIT})`,
            }),
        ...filterFields,
    })
    .refine(...orderedRange("from", "to"));
export type AuditLogListQueryDto = z.infer<typeof AuditLogListQueryDto>;

/**
 * Query of `GET /admin/audit-logs/search`: one page of the entries that match
 * the filters, newest first.
 */
export const AuditLogSearchQueryDto = z
    .object({
        page: z.coerce
            .number()
            .int()
            .min(1)
            .default(1)
            .meta({ description: "Page number (1-based)" }),
        pageSize: z.coerce
            .number()
            .int()
            .min(1)
            .max(100)
            .default(25)
            .meta({ description: "Number of entries per page" }),
        ...filterFields,
    })
    .strict()
    .refine(...orderedRange("from", "to"));
export type AuditLogSearchQueryDto = z.infer<typeof AuditLogSearchQueryDto>;

// The filter fields of both queries are what the service filters by.
type AssertFilter<T extends AuditLogFilter> = T;
// biome-ignore lint/correctness/noUnusedVariables: only checked by the compiler
type AuditLogQueryFilters = [
    AssertFilter<Omit<AuditLogListQueryDto, "limit">>,
    AssertFilter<Omit<AuditLogSearchQueryDto, "page" | "pageSize">>,
];
