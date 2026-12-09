import Joi from "joi";
import { MAX_STATUS_LIST_CAPACITY } from "../../shared/domain/status-list-capacity.js";
import { DEFAULT_STATUS_CHANGE_REASONS } from "./domain/status-change.js";

export const STATUS_LIST_VALIDATION_SCHEMA = Joi.object({
    STATUS_CAPACITY: Joi.number()
        .integer()
        .min(1)
        .max(MAX_STATUS_LIST_CAPACITY)
        .default(10000)
        .description(
            "The default capacity of the status list. Can be overridden per tenant.",
        )
        .meta({ group: "status", order: 10 }),
    STATUS_BITS: Joi.number()
        .valid(1, 2, 4, 8)
        .default(1)
        .description(
            "The default number of bits used per status entry. Can be overridden per tenant.",
        )
        .meta({ group: "status", order: 20 }),
    STATUS_TTL: Joi.number()
        .min(60)
        .default(3600)
        .description(
            "The default TTL in seconds for status list JWTs. Verifiers can cache the JWT until expiration. Can be overridden per tenant.",
        )
        .meta({ group: "status", order: 30 }),
    STATUS_IMMEDIATE_UPDATE: Joi.boolean()
        .default(false)
        .description(
            "If true, regenerate status list JWT immediately on every status change. If false (default), use lazy regeneration when TTL expires. Can be overridden per tenant.",
        )
        .meta({ group: "status", order: 40 }),
    STATUS_ENABLE_AGGREGATION: Joi.boolean()
        .default(true)
        .description(
            "If true (default), include aggregation_uri in status list JWTs. This allows relying parties to pre-fetch all status lists for offline validation per RFC draft-ietf-oauth-status-list Section 9. Can be overridden per tenant.",
        )
        .meta({ group: "status", order: 50 }),
    WALLET_UNIT_STATUS_CHECK_INTERVAL: Joi.number()
        .integer()
        .min(0)
        // Longer delays overflow setInterval, which then fires every 1 ms.
        .max(2_147_483)
        .default(3600)
        .description(
            "Interval in seconds at which the status lists and identifier lists of wallet unit attestations are checked, for credential configurations with revokeWithWalletUnit. A credential is revoked once its wallet unit is. 0 turns the check off. A fetched list is reused for its ttl (5 minutes without one), at most one hour and not past its exp.",
        )
        .meta({ group: "status", order: 60 }),
    STATUS_CHANGE_REASONS: Joi.string()
        .pattern(/^[a-z][a-z0-9_]{0,63}(,[a-z][a-z0-9_]{0,63})*$/)
        .default(DEFAULT_STATUS_CHANGE_REASONS.join(","))
        .description(
            "Comma-separated reason codes a status change (POST /api/session/revoke, revoke by reference, bulk revocation) may carry, lower case with digits and underscores. A request with another reason is rejected with 400. The reason is stored with the status entry and reported in the audit log and the credentials.status_changed event, never in the status list.",
        )
        .meta({ group: "status", order: 70 }),
    STATUS_LIST_RECONCILE_ON_STARTUP: Joi.boolean()
        .default(true)
        .description(
            "If true (default), every start compares each status list with the latest credential.status_changed event per entry in the event register and re-applies revocations and suspensions a database restore undid, then publishes the list again. Never reinstates a credential. Also available as POST /api/status-lists/reconcile and eudiplo status-lists reconcile.",
        )
        .meta({ group: "status", order: 80 }),
});
