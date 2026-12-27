import type { JWK } from "jose";
import type { AuditLogEntity } from "../audit-log/entities/audit-log.entity.js";
import { toPublicJwk } from "../crypto/key/domain/public-jwk.js";
import type { RetiredSigningKey } from "../crypto/key/domain/retired-keys.js";
import type { KeyChainEntity } from "../crypto/key/entities/key-chain.entity.js";
import type { CredentialConfigVersionEntity } from "../issuer/configuration/credentials/entities/credential-config-version.entity.js";
import type { DeferredTransactionEntity } from "../issuer/issuance/oid4vci/entities/deferred-transaction.entity.js";
import type { BulkRevocationEntity } from "../issuer/status-list/entities/bulk-revocation.entity.js";
import type { CredentialWalletUnit } from "../issuer/status-list/entities/credential-wallet-unit.entity.js";
import type { StatusListEntity } from "../issuer/status-list/entities/status-list.entity.js";
import type { StatusMapping } from "../issuer/status-list/entities/status-mapping.entity.js";
import type { TrustListVersion } from "../issuer/trust-list/entities/trust-list-version.entity.js";
import type {
    BEARER_FIELDS,
    INTERNAL_FIELDS,
} from "../session/domain/session-read-view.js";
import type { LegalHold } from "../session/entities/legal-hold.entity.js";
import type { Session } from "../session/entities/session.entity.js";
import type { SessionLogEntry } from "../session/entities/session-log-entry.entity.js";
import { redactSecrets } from "../shared/utils/write-only-secrets.util.js";
import type { WebhookEventEntity } from "../webhook/entities/webhook-event.entity.js";

/**
 * What the export does with a stored column. Every column of an exported
 * entity is listed, so a new column fails to compile until someone decides
 * whether it may leave the instance.
 */
type Disposition =
    /** Exported as stored. */
    | "export"
    /** Never exported: a token, code, handle, secret or private key. */
    | "omit"
    /** Exported in its own part (`evidence.jsonl`). */
    | "evidence"
    /** A JWK reduced to its public members. */
    | "public-key";

/** The data members of an entity: no methods, no relations. */
type Columns<T, Relations extends keyof T> = Exclude<
    {
        [K in keyof T]-?: T[K] extends (...args: never[]) => unknown
            ? never
            : K;
    }[keyof T],
    Relations
>;

/** The columns of a table with the given disposition, to read only those. */
export function columnsWith(
    columns: Record<string, Disposition>,
    ...dispositions: Disposition[]
): string[] {
    return Object.keys(columns).filter((column) =>
        dispositions.includes(columns[column]),
    );
}

/**
 * The record of `row` under `columns`: exported columns as stored, public
 * keys reduced, everything else left out. Absent values are `null`.
 */
function recordOf(
    row: object,
    columns: Record<string, Disposition>,
): Record<string, unknown> {
    const record: Record<string, unknown> = {};
    for (const [column, disposition] of Object.entries(columns)) {
        const value = (row as Record<string, unknown>)[column] ?? null;
        if (disposition === "export") record[column] = value;
        else if (disposition === "public-key")
            record[column.replace(/Jwk$/, "PublicKey")] = value
                ? toPublicJwk(value as JWK)
                : null;
    }
    return record;
}

/**
 * Session columns. Claims and outcomes are exported as stored, so a session
 * whose claims were removed after the TTL is exported without them. Codes,
 * tokens, the handles and nonce a wallet answers with and the response
 * encryption key are omitted.
 */
export const SESSION_COLUMNS = {
    id: "export",
    createdAt: "export",
    updatedAt: "export",
    expiresAt: "export",
    useDcApi: "export",
    dcApiProtocol: "export",
    browserOrigin: "export",
    tenantId: "export",
    reference: "export",
    refreshGrantId: "export",
    claimsExpireAt: "export",
    status: "export",
    // SHA-256 of the authorization or pre-authorized code.
    authorization_code: "omit",
    authorization_code_expires_at: "export",
    dpop_jkt: "export",
    client_key_jkt: "export",
    walletInstanceStatus: "export",
    // SHA-256 of the refresh token.
    refresh_token: "omit",
    refresh_token_expires_at: "export",
    // PAR handle.
    request_uri: "omit",
    request_uri_expires_at: "export",
    // PKCE challenge, state and issuer state of the authorization request.
    auth_queries: "omit",
    // The offer and its URL carry the pre-authorized code.
    offer: "omit",
    offerUrl: "omit",
    credentialPayload: "export",
    credentialConfigurationIds: "export",
    requestedConfigurationIds: "export",
    issuancePolicies: "export",
    completedPresentationConfigIds: "export",
    webhookEndpointId: "export",
    notifications: "export",
    requestId: "export",
    // The request and response URIs carry the walletNonce handle, the
    // request object and vp_nonce the nonce a wallet answers with.
    requestUrl: "omit",
    requestObject: "omit",
    responseEncryptionPrivateJwk: "omit",
    credentials: "evidence",
    vp_nonce: "omit",
    createdBy: "export",
    clientId: "export",
    accessKeyChainId: "export",
    walletNonce: "omit",
    // Secret the wallet returns with the redirect.
    responseCode: "omit",
    responseUri: "omit",
    redirectUri: "export",
    parsedWebhook: "export",
    transaction_data: "export",
    skewSeconds: "export",
    externalIssuer: "export",
    authorizationServerId: "export",
    externalSubject: "export",
    errorReason: "export",
    failureCode: "export",
    outcome: "export",
    lastIssuanceError: "export",
    subjectBindings: "export",
    cancelReason: "export",
    txCodeFailedAttempts: "export",
    consumed: "export",
    consumedAt: "export",
    credentialConfigVersions: "export",
    credentialLifetimes: "export",
} as const satisfies Record<
    Columns<Session, "tenant" | "deletionProtection">,
    Disposition
> &
    // Fails to compile while a value of `BEARER_FIELDS`, which
    // `GET /api/session/{id}` hides from readers because whoever holds it
    // can take over the flow, or of `INTERNAL_FIELDS`, which it returns to
    // no client, is exported.
    Record<
        (typeof BEARER_FIELDS)[number] | (typeof INTERNAL_FIELDS)[number],
        "omit"
    >;

/**
 * A line of `sessions.jsonl`. Webhook API keys are write-only; the
 * transaction code of the offer, a second factor of the pre-authorized
 * code, is left out as readers of the API never see it either.
 */
export function sessionRecord(session: Session): Record<string, unknown> {
    const record = recordOf(session, SESSION_COLUMNS);
    if (record.credentialPayload) {
        const { tx_code: _txCode, ...payload } = record.credentialPayload as {
            tx_code?: unknown;
        };
        record.credentialPayload = payload;
    }
    return redactSecrets(
        record,
        "parsedWebhook.auth.config.value",
        "credentialPayload.credentialClaims.*.webhook.auth.config.value",
    );
}

/** A line of `evidence.jsonl`: presented credentials and their checks. */
export function evidenceRecord(
    session: Pick<Session, "id" | "credentials">,
): Record<string, unknown> {
    return { sessionId: session.id, credentials: session.credentials ?? null };
}

export const SESSION_LOG_COLUMNS = {
    id: "export",
    sessionId: "export",
    timestamp: "export",
    level: "export",
    stage: "export",
    message: "export",
    detail: "export",
} as const satisfies Record<Columns<SessionLogEntry, "session">, Disposition>;

/**
 * Deferred transactions: their claims and approvals as stored. The
 * credential waiting for the wallet is the wallet's to fetch; its digest is
 * in the event register.
 */
export const DEFERRED_TRANSACTION_COLUMNS = {
    transactionId: "export",
    tenantId: "export",
    sessionId: "export",
    credentialConfigurationId: "export",
    issuanceSetId: "export",
    holderCnf: "export",
    walletUnit: "export",
    status: "export",
    credential: "omit",
    interval: "export",
    errorMessage: "export",
    claims: "export",
    datasetDigest: "export",
    approvalsRequired: "export",
    claimsValidUntil: "export",
    approvals: "export",
    revision: "export",
    checks: "export",
    rejectionReason: "export",
    rejectionText: "export",
    decidedBy: "export",
    createdAt: "export",
    updatedAt: "export",
    expiresAt: "export",
} as const satisfies Record<
    Columns<DeferredTransactionEntity, "tenant">,
    Disposition
>;

/** Webhook events with their payloads; inline webhooks carry API keys. */
export const WEBHOOK_EVENT_COLUMNS = {
    id: "export",
    tenantId: "export",
    sequence: "export",
    type: "export",
    occurredAt: "export",
    sessionId: "export",
    sessionType: "export",
    requestId: "export",
    credentialConfigurationIds: "export",
    payload: "export",
    webhookEndpointId: "export",
    inlineWebhook: "omit",
    targetKey: "export",
    status: "export",
    attempts: "export",
    nextAttemptAt: "export",
    retryUntil: "export",
    leaseUntil: "export",
    lastAttemptAt: "export",
    lastError: "export",
    deliveredAt: "export",
    expiresAt: "export",
} as const satisfies Record<Columns<WebhookEventEntity, "tenant">, Disposition>;

export const LEGAL_HOLD_COLUMNS = {
    id: "export",
    tenantId: "export",
    sessionId: "export",
    reference: "export",
    reason: "export",
    createdAt: "export",
    createdBy: "export",
} as const satisfies Record<Columns<LegalHold, "tenant">, Disposition>;

/** Status list columns: the published tokens and each index's status. */
export const STATUS_LIST_COLUMNS = {
    id: "export",
    description: "export",
    tenantId: "export",
    credentialConfigurationId: "export",
    keyChainId: "export",
    elements: "export",
    // Free indexes, an allocation detail.
    stack: "omit",
    allocationOrder: "omit",
    freeCount: "omit",
    bits: "export",
    jwt: "export",
    cwt: "export",
    expiresAt: "export",
    version: "export",
    createdAt: "export",
    uri: "export",
    cwtUri: "export",
    publicationPending: "export",
    publishedTarget: "export",
    publishedAt: "export",
    publicationAttempts: "export",
    publicationRetryAt: "export",
    publicationError: "export",
    // A worker's lock while it pushes the list, held for seconds.
    publicationLease: "omit",
} as const satisfies Record<Columns<StatusListEntity, "tenant">, Disposition>;

export const STATUS_ENTRY_COLUMNS = {
    tenantId: "export",
    sessionId: "export",
    statusListId: "export",
    list: "export",
    index: "export",
    credentialConfigurationId: "export",
    issuanceSetId: "export",
    statusUpdatedAt: "export",
    reference: "export",
    refreshGrantId: "export",
    holdsRefreshGrant: "export",
    keyChainId: "export",
    issuedAt: "export",
    statusReason: "export",
    statusComment: "export",
    statusCause: "export",
    statusChangedByType: "export",
    statusChangedById: "export",
    statusChangedByDisplay: "export",
    bulkRevocationId: "export",
} as const satisfies Record<
    Columns<StatusMapping, "tenant" | "statusList">,
    Disposition
>;

export const BULK_REVOCATION_COLUMNS = {
    id: "export",
    tenantId: "export",
    filter: "export",
    allowedCredentialConfigurationIds: "export",
    reason: "export",
    comment: "export",
    actorType: "export",
    actorId: "export",
    actorDisplay: "export",
    requestId: "export",
    state: "export",
    requested: "export",
    processed: "export",
    revoked: "export",
    published: "export",
    lastStatusListId: "export",
    error: "export",
    createdAt: "export",
    updatedAt: "export",
    completedAt: "export",
} as const satisfies Record<
    Columns<BulkRevocationEntity, "tenant">,
    Disposition
>;

/** Credentials revoked with the wallet unit that held their key. */
export const WALLET_UNIT_COLUMNS = {
    tenantId: "export",
    statusListId: "export",
    index: "export",
    attestationKind: "export",
    sessionId: "export",
    credentialConfigurationId: "export",
    walletUnitStatusUri: "export",
    walletUnitStatusIdx: "export",
    walletUnitIdentifierListUri: "export",
    walletUnitIdentifierListId: "export",
    walletUnitCertificates: "export",
    credentialExpiresAt: "export",
} as const satisfies Record<
    Columns<CredentialWalletUnit, "tenant" | "statusList">,
    Disposition
>;

/** Key chain columns: certificates and public keys only. */
const KEY_CHAIN_COLUMNS = {
    id: "export",
    tenantId: "export",
    description: "export",
    usageType: "export",
    usage: "export",
    kmsProvider: "export",
    externalKeyId: "export",
    rootExternalKeyId: "export",
    rootJwk: "public-key",
    rootCertificate: "export",
    activeJwk: "public-key",
    activeCertificate: "export",
    rotationEnabled: "export",
    rotationIntervalDays: "export",
    certValidityDays: "export",
    lastRotatedAt: "export",
    previousJwk: "public-key",
    previousCertificate: "export",
    previousKeyExpiry: "export",
    // Reduced to public members below, whatever is stored.
    retiredKeys: "omit",
    // `x5u`, the certificate thumbprint and where mDOCs carry `x5chain`.
    credentialHeaders: "export",
    createdAt: "export",
    updatedAt: "export",
} as const satisfies Record<Columns<KeyChainEntity, "tenant">, Disposition>;

/**
 * Versions of credential configurations, so the content a session was issued
 * under stays readable. Credential configurations hold no secrets.
 */
export const CREDENTIAL_CONFIG_VERSION_COLUMNS = {
    tenantId: "export",
    credentialConfigId: "export",
    version: "export",
    content: "export",
    createdAt: "export",
} as const satisfies Record<
    Columns<CredentialConfigVersionEntity, "tenant">,
    Disposition
>;

/** Published trust lists, one record per version. */
export const TRUST_LIST_VERSION_COLUMNS = {
    id: "export",
    trustListId: "export",
    tenantId: "export",
    sequenceNumber: "export",
    data: "export",
    entityConfig: "export",
    jwt: "export",
    createdAt: "export",
} as const satisfies Record<
    Columns<TrustListVersion, "trustList">,
    Disposition
>;

export const AUDIT_LOG_COLUMNS = {
    id: "export",
    tenantId: "export",
    timestamp: "export",
    actionType: "export",
    actorType: "export",
    actorId: "export",
    actorDisplay: "export",
    changedFields: "export",
    before: "export",
    after: "export",
    requestId: "export",
} as const satisfies Record<
    // The export leaves out the entries of a former tenant.
    Columns<AuditLogEntity, "formerTenant">,
    Disposition
>;

/** A line of `certificates.jsonl`: never a private key member. */
export function certificateRecord(
    chain: KeyChainEntity,
): Record<string, unknown> {
    return {
        ...recordOf(chain, KEY_CHAIN_COLUMNS),
        retiredKeys: (chain.retiredKeys ?? []).map(
            (key: RetiredSigningKey) => ({
                publicJwk: toPublicJwk(key.publicJwk),
                certificate: key.certificate,
                retiredAt: key.retiredAt,
                expiresAt: key.expiresAt,
            }),
        ),
    };
}

/** A record for a part whose rows need no more than their column table. */
export const recordWith =
    (columns: Record<string, Disposition>) =>
    (row: object): Record<string, unknown> =>
        recordOf(row, columns);
