export enum SessionStatus {
    Active = "active",
    Fetched = "fetched",
    Completed = "completed",
    Expired = "expired",
    Failed = "failed",
    /** An operator cancelled the offer before a wallet started to use it. */
    Cancelled = "cancelled",
}

/**
 * Final statuses: a wallet can no longer redeem the session, and no later
 * wallet request may change its status. New terminal statuses (e.g. a revoked
 * offer) only need to be added here.
 */
const TERMINAL_STATUSES: ReadonlySet<SessionStatus> = new Set([
    SessionStatus.Completed,
    SessionStatus.Failed,
    SessionStatus.Expired,
    SessionStatus.Cancelled,
]);

export function isTerminalStatus(status: SessionStatus): boolean {
    return TERMINAL_STATUSES.has(status);
}

/** Statuses in which a wallet may still use the session. */
export const OPEN_SESSION_STATUSES: readonly SessionStatus[] = Object.values(
    SessionStatus,
).filter((status) => !isTerminalStatus(status));

/**
 * Whether a wallet can still redeem the offer or answer the request: an open
 * status and not consumed yet. The session ID alone is enough to do so, since
 * wallet-facing URLs and `issuer_state` carry it.
 */
export function isOpenForWallet(session: {
    status: SessionStatus;
    consumed?: boolean;
}): boolean {
    return !session.consumed && !isTerminalStatus(session.status);
}

/** Only the identity and classification needed for lifecycle operations. */
export interface SessionLifecycleContext {
    id: string;
    tenantId: string;
    /** Presentation config of a verification session; issuance has none. */
    requestId?: string | null;
    /** Credential configurations an issuance session offers. */
    credentialConfigurationIds?: string[] | null;
    /** For phase durations in telemetry; unknown when absent. */
    createdAt?: Date;
}

export type SessionType = "issuance" | "verification";

/** `config_id` of an offer with more than one credential configuration. */
export const MULTIPLE_CONFIGS = "multiple";

/**
 * Bounded labels that classify a session in telemetry: its type and the
 * configuration it runs (the presentation config, the credential
 * configuration of an offer, or {@link MULTIPLE_CONFIGS} for an offer of
 * several, so offers of arbitrary subsets cannot multiply the series). Never
 * the session id or anything the wallet sent.
 */
export function sessionTelemetryLabels(
    session: Pick<
        SessionLifecycleContext,
        "requestId" | "credentialConfigurationIds"
    >,
): { sessionType: SessionType; configId?: string } {
    if (session.requestId)
        return { sessionType: "verification", configId: session.requestId };
    const ids = session.credentialConfigurationIds;
    return {
        sessionType: "issuance",
        ...(ids?.length
            ? { configId: ids.length === 1 ? ids[0] : MULTIPLE_CONFIGS }
            : {}),
    };
}

export interface SessionStateUpdate {
    status: SessionStatus;
    responseEncryptionPrivateJwk?: null;
}

export function stateUpdate(status: SessionStatus): SessionStateUpdate {
    return {
        status,
        ...(isTerminalStatus(status)
            ? { responseEncryptionPrivateJwk: null }
            : {}),
    };
}
