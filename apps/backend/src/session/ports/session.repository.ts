import type { CredentialOfferObject } from "@openid4vc/openid4vci";
import type {
    ExternalAuthorization,
    NewSession,
    SessionData,
    SessionResultUpdate,
    SessionUpdate,
} from "../domain/session-data.js";
import type {
    SessionListQuery,
    SessionSummary,
    SessionType,
} from "../domain/session-list.js";
import type {
    SessionDeletionProtection,
    SessionRetentionProtection,
} from "../domain/session-retention.js";
import type {
    SessionLifecycleContext,
    SessionStateUpdate,
    SessionStatus,
} from "../domain/session-state.js";
import type {
    MAX_FAILURE_CODE_LENGTH,
    SessionCountFilter,
    SessionFailureCodeCount,
    SessionTypeStatusCount,
} from "../domain/session-stats.js";

export const SESSION_REPOSITORY = Symbol("SESSION_REPOSITORY");

/** The offer view is deliberately independent of the persisted Session entity. */
export interface SessionCredentialOffer {
    id: string;
    offer: CredentialOfferObject | null;
    status: SessionStatus;
    expiresAt?: Date;
}

/** The status of a session and when the session last changed. */
export interface SessionStatusSnapshot {
    status: SessionStatus;
    updatedAt: Date;
}

/** What decides whether a session may be deleted. */
export interface SessionProtectionSubject {
    id: string;
    reference?: string | null;
    requestId?: string | null;
}

/** Number of sessions of a tenant per kind and status. */
export interface SessionCount {
    tenantId: string;
    kind: "issuance" | "verification";
    status: SessionStatus;
    count: number;
}

/** Migrated session operations. Extend by use case, never with ORM query types. */
export interface SessionRepository {
    create(session: NewSession): Promise<SessionData>;
    updateForTenant(
        tenantId: string,
        id: string,
        update: SessionUpdate,
    ): Promise<number>;
    /**
     * Apply the update only while the session is not yet consumed, still open
     * (not in a terminal status) and not past `expiresAt`. Exactly one of
     * several concurrent callers wins; return whether this call did.
     */
    updateUnconsumedForTenant(
        tenantId: string,
        id: string,
        update: SessionUpdate,
    ): Promise<boolean>;
    /** With `type`, a session of the other type is not found. */
    findForTenant(
        tenantId: string,
        id: string,
        type?: SessionType,
    ): Promise<SessionData | null>;
    /** Reads only these columns: no tenant join, nothing to decrypt. */
    findStatusForTenant(
        tenantId: string,
        id: string,
    ): Promise<SessionStatusSnapshot | null>;
    /**
     * Redeem a PAR `request_uri` once (RFC 9126 Section 7.3): set its expiry to
     * `now` only while it still equals `expiresAt` and lies after `now`.
     * Exactly one of several concurrent callers wins; return whether this call did.
     */
    consumeRequestUri(
        tenantId: string,
        id: string,
        expiresAt: Date,
        now: Date,
    ): Promise<boolean>;
    /** Internal flow correlation only; never use an untrusted management request ID. */
    findByIdForInternalFlow(id: string): Promise<SessionData | null>;
    /**
     * The OID4VP presentation session of a wallet-facing nonce; never by
     * session ID, never an ISO 18013-7 session.
     */
    findForWalletRequest(nonce: string): Promise<SessionData | null>;
    /**
     * The issuance session of a wallet reference (`walletNonce`): the value of
     * `issuer_state`, the `credential_offer_uri` and external token bindings.
     * Never by session ID.
     */
    findIssuanceForWalletReference(
        tenantId: string,
        reference: string,
    ): Promise<SessionData | null>;
    /**
     * IDs of the tenant's issuance sessions whose offer carried this
     * `reference`, at most `limit`.
     */
    findIssuanceIdsByReference(
        tenantId: string,
        reference: string,
        limit: number,
    ): Promise<string[]>;
    /** The ISO 18013-7 session of a wallet nonce; never by session ID. */
    findIso18013Session(walletNonce: string): Promise<SessionData | null>;
    /** Session holding this code hash (only the hash of a code is stored). */
    findByAuthorizationCode(
        tenantId: string,
        codeHash: string,
    ): Promise<SessionData | null>;
    /** Session holding this refresh token hash (only the hash is stored). */
    findByRefreshToken(
        tenantId: string,
        refreshTokenHash: string,
    ): Promise<SessionData | null>;
    findByRequestUri(
        tenantId: string,
        uri: string,
    ): Promise<SessionData | null>;
    /**
     * Atomically redeem an offer for a user of its external authorization
     * server: binds the user and marks the session consumed, only while the
     * session is active, not consumed, not past `expiresAt` and bound to
     * nobody. Of concurrent calls, exactly one returns true.
     */
    bindExternalAuthorization(
        tenantId: string,
        sessionId: string,
        authorization: ExternalAuthorization,
    ): Promise<boolean>;

    /**
     * Counts one more transaction-code attempt, in one statement and only
     * while the session has fewer than `maxAttempts`: of concurrent callers,
     * no more than the attempts left succeed.
     * @returns the count read after it, which concurrent callers may have
     * raised further, or null when nothing was counted (limit reached, or no
     * such session in the tenant)
     */
    reserveTxCodeAttempt(
        tenantId: string,
        sessionId: string,
        maxAttempts: number,
    ): Promise<number | null>;

    /** Takes one transaction-code attempt off the count, never below zero. */
    releaseTxCodeAttempt(tenantId: string, sessionId: string): Promise<void>;

    listForTenant(
        tenantId: string,
        query: SessionListQuery,
    ): Promise<{ items: SessionSummary[]; total: number }>;
    /** The tenant's session counts per type and status; empty ones are omitted. */
    countForTenant(
        tenantId: string,
        filter: SessionCountFilter,
    ): Promise<SessionTypeStatusCount[]>;
    /**
     * The `limit` most frequent failure codes of the tenant's failed sessions of
     * one type, most frequent first. Sessions without a code are omitted, and
     * codes are cut to {@link MAX_FAILURE_CODE_LENGTH} characters.
     */
    topFailureCodesForTenant(
        tenantId: string,
        filter: SessionCountFilter & { type: SessionType },
        limit: number,
    ): Promise<SessionFailureCodeCount[]>;
    /** Last update of the tenant's most recently updated session of this type and status. */
    lastUpdatedForTenant(
        tenantId: string,
        filter: SessionCountFilter & {
            type: SessionType;
            status: SessionStatus;
        },
    ): Promise<Date | null>;
    /**
     * Delete the session unless a legal hold names it or, with
     * `keepIssuanceRecords`, it is an issuance session with status entries,
     * in one statement. Returns whether it was deleted: missing sessions,
     * sessions owned by another tenant, with `type` sessions of the other
     * type, and protected sessions are all left untouched.
     */
    deleteForTenant(
        tenantId: string,
        sessionId: string,
        type: SessionType | undefined,
        protection: SessionRetentionProtection,
    ): Promise<boolean>;
    /** Why each of the tenant's sessions may not be deleted; an empty list when it may. */
    deletionProtectionFor(
        tenantId: string,
        sessions: readonly SessionProtectionSubject[],
        protection: SessionRetentionProtection,
    ): Promise<Map<string, SessionDeletionProtection[]>>;

    /**
     * Privileged cross-tenant selection of sessions overdue before `before`:
     * open presentations, and issuance offers that were never redeemed
     * (active and not consumed).
     */
    findExpiredSessionsForMaintenance(
        before: Date,
    ): Promise<SessionLifecycleContext[]>;
    /** Privileged cross-tenant counts; tenants without sessions are omitted. */
    countSessionsByStatus(): Promise<SessionCount[]>;
    /**
     * Delete the tenant's sessions created before `cutoff`, except those a
     * legal hold names and, with `keepIssuanceRecords`, issuance sessions
     * with status entries.
     */
    deleteSessionsCreatedBefore(
        tenantId: string,
        cutoff: Date,
        protection: SessionRetentionProtection,
    ): Promise<number>;
    /**
     * Clear claims, offers, authorization requests and keys of the tenant's
     * sessions created before `cutoff` that no legal hold names.
     */
    removeClaimsOfSessionsCreatedBefore(
        tenantId: string,
        cutoff: Date,
    ): Promise<number>;
    /**
     * Privileged, cross-tenant: clear the claims (as
     * {@link removeClaimsOfSessionsCreatedBefore}) of sessions whose
     * `claimsExpireAt` is before `now` and that no legal hold names.
     */
    removeClaimsExpiredBefore(now: Date): Promise<number>;
    /**
     * Of the given sessions of the tenant, those whose claims are due:
     * created before `cutoff` and named by no legal hold.
     */
    sessionsWithClaimsDue(
        tenantId: string,
        cutoff: Date,
        sessionIds: readonly string[],
    ): Promise<string[]>;
    /**
     * Clear presented credentials and their verification results of the
     * tenant's sessions created before `cutoff` that no legal hold names.
     */
    removeEvidenceOfSessionsCreatedBefore(
        tenantId: string,
        cutoff: Date,
    ): Promise<number>;
    /** Delete log entries older than `cutoff` of the tenant's sessions that no legal hold names. */
    deleteSessionLogsBefore(tenantId: string, cutoff: Date): Promise<number>;
    /** An empty known-tenant list must be a no-op, never a global delete. */
    deleteOrphanedSessionsCreatedBefore(
        knownTenantIds: string[],
        cutoff: Date,
    ): Promise<number>;

    /** Preserve existing update semantics; no compare-and-set or deduplication. */
    changeState(
        tenantId: string,
        sessionId: string,
        update: SessionStateUpdate,
    ): Promise<void>;
    /**
     * Compare-and-set: apply the state update (and the result fields written
     * with it) only while the status is one of `from`. Return whether this
     * call changed the session.
     */
    changeStateFrom(
        tenantId: string,
        sessionId: string,
        from: readonly SessionStatus[],
        update: SessionStateUpdate & SessionResultUpdate,
    ): Promise<boolean>;

    /** The offer of the issuance session with this wallet reference. */
    findCredentialOffer(
        tenantId: string,
        walletReference: string,
    ): Promise<SessionCredentialOffer | null>;

    /**
     * Atomically clear a non-null offer for this tenant. Exactly one concurrent
     * caller wins. Preserve consumedAt if already set; do not change consumed.
     */
    consumeCredentialOffer(
        tenantId: string,
        sessionId: string,
    ): Promise<boolean>;
}
