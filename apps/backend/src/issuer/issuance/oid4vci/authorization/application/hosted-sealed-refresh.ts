import type { CreateSession } from "../../../../../session/application/create-session.js";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import type {
    SessionData,
    SessionUpdate,
} from "../../../../../session/domain/session-data.js";
import type { AuthorizationIdentity } from "../../../../configuration/credentials/domain/authorization-identity.js";
import {
    namedConfigurationIds,
    storedConfigurationIds,
} from "../domain/authorization-details.js";
import type { ChainedAsSession } from "../domain/chained-as-session.js";
import { OAuthError } from "../domain/oauth-error.js";
import {
    fitsTokenRequest,
    looksSealed,
    newTokenId,
    type SealedRefreshGrant,
} from "../domain/sealed-refresh-grant.js";
import type { RefreshGrantCredentialStatuses } from "../ports/refresh-grant-credential-status.js";
import type { RefreshTokenSealer } from "../ports/refresh-token-sealer.js";
import {
    approvalRequiredForRefresh,
    assertRefreshGrantNotStopped,
    assertSessionRefreshNotStopped,
} from "./check-refresh-grant-status.js";
import { claimsUnavailable } from "./sealed-claims-error.js";
import {
    inlineSealedClaims,
    type RenewalWebhookEndpoints,
    type ResolveSealedClaims,
    renewalForEndpoints,
    renewalSession,
    sealedGrantContext,
} from "./sealed-refresh-claims.js";

/**
 * Refresh tokens that carry the claims (`refreshTokenClaims: "token"`) for
 * the chained and OID4VP authorization servers. Their authorization session
 * already serves as the grant record: it holds the hash of the current
 * refresh token, rotates it and expires with it, and holds no claims of the
 * sealed grant.
 */
export class HostedSealedRefresh {
    constructor(
        private readonly sealer: RefreshTokenSealer,
        private readonly claims: Pick<
            ResolveSealedClaims,
            "execute" | "requiresApproval"
        >,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly createSession: Pick<CreateSession, "execute">,
        private readonly statuses: RefreshGrantCredentialStatuses,
        private readonly endpoints: RenewalWebhookEndpoints,
    ) {}

    /**
     * The grant a refresh token presented to the server `server` carries,
     * when it is sealed. `undefined` for an opaque token, which refreshes
     * through the issuance session.
     *
     * @throws OAuthError `invalid_grant` when the token is sealed but does
     * not open, belongs to another session or server, the server no longer
     * seals refresh tokens, or one of its configurations now requires
     * approval; for either kind of token, when a credential it would renew
     * is revoked or suspended
     */
    async openForRefresh(input: {
        tenantId: string;
        server: string;
        session: ChainedAsSession;
        refreshToken: string;
        sealedClaims: boolean;
    }): Promise<SealedRefreshGrant | undefined> {
        const grant = await this.sealer.open(
            input.tenantId,
            input.refreshToken,
        );
        if (!grant) {
            // A sealed token that no longer opens (its key changed) is not
            // a token of the issuance session: that session is the latest
            // renewal, whose credentials say nothing about earlier batches.
            if (looksSealed(input.refreshToken)) {
                throw new OAuthError(
                    "invalid_grant",
                    "Invalid or expired refresh_token",
                );
            }
            // The token renews the credentials of its issuance session.
            await assertSessionRefreshNotStopped(
                this.statuses,
                input.tenantId,
                input.session.issuerState,
            );
            return undefined;
        }
        if (
            !input.sealedClaims ||
            grant.gid !== input.session.id ||
            grant.srv !== input.server
        ) {
            throw new OAuthError(
                "invalid_grant",
                "Invalid or expired refresh_token",
            );
        }
        await assertRefreshGrantNotStopped(
            this.statuses,
            input.tenantId,
            grant.gid,
        );
        if (await this.claims.requiresApproval(input.tenantId, grant.cfg))
            throw approvalRequiredForRefresh();
        return grant;
    }

    /**
     * The issuance session a sealed refresh issues the new batch through.
     * The authorization session is pointed at it, so the new access token
     * names it as `issuer_state`. Its claims are removed shortly after that
     * access token, valid for `accessTokenLifetimeSeconds`, has expired.
     */
    async renew(
        grant: SealedRefreshGrant,
        session: ChainedAsSession,
        accessTokenLifetimeSeconds: number,
    ): Promise<void> {
        const renewal = await this.createSession.execute(
            await renewalForEndpoints(
                renewalSession(
                    grant,
                    {
                        dpopJkt: session.dpopJkt,
                        walletInstanceStatus: grant.wis,
                    },
                    new Date(Date.now() + accessTokenLifetimeSeconds * 1000),
                ),
                this.endpoints,
            ),
        );
        session.issuerState = renewal.id;
    }

    /**
     * The refresh token of a first token request: the claims of the
     * granted configurations, resolved now and added inline to `redemption`
     * for the first batch, sealed with the grant.
     * `undefined` when there is no issuance session, a granted
     * configuration requires approval or a source defers; the token then gets
     * no refresh token.
     *
     * @throws OAuthError `invalid_grant` when the claims cannot be resolved
     */
    async sealFirst(input: {
        tenantId: string;
        server: string;
        session: ChainedAsSession;
        redemption: SessionUpdate;
        identity: AuthorizationIdentity;
        expiresAt: Date;
    }): Promise<string | undefined> {
        const { session, redemption } = input;
        const stored = await this.sessions
            .getForTenant(input.tenantId, session.issuerState)
            // The issuance session was deleted meanwhile.
            .catch((error: unknown) => {
                if (error instanceof SessionNotFound) return undefined;
                throw error;
            });
        if (!stored) return undefined;
        // As the redemption leaves it, with the credentials presented for
        // this authorization.
        const issuance: SessionData = { ...stored, ...redemption };
        // Set for every token request, see hostedAuthorizationDetails.
        const cfg = storedConfigurationIds(session.authorizationDetails);
        const sealed = await this.claims
            .execute({
                session: issuance,
                credentialConfigurationIds: cfg,
                identity: input.identity,
            })
            // The credential endpoint resolves them again and reports why.
            .catch((error: unknown) => {
                if (claimsUnavailable(error)) return undefined;
                throw error;
            });
        // Also of a refused check, which the credential endpoint repeats.
        if (issuance.subjectBindings)
            redemption.subjectBindings = issuance.subjectBindings;
        if (!sealed) return undefined;
        redemption.credentialPayload = inlineSealedClaims(issuance, sealed);
        const req = namedConfigurationIds(session.authorizationDetails);
        const token = await this.sealer.seal({
            v: 1,
            gid: session.id,
            jti: newTokenId(),
            tid: input.tenantId,
            srv: input.server,
            exp: Math.floor(input.expiresAt.getTime() / 1000),
            ...sealedGrantContext(issuance),
            ...(issuance.walletInstanceStatus
                ? { wis: issuance.walletInstanceStatus }
                : {}),
            cid: session.clientId,
            ...(session.dpopJkt ? { dpop_jkt: session.dpopJkt } : {}),
            cfg,
            ...(req.length > 0 ? { req } : {}),
            claims: sealed.claims,
            ...(sealed.validUntil ? { vu: sealed.validUntil } : {}),
        });
        if (!fitsTokenRequest(token)) return undefined;
        // The authorization session is the grant record; the credentials
        // of the issuance session are checked before the grant refreshes.
        redemption.refreshGrantId = session.id;
        return token;
    }

    /**
     * How `issueRefreshTokenIfEnabled` makes the refresh token of this token
     * request: the rotated sealed grant of a sealed refresh, a new sealed
     * grant for the first token while the server seals refresh tokens, or
     * `undefined` for an opaque token.
     */
    sealFor(input: {
        tenantId: string;
        server: string;
        session: ChainedAsSession;
        grantType: string;
        sealedClaims: boolean;
        /** Grant of the presented refresh token, from {@link openForRefresh}. */
        grant: SealedRefreshGrant | undefined;
        /**
         * What redeeming the code writes to the issuance session. A first
         * sealed token adds its claims and grant, so that they are stored
         * only if this request is the one that redeems the offer.
         */
        redemption: SessionUpdate;
        identity: () => AuthorizationIdentity;
    }): ((expiresAt: Date) => Promise<string | undefined>) | undefined {
        const { grant } = input;
        if (grant) return () => this.reseal(grant, input.session.dpopJkt);
        if (!input.sealedClaims || input.grantType !== "authorization_code")
            return undefined;
        return (expiresAt) =>
            this.sealFirst({
                tenantId: input.tenantId,
                server: input.server,
                session: input.session,
                redemption: input.redemption,
                identity: input.identity(),
                expiresAt,
            });
    }

    /** The rotated token of a sealed grant: the same grant, a new token ID. */
    reseal(grant: SealedRefreshGrant, dpopJkt?: string): Promise<string> {
        return this.sealer.seal({
            ...grant,
            jti: newTokenId(),
            ...(dpopJkt ? { dpop_jkt: dpopJkt } : {}),
        });
    }
}
