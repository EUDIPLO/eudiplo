/**
 * The reason codes a status change may carry when the operator configured
 * none (`STATUS_CHANGE_REASONS`). Stored with the status entry, reported in
 * the audit log and the `credentials.status_changed` event, never published
 * in the status list.
 */
export const DEFAULT_STATUS_CHANGE_REASONS = [
    "subject_request",
    "subscriber_request",
    "attribute_invalid",
    "source_changed",
    "fraud",
    "security_compromise",
    "policy_non_compliance",
    "wallet_revoked",
    "legal_requirement",
    "other",
] as const;

/**
 * What caused a status change:
 * - `api`: a call of `POST /api/session/revoke` or `POST /api/session/revoke-by-reference`
 * - `active_credentials`: a new issuance replaced the subject's previous credential (`activeCredentials`)
 * - `wallet_unit_revoked`: the wallet unit the credential was bound to was revoked (`revokeWithWalletUnit`)
 * - `disclosure_policy_changed`: the embedded disclosure policy of the credential configuration changed (`revokeOnDisclosurePolicyChange`)
 * - `bulk_revocation`: a bulk revocation job
 * - `reconcile`: reconciling the status lists with the event register re-applied a change a database restore had undone
 */
export const STATUS_CHANGE_CAUSES = [
    "api",
    "active_credentials",
    "wallet_unit_revoked",
    "disclosure_policy_changed",
    "bulk_revocation",
    "reconcile",
] as const;
export type StatusChangeCause = (typeof STATUS_CHANGE_CAUSES)[number];

/**
 * Causes of changes EUDIPLO makes because a credential is renewed: a newer
 * credential replaced it (`activeCredentials`) or the disclosure policy of
 * its configuration changed. They stop neither a sealed refresh grant
 * (`refreshTokenClaims: "token"`) nor the refresh token of a session, as
 * refreshing is how the wallet gets the replacement; see
 * `StatusMapping.holdsRefreshGrant`.
 */
export const RENEWAL_STATUS_CHANGE_CAUSES: ReadonlySet<StatusChangeCause> =
    new Set<StatusChangeCause>([
        "active_credentials",
        "disclosure_policy_changed",
    ]);

/** Who changed a status: a user, a client, or EUDIPLO itself (`system`). */
interface StatusChangeActor {
    type: "user" | "client" | "system";
    id?: string;
    display?: string;
}

/** Why and by whom a status is changed, stored with every entry it changes. */
export interface StatusChangeContext {
    cause: StatusChangeCause;
    actor: StatusChangeActor;
    /** A reason code; automatic changes set one matching their cause. */
    reason?: string;
    /** Free text of the requester, at most {@link STATUS_CHANGE_COMMENT_MAX_LENGTH} characters. */
    comment?: string;
    /** The bulk revocation job that made the change. */
    bulkRevocationId?: string;
    /** The request ID of the API call, for the audit log. */
    requestId?: string;
}

export const STATUS_CHANGE_COMMENT_MAX_LENGTH = 500;

/**
 * The most credentials a revocation by reference changes in one request;
 * more need a bulk revocation job, which works one list at a time.
 */
export const MAX_ENTRIES_PER_REQUEST = 1000;

/** The system actor of an automatic change. */
const SYSTEM_ACTOR: StatusChangeActor = { type: "system" };

/** Context of the automatic changes, by cause. */
export function automaticStatusChange(
    cause: Exclude<StatusChangeCause, "api" | "bulk_revocation" | "reconcile">,
): StatusChangeContext {
    const reason: Record<typeof cause, string> = {
        // Replaced by a newer credential; the cause says so, no code fits.
        active_credentials: "other",
        wallet_unit_revoked: "wallet_revoked",
        disclosure_policy_changed: "policy_non_compliance",
    };
    return { cause, actor: SYSTEM_ACTOR, reason: reason[cause] };
}

/** One entry whose value a change actually changed. */
interface ChangedStatusEntry {
    statusListId: string;
    index: number;
    uri: string;
    previousStatus: number;
}

/**
 * The status of the credentials of one session and credential configuration
 * changed. Published after the change was stored, one event per session and
 * credential configuration.
 */
export interface CredentialStatusChangedEvent {
    tenantId: string;
    sessionId: string;
    /** The `reference` of the offer, recorded with the entries at issuance. */
    reference?: string;
    credentialConfigurationId: string;
    status: number;
    entries: ChangedStatusEntry[];
    context: StatusChangeContext;
    changedAt: Date;
    /**
     * When the status list tokens holding the change were signed again.
     * Absent when the tenant does not publish on every update
     * (`immediateUpdate: false`): the tokens are then signed on the first
     * fetch after their TTL.
     */
    publishedAt?: Date;
}

/** Name of the in-process event that carries a {@link CredentialStatusChangedEvent}. */
export const CREDENTIAL_STATUS_CHANGED = "credential.status.changed";

/** A changed status entry with the issuance it belongs to, as stored. */
export interface ChangedEntryMapping {
    sessionId: string;
    credentialConfigurationId: string;
    reference?: string | null;
    statusListId: string;
    index: number;
    /** The status list URI. */
    list: string;
}

/**
 * The events of a stored change: one per session and credential
 * configuration, with the previous status of each entry. An event is
 * published once every list holding one of its entries was signed again.
 * @param changes The changed entries with their previous status
 * @param publishedAt When each list was signed again, if it was
 */
export function statusChangedEvents(
    mappings: readonly ChangedEntryMapping[],
    changes: readonly {
        statusListId: string;
        index: number;
        previousStatus: number;
    }[],
    change: {
        tenantId: string;
        status: number;
        context: StatusChangeContext;
        changedAt: Date;
        publishedAt: ReadonlyMap<string, Date | undefined>;
    },
): CredentialStatusChangedEvent[] {
    const previous = new Map(
        changes.map((c) => [`${c.statusListId}:${c.index}`, c.previousStatus]),
    );
    const events = new Map<string, CredentialStatusChangedEvent>();
    for (const mapping of mappings) {
        const key = `${mapping.sessionId}\u0000${mapping.credentialConfigurationId}`;
        let event = events.get(key);
        if (!event) {
            event = {
                tenantId: change.tenantId,
                sessionId: mapping.sessionId,
                ...(mapping.reference && { reference: mapping.reference }),
                credentialConfigurationId: mapping.credentialConfigurationId,
                status: change.status,
                entries: [],
                context: change.context,
                changedAt: change.changedAt,
            };
            events.set(key, event);
        }
        event.entries.push({
            statusListId: mapping.statusListId,
            index: mapping.index,
            uri: mapping.list,
            previousStatus:
                previous.get(`${mapping.statusListId}:${mapping.index}`) ?? 0,
        });
    }
    for (const event of events.values()) {
        const dates = event.entries.map((entry) =>
            change.publishedAt.get(entry.statusListId),
        );
        if (dates.every((date) => date !== undefined)) {
            event.publishedAt = new Date(
                Math.max(...dates.map((date) => date.getTime())),
            );
        }
    }
    return [...events.values()];
}
