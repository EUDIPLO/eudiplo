import { v4 } from "uuid";
import type {
    NewSession,
    SessionData,
} from "../../../../../session/domain/session-data.js";
import type { CheckSubjectBinding } from "../../../../configuration/credentials/application/check-subject-binding.js";
import type { AuthorizationIdentity } from "../../../../configuration/credentials/domain/authorization-identity.js";
import type {
    CredentialClaimsProvider,
    CredentialClaimsResult,
} from "../../../../configuration/credentials/domain/credential-claims.js";
import type { CredentialConfigurationRepository } from "../../../../configuration/credentials/ports/credential-configuration.repository.js";
import type { IssuanceWebhookEndpoints } from "../../ports/issuance-webhook-endpoints.js";
import { boundAuthorizationDetails } from "../domain/authorization-details.js";
import type { SealedRefreshGrant } from "../domain/sealed-refresh-grant.js";

/** The claims a sealed refresh token carries, per credential configuration. */
export interface SealedClaims {
    claims: Record<string, Record<string, unknown>>;
    /** `valid_until` (ISO 8601) of the claims, where the source gave one. */
    validUntil?: Record<string, string>;
    /**
     * The session's webhook endpoint, when it is kept for the issuance
     * side ({@link ResolveSealedClaims.markedEndpoint}). The token outlives
     * the session, so it must not carry an ID that somebody else may still
     * create an endpoint under, or one of the presentation side.
     */
    webhookEndpointId?: string;
}

export interface ResolveSealedClaimsInput {
    session: SessionData;
    /** The configurations the access token grants. */
    credentialConfigurationIds: readonly string[];
    identity: AuthorizationIdentity;
}

/**
 * Resolves, at the token endpoint, the claims a sealed refresh token carries
 * (`refreshTokenClaims: "token"`): for every granted configuration from its
 * source, as the credential endpoint would, with the subject-binding rule
 * applied. The claims are then stored inline on the session, so the first
 * batch is issued from them too. Configurations that require approval are
 * not sealed: every batch would wait for an approver again, and a batch
 * with more than one key proof would be refused.
 */
export class ResolveSealedClaims {
    constructor(
        private readonly claims: CredentialClaimsProvider,
        private readonly subjectBinding: Pick<CheckSubjectBinding, "execute">,
        private readonly configurations: Pick<
            CredentialConfigurationRepository,
            "findForTenant"
        >,
        private readonly endpoints: Pick<
            IssuanceWebhookEndpoints,
            "usableForRenewal"
        >,
    ) {}

    /**
     * Keeps the session's webhook endpoint for the issuance side, which
     * records that side on an endpoint without one and marks its ID as
     * used by offers: the token names it for as long as it is valid.
     *
     * Subject-binding records are only set on `session`: the caller stores
     * them once the request redeemed its code.
     *
     * @returns the claims per configuration, without those of configurations
     * that have no source (they are issued from their fields' defaults), or
     * `undefined` when a granted configuration requires approval or a source
     * defers: such claims cannot be sealed, and the token is issued without a
     * refresh token.
     * @throws what resolving or the subject-binding check throws at the
     * credential endpoint
     */
    async execute({
        session,
        credentialConfigurationIds,
        identity,
    }: ResolveSealedClaimsInput): Promise<SealedClaims | undefined> {
        if (
            await this.requiresApproval(
                session.tenantId,
                credentialConfigurationIds,
            )
        )
            return undefined;
        const claims: SealedClaims["claims"] = {};
        const validUntil: Record<string, string> = {};
        for (const credentialConfigurationId of credentialConfigurationIds) {
            const resolved = await this.claims.resolveClaims({
                credentialConfigurationId,
                session,
                identity,
                credentials: session.credentials,
            });
            const checked = await this.checkSubjectBinding(
                session,
                credentialConfigurationId,
                resolved,
            );
            if (checked?.deferred) return undefined;
            if (!checked?.claims) continue;
            claims[credentialConfigurationId] = checked.claims;
            if (checked.validUntil)
                validUntil[credentialConfigurationId] =
                    checked.validUntil.toISOString();
        }
        const webhookEndpointId = await this.markedEndpoint(
            session.tenantId,
            session.webhookEndpointId,
        );
        return {
            claims,
            ...(Object.keys(validUntil).length > 0 ? { validUntil } : {}),
            ...(webhookEndpointId ? { webhookEndpointId } : {}),
        };
    }

    /**
     * The endpoint ID when it is kept for the issuance side, otherwise
     * `undefined`: not one without an endpoint, and not one recorded for
     * the presentation side alone. Keeps an endpoint created after the
     * offer, or named by a refresh token sealed before endpoints were kept.
     */
    async markedEndpoint(
        tenantId: string,
        webhookEndpointId: string | undefined,
    ): Promise<string | undefined> {
        return webhookEndpointId &&
            (await this.endpoints.usableForRenewal(tenantId, webhookEndpointId))
            ? webhookEndpointId
            : undefined;
    }

    /**
     * Whether one of the configurations requires approval: its claims are
     * not sealed, and a grant sealed before the configuration got approval
     * is not renewed.
     */
    async requiresApproval(
        tenantId: string,
        credentialConfigurationIds: readonly string[],
    ): Promise<boolean> {
        for (const id of credentialConfigurationIds) {
            const config = await this.configurations.findForTenant(
                tenantId,
                id,
            );
            if (config?.approval) return true;
        }
        return false;
    }

    private async checkSubjectBinding(
        session: SessionData,
        credentialConfigurationId: string,
        result: CredentialClaimsResult | undefined,
    ): Promise<CredentialClaimsResult | undefined> {
        if (result?.deferred) return result;
        const record = await this.subjectBinding.execute({
            session,
            credentialConfigurationId,
            claims: result?.claims,
            stage: "credential_request",
            storedByCaller: true,
            ...(result?.remote
                ? { sourceAnswer: { session: result.session } }
                : {}),
        });
        return record?.action === "defer"
            ? { deferred: true, interval: 0, heldForReview: true }
            : result;
    }
}

/**
 * The session's claim sources replaced by the sealed claims, so that the
 * credential endpoint issues the first batch from the same claims the
 * refresh token carries.
 */
export function inlineSealedClaims(
    session: Pick<SessionData, "credentialPayload">,
    { claims, validUntil }: SealedClaims,
): SessionData["credentialPayload"] | undefined {
    if (Object.keys(claims).length === 0) return session.credentialPayload;
    const payload = session.credentialPayload;
    const sources = { ...payload?.credentialClaims };
    for (const [id, values] of Object.entries(claims))
        sources[id] = {
            type: "inline",
            claims: values,
            ...validUntilFor(validUntil, id),
        };
    return {
        response_type: payload?.response_type ?? "uri",
        flow: payload?.flow ?? "authorization_code",
        ...payload,
        credentialConfigurationIds:
            payload?.credentialConfigurationIds ?? Object.keys(claims),
        credentialClaims: sources,
    };
}

/** An own property only: a configuration ID can be `constructor`. */
function validUntilFor(
    validUntil: Record<string, string> | undefined,
    id: string,
): { validUntil?: string } {
    return validUntil && Object.hasOwn(validUntil, id)
        ? { validUntil: validUntil[id] }
        : {};
}

/**
 * The renewal session without the webhook endpoint of its grant, for a
 * refresh that asks {@link ResolveSealedClaims.markedEndpoint} only once
 * its checks passed. The grant, and so the token, keeps `wh`: later
 * renewals ask again.
 */
export function withoutWebhookEndpoint(renewal: NewSession): NewSession {
    const { webhookEndpointId: _session, ...rest } = renewal;
    if (!rest.credentialPayload) return rest;
    const { webhookEndpointId: _offer, ...credentialPayload } =
        rest.credentialPayload;
    return { ...rest, credentialPayload };
}

/** What a refresh checks and the renewal session keeps. */
export interface RenewalBindings {
    dpopJkt?: string;
    clientKeyJkt?: string;
    walletInstanceStatus?: NonNullable<SessionData["walletInstanceStatus"]>;
    /**
     * `wh` of the grant, checked by {@link ResolveSealedClaims.markedEndpoint}
     * before the session is stored.
     */
    webhookEndpointId: string | undefined;
}

/**
 * How long the claims of a renewal session outlive its access token: covers
 * the clock tolerance of token verification (`CRYPTO_TOLERANCE`, 5 seconds
 * by default) and the time between building the session and signing the
 * token.
 */
const RENEWAL_CLAIMS_GRACE_SECONDS = 60;

/**
 * The issuance session a sealed refresh issues the new batch through: the
 * sealed claims inline, already consumed, so that it serves only this
 * access token. Its claims are removed {@link RENEWAL_CLAIMS_GRACE_SECONDS}
 * after `accessTokenExpiresAt`, however long the tenant keeps sessions: the
 * claims stay in the refresh token, and EUDIPLO keeps them only while the
 * wallet can fetch the batch. Retention deletes the session like any other.
 */
export function renewalSession(
    grant: SealedRefreshGrant,
    bindings: RenewalBindings,
    accessTokenExpiresAt: Date,
): NewSession {
    const claimsExpireAt = new Date(
        accessTokenExpiresAt.getTime() + RENEWAL_CLAIMS_GRACE_SECONDS * 1000,
    );
    const credentialClaims: NonNullable<
        NonNullable<NewSession["credentialPayload"]>["credentialClaims"]
    > = {};
    for (const [id, claims] of Object.entries(grant.claims))
        credentialClaims[id] = {
            type: "inline",
            claims,
            sealed: true,
            ...validUntilFor(grant.vu, id),
        };
    const endpoint = bindings.webhookEndpointId
        ? { webhookEndpointId: bindings.webhookEndpointId }
        : {};
    return {
        id: v4(),
        tenantId: grant.tid,
        ...(grant.ref ? { reference: grant.ref } : {}),
        credentialPayload: {
            response_type: "uri",
            flow: grant.flow ?? "authorization_code",
            credentialConfigurationIds: grant.cfg,
            credentialClaims,
            ...(grant.ref ? { reference: grant.ref } : {}),
            ...endpoint,
        },
        credentialConfigurationIds: grant.cfg,
        auth_queries: {
            ...(grant.cid ? { client_id: grant.cid } : {}),
            ...(grant.req?.length
                ? {
                      authorization_details: boundAuthorizationDetails(
                          grant.req,
                      ),
                  }
                : {}),
        },
        ...(grant.cpc ? { completedPresentationConfigIds: grant.cpc } : {}),
        ...(grant.lt ? { credentialLifetimes: grant.lt } : {}),
        ...endpoint,
        ...(bindings.dpopJkt ? { dpop_jkt: bindings.dpopJkt } : {}),
        ...(bindings.clientKeyJkt
            ? { client_key_jkt: bindings.clientKeyJkt }
            : {}),
        ...(bindings.walletInstanceStatus
            ? { walletInstanceStatus: bindings.walletInstanceStatus }
            : {}),
        // Its credentials are checked before the grant refreshes again.
        refreshGrantId: grant.gid,
        claimsExpireAt,
        consumed: true,
        consumedAt: new Date(),
    };
}

/** The parts of a session a sealed grant keeps; none of them personal data. */
export function sealedGrantContext(
    session: SessionData,
    { webhookEndpointId }: Pick<SealedClaims, "webhookEndpointId">,
): Pick<SealedRefreshGrant, "flow" | "ref" | "cpc" | "lt" | "wh"> {
    return {
        ...(session.credentialPayload?.flow
            ? { flow: session.credentialPayload.flow }
            : {}),
        ...(session.reference ? { ref: session.reference } : {}),
        ...(session.completedPresentationConfigIds?.length
            ? { cpc: session.completedPresentationConfigIds }
            : {}),
        ...(session.credentialLifetimes
            ? { lt: session.credentialLifetimes }
            : {}),
        ...(webhookEndpointId ? { wh: webhookEndpointId } : {}),
    };
}
