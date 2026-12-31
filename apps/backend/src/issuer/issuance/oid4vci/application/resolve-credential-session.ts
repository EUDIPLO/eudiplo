import type { ResolveExternalAuthorizationSession } from "../../../../session/application/resolve-external-authorization-session.js";
import type { SessionStore } from "../../../../session/application/session-store.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { SessionStatus } from "../../../../session/domain/session-state.js";
import type { CheckSubjectBinding } from "../../../configuration/credentials/application/check-subject-binding.js";
import type { AuthorizationIdentity } from "../../../configuration/credentials/domain/authorization-identity.js";
import {
    type CredentialClaimsProvider,
    CredentialClaimsResolutionError,
    type CredentialClaimsResult,
    DEFAULT_DEFERRED_INTERVAL,
} from "../../../configuration/credentials/domain/credential-claims.js";
import { refreshGrantStop } from "../authorization/domain/sealed-refresh-grant.js";
import type { RefreshGrantCredentialStatuses } from "../authorization/ports/refresh-grant-credential-status.js";
import type { CredentialAuthorizationSources } from "../ports/credential-authorization-sources.js";
import {
    type CorrelateCredentialTokenSession,
    CredentialSessionAuthorizationDenied,
    type VerifiedCredentialToken,
} from "./correlate-credential-token-session.js";
import { assertExternalTokenWithinOffer } from "./resolve-authorized-credential-configuration.js";

/** Correlates already verified tokens with a tenant session and resolves its claim source. */
export class ResolveCredentialSession {
    constructor(
        private readonly correlation: Pick<
            CorrelateCredentialTokenSession,
            "execute" | "assertServerAuthorizes"
        >,
        private readonly sources: Pick<
            CredentialAuthorizationSources,
            "upstreamIdentity"
        >,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly externalSessions: Pick<
            ResolveExternalAuthorizationSession,
            "execute"
        >,
        private readonly claims: CredentialClaimsProvider,
        private readonly subjectBinding: Pick<CheckSubjectBinding, "execute">,
        /** As the refresh check reads them: the same rule stops both. */
        private readonly statuses: RefreshGrantCredentialStatuses,
    ) {}
    async execute(
        tenantId: string,
        credentialConfigurationId: string,
        token: VerifiedCredentialToken,
        /** Told the token's session before its claims are resolved. */
        onSession: (session: SessionData) => void,
    ): Promise<{
        session: SessionData;
        claimsResult?: CredentialClaimsResult;
        isExternalAsToken: boolean;
        isChainedAsToken: boolean;
    }> {
        const reference = await this.correlation.execute(tenantId, token);
        // Before an external user is bound to a session.
        await this.correlation.assertServerAuthorizes(
            tenantId,
            reference,
            credentialConfigurationId,
        );
        let session: SessionData;
        let identity: AuthorizationIdentity = {
            iss: token.iss,
            sub: token.sub,
            token_claims: token,
        };
        if (reference.kind === "chained") {
            session = await this.sessions.getForTenant(
                tenantId,
                reference.sessionId,
            );
            const upstream = reference.viaChainedIssuer
                ? await this.sources.upstreamIdentity(
                      tenantId,
                      reference.sessionId,
                      token,
                  )
                : undefined;
            identity = upstream ?? {
                iss: token.iss,
                sub: (token.upstream_sub as string) ?? token.sub,
                token_claims: token,
            };
        } else if (reference.kind === "external") {
            session = await this.externalSessions.execute(
                {
                    tenantId,
                    externalIssuer: token.iss,
                    externalSubject: token.sub,
                    authorizationServerId: reference.authorizationServerId,
                    walletReference: reference.walletReference,
                },
                (known) => {
                    try {
                        assertExternalTokenWithinOffer(
                            known,
                            token.authorization_details,
                            credentialConfigurationId,
                        );
                    } catch (error) {
                        // Refused before the user is bound to the session,
                        // but recorded there.
                        onSession(known);
                        throw error;
                    }
                },
            );
        } else {
            session = await this.sessions.getForTenant(
                tenantId,
                reference.sessionId,
            );
            if (token.sub !== session.id)
                throw new CredentialSessionAuthorizationDenied(
                    "The access token is not associated with a valid session",
                );
        }
        onSession(session);
        if (reference.kind !== "external")
            await this.assertSessionStillIssues(tenantId, session);
        // A session of a sealed refresh grant is issued only from the claims
        // the grant sealed. Once they are removed (its access token expired,
        // or retention), it must not fall back to the configuration's own
        // sources: the wallet refreshes for a new batch instead.
        if (session.refreshGrantId && !session.credentialPayload)
            throw new CredentialClaimsResolutionError(
                "claims_unavailable",
                "The claims of this session were removed; use the refresh token for a new batch",
            );
        const resolved = await this.claims.resolveClaims({
            credentialConfigurationId,
            session,
            identity,
            // Verified credentials presented to an OID4VP authorization server
            credentials: session.credentials,
            ...(reference.kind === "external" ? { requireProvider: true } : {}),
        });
        const claimsResult = await this.checkSubjectBinding(
            session,
            credentialConfigurationId,
            resolved,
        );
        return {
            session,
            claimsResult,
            isExternalAsToken: reference.kind === "external",
            isChainedAsToken: reference.kind === "chained",
        };
    }

    /**
     * A session of a hosted authorization server issues no further
     * credential once it was cancelled, or once a credential issued for it
     * (or for its refresh grant) is revoked, or while one is suspended. The
     * refresh token stops by the same rule; without this check the access
     * token the wallet still holds would get a valid credential again until
     * it expires. Sessions of an external authorization server follow their
     * own rule (`acceptsBoundUser`).
     *
     * @throws CredentialSessionAuthorizationDenied
     */
    private async assertSessionStillIssues(
        tenantId: string,
        session: SessionData,
    ): Promise<void> {
        // Reachable only for a session redeemed on a release that still let
        // it be cancelled afterwards; cancelling refuses a redeemed session.
        if (session.status === SessionStatus.Cancelled)
            throw new CredentialSessionAuthorizationDenied(
                "The issuance session was cancelled",
            );
        const stop = refreshGrantStop(
            session.refreshGrantId
                ? await this.statuses.statuses(tenantId, session.refreshGrantId)
                : await this.statuses.sessionStatuses(tenantId, session.id),
        );
        if (stop)
            throw new CredentialSessionAuthorizationDenied(
                stop === "revoked"
                    ? "The credentials of this session were revoked"
                    : "The credentials of this session are suspended",
            );
    }

    /**
     * Applies the subject-binding rule of the configuration to the claims
     * about to be issued. A deferred answer is checked when it is completed.
     * @throws SubjectBindingSessionMismatch, SubjectBindingRejected
     */
    private async checkSubjectBinding(
        session: SessionData,
        credentialConfigurationId: string,
        result: CredentialClaimsResult | undefined,
    ): Promise<CredentialClaimsResult | undefined> {
        if (result?.deferred) return result;
        // Sealed claims of a refresh were checked at the first token request;
        // the renewal session holds no presented credentials to check again.
        const source =
            session.credentialPayload?.credentialClaims?.[
                credentialConfigurationId
            ];
        if (source?.type === "inline" && source.sealed) return result;
        const record = await this.subjectBinding.execute({
            session,
            credentialConfigurationId,
            claims: result?.claims,
            stage: "credential_request",
            ...(result?.remote
                ? { sourceAnswer: { session: result.session } }
                : {}),
        });
        // Deferred for review: the claims are completed again, and checked
        // again, through the deferred completion.
        if (record?.action === "defer")
            return {
                deferred: true,
                interval: DEFAULT_DEFERRED_INTERVAL,
                heldForReview: true,
            };
        return result;
    }
}
