/**
 * The object each audited action is about, keyed by action. The keys are the
 * action types the audit log records; adding an action here adds it to the
 * entity type, the API enum and the object type filter at once.
 */
const AUDIT_ACTION_OBJECT_TYPES = {
    tenant_created: "tenant",
    tenant_updated: "tenant",
    tenant_deleted: "tenant",
    tenant_exported: "tenant",
    presentation_config_created: "presentation_config",
    presentation_config_updated: "presentation_config",
    presentation_config_deleted: "presentation_config",
    issuance_config_updated: "issuance_config",
    credential_config_created: "credential_config",
    credential_config_updated: "credential_config",
    credential_config_deleted: "credential_config",
    status_list_config_updated: "status_list_config",
    status_list_config_reset: "status_list_config",
    status_list_publication_updated: "status_list_publication",
    status_list_publication_removed: "status_list_publication",
    status_list_publication_failed: "status_list_publication",
    status_list_publication_recovered: "status_list_publication",
    credential_status_changed: "credential_status",
    bulk_revocation_created: "bulk_revocation",
    webhook_endpoint_created: "webhook_endpoint",
    webhook_endpoint_updated: "webhook_endpoint",
    webhook_endpoint_deleted: "webhook_endpoint",
    webhook_endpoint_signing_secret_generated:
        "webhook_endpoint_signing_secret",
    webhook_endpoint_resumed: "webhook_endpoint",
    webhook_event_redelivered: "webhook_event",
    oidc_client_created: "oidc_client",
    oidc_client_updated: "oidc_client",
    oidc_client_deleted: "oidc_client",
    oidc_client_subject_key_rotated: "oidc_client_subject_key",
    oidc_client_secret_added: "oidc_client_secret",
    oidc_client_secret_updated: "oidc_client_secret",
    oidc_client_secret_deleted: "oidc_client_secret",
    attribute_provider_created: "attribute_provider",
    attribute_provider_updated: "attribute_provider",
    attribute_provider_deleted: "attribute_provider",
    federation_trust_anchor_created: "federation_trust_anchor",
    federation_trust_anchor_updated: "federation_trust_anchor",
    federation_trust_anchor_deleted: "federation_trust_anchor",
    issuance_policy_created: "issuance_policy",
    issuance_policy_updated: "issuance_policy",
    issuance_policy_deleted: "issuance_policy",
    config_bundle_exported: "config_bundle",
    config_bundle_imported: "config_bundle",
    config_client_secret_generated: "config_client_secret",
    config_resource_detached: "config_resource",
    config_resource_reattached: "config_resource",
    config_resource_exported: "config_resource",
    session_cancelled: "session",
    // Requested by a user; the event register has every request.
    presentation_requested: "presentation",
    deferred_transaction_approved: "deferred_transaction",
    deferred_transaction_rejected: "deferred_transaction",
    legal_hold_set: "legal_hold",
    legal_hold_lifted: "legal_hold",
    audit_log_pruned: "audit_log",
    // Reads of sessions and their evidence, recorded with AUDIT_LOG_READS.
    session_listed: "session",
    session_read: "session",
    session_logs_read: "session_logs",
    session_events_read: "session_events",
    session_credential_status_read: "session_credential_status",
    // Exports are always recorded, the others with AUDIT_LOG_READS.
    event_register_exported: "event_register",
    event_register_read: "event_register",
    event_register_verified: "event_register",
    audit_log_read: "audit_log",
    // Refused management API requests and failed client authentication,
    // recorded unless AUDIT_LOG_DENIALS is false.
    access_denied: "access",
    client_authentication_failed: "client_authentication",
    key_chain_created: "key_chain",
    key_chain_imported: "key_chain",
    key_chain_updated: "key_chain",
    key_chain_deleted: "key_chain",
    key_chain_rotated: "key_chain",
    key_chain_retired_key_withdrawn: "key_chain_retired_key",
    key_chain_provider_moved: "key_chain_provider",
    key_chain_exported: "key_chain",
    trust_list_created: "trust_list",
    trust_list_updated: "trust_list",
    trust_list_deleted: "trust_list",
    client_created: "client",
    client_updated: "client",
    client_deleted: "client",
    client_secret_rotated: "client_secret",
    user_created: "user",
    user_updated: "user",
    user_deleted: "user",
    session_config_updated: "session_config",
    session_config_reset: "session_config",
    session_deleted: "session",
    refresh_grant_revoked: "refresh_grant",
    status_list_created: "status_list",
    status_list_updated: "status_list",
    status_list_deleted: "status_list",
    status_list_reconciled: "status_list",
    kms_config_updated: "kms_config",
    kms_config_reset: "kms_config",
    secret_created: "secret",
    secret_updated: "secret",
    secret_deleted: "secret",
    cache_cleared: "cache",
    file_uploaded: "file",
} as const;

export type AuditActionType = keyof typeof AUDIT_ACTION_OBJECT_TYPES;
export type AuditObjectType =
    (typeof AUDIT_ACTION_OBJECT_TYPES)[AuditActionType];

export const AUDIT_ACTION_TYPES = Object.keys(
    AUDIT_ACTION_OBJECT_TYPES,
) as AuditActionType[];

export const AUDIT_OBJECT_TYPES = [
    ...new Set(Object.values(AUDIT_ACTION_OBJECT_TYPES)),
] as AuditObjectType[];

/**
 * Reads, refused requests, failed authentication and the presentations users
 * request, which can be as many as the reads. Count-based pruning
 * keeps the newest N of these apart from the other entries, so a flood of
 * them cannot push the record of a change out of the log.
 */
export const ACCESS_ACTION_TYPES: readonly AuditActionType[] = [
    "session_listed",
    "session_read",
    "session_logs_read",
    "session_events_read",
    "session_credential_status_read",
    "event_register_read",
    "event_register_verified",
    "audit_log_read",
    "access_denied",
    "client_authentication_failed",
    "presentation_requested",
];

/**
 * Exports `audit:read` alone allows, each of them recorded, repeats too.
 * Pruned apart from the other groups: a flood of cheap exports must push
 * out neither changes nor access entries.
 */
export const EXPORT_ACTION_TYPES: readonly AuditActionType[] = [
    "event_register_exported",
    "tenant_exported",
];

/**
 * Exports of configuration: of one resource as a document, which the roles
 * that manage its kind allow, for a key chain `keys:export`
 * (`mayExportConfigDocument`), and of the bundle.
 * They change nothing and are recorded each time, repeats too, so they are
 * pruned apart from the changes: repeated exports must push out neither the
 * record of a change nor `key_chain_exported`. They are also apart from
 * `EXPORT_ACTION_TYPES`, so that `audit:read` alone cannot push them out.
 */
export const CONFIG_EXPORT_ACTION_TYPES: readonly AuditActionType[] = [
    "config_resource_exported",
    "config_bundle_exported",
];

/**
 * Exports of a key chain, which `keys:export` allows and repeats at will.
 * A group of its own: repeated exports must not push out the record of a
 * change, and no other action must push out the record of a key that left.
 */
export const KEY_EXPORT_ACTION_TYPES: readonly AuditActionType[] = [
    "key_chain_exported",
];

/**
 * Actions on single sessions, issued credentials and webhook deliveries.
 * Apart from `webhook_endpoint_resumed`, roles that change no configuration
 * allow them (`issuance:offer`, `presentation:request`, `issuance:approve`,
 * `credentials:status`), as often as the caller likes or once per session,
 * and one bulk revocation records many. Pruned apart from the changes, so
 * that such a caller cannot push the record of a change out of the log.
 * `webhook_endpoint_resumed` needs a role that manages configuration, but it
 * changes none: it requeues deliveries, like `webhook_event_redelivered`, and
 * each call is recorded, also for an endpoint that is not paused.
 */
export const OPERATION_ACTION_TYPES: readonly AuditActionType[] = [
    "session_cancelled",
    "session_deleted",
    "credential_status_changed",
    "bulk_revocation_created",
    "refresh_grant_revoked",
    "deferred_transaction_approved",
    "deferred_transaction_rejected",
    "webhook_event_redelivered",
    "webhook_endpoint_resumed",
];

/**
 * The record of a pruning run. It is in none of the groups and no change: the
 * newest N records are kept apart from all of them, so that a record never
 * takes the place of a change.
 */
export const PRUNING_RECORD_ACTION_TYPE =
    "audit_log_pruned" satisfies AuditActionType;

/**
 * The groups count-based pruning keeps the newest N of, each on its own. All
 * entries outside them are the changes, which have a budget of N as well,
 * except `PRUNING_RECORD_ACTION_TYPE`. A new action type is therefore a change
 * until it is added to a group; add it to one when a role that changes no
 * configuration allows it, or when it changes nothing and can be repeated.
 * `status_list_reconciled` stays a change although `credentials:status` allows
 * it: it is recorded only when a list lacked what the register has, as after a
 * restore, so a caller cannot repeat it at will.
 *
 * The groups are also named, in words, in the descriptions of
 * `AUDIT_LOG_MAX_ENTRIES_PER_TENANT` (validation schema, `.env.example`),
 * in `AuditLogRetentionResponseDto`, in the table of
 * `apps/docs/docs/operate/logging.md` and in the retention note of the web
 * client's Activity Logs page: change them with this list.
 */
export const PRUNING_GROUPS: readonly (readonly AuditActionType[])[] = [
    ACCESS_ACTION_TYPES,
    EXPORT_ACTION_TYPES,
    CONFIG_EXPORT_ACTION_TYPES,
    KEY_EXPORT_ACTION_TYPES,
    OPERATION_ACTION_TYPES,
];

export const AUDIT_ACTOR_TYPES = ["user", "client", "system"] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

/** The action types recorded for one kind of object. */
export function actionTypesOf(objectType: AuditObjectType): AuditActionType[] {
    return AUDIT_ACTION_TYPES.filter(
        (actionType) => AUDIT_ACTION_OBJECT_TYPES[actionType] === objectType,
    );
}

/** Words of action types that read differently in the web client. */
const SPOKEN_WORDS: Record<string, string> = { oidc: "openid connect" };

/**
 * The action types whose name contains `text`, either as written
 * (`oidc_client_created`) or as the web client shows it, with spaces and
 * spelled-out words ("OpenID Connect Client Created"). Ignores case.
 */
export function actionTypesMatching(text: string): AuditActionType[] {
    const term = text.trim().toLowerCase();
    if (!term) return [];
    return AUDIT_ACTION_TYPES.filter((actionType) => {
        const spoken = actionType
            .split("_")
            .map((word) => SPOKEN_WORDS[word] ?? word)
            .join(" ");
        return actionType.includes(term) || spoken.includes(term);
    });
}
