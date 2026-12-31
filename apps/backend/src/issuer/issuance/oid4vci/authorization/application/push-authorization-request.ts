import { randomUUID } from "node:crypto";
import {
    pushedAuthorizationRequestUriPrefix,
    type RequestLike,
} from "@openid4vc/oauth2";
import { v4 } from "uuid";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../../event-register/ports/event-recorder.js";
import type { CreateSession } from "../../../../../session/application/create-session.js";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import type { SessionAuthorization } from "../../../../../session/domain/session-data.js";
import { offeredConfigurationIds } from "../../domain/offered-configuration-ids.js";
import type { DpopProofReplayRegistry } from "../../ports/dpop-proof-replay-registry.js";
import type { UnknownCredentialConfigurations } from "../../ports/unknown-credential-configurations.js";
import { OAuthError } from "../domain/oauth-error.js";
import {
    assertOfferRedeemable,
    mayAuthorizeOffer,
} from "../domain/offer-redemption.js";
import {
    AUTHORIZATION_CODE_LIFETIME_SECONDS,
    assertValidPushedAuthorizationRequest,
    PAR_REQUEST_URI_LIFETIME_SECONDS,
} from "../domain/pushed-authorization-request.js";
import { oauthErrorFromLibrary } from "../domain/token-errors.js";
import {
    assertBuiltInAuthorizationServerEnabled,
    findBuiltInAuthorizationServer,
} from "../domain/token-grant-rules.js";
import { resolveWalletAttestationPolicy } from "../domain/wallet-attestation-policy.js";
import type { BuiltInAuthorizationServerConfiguration } from "../ports/built-in-authorization-server-configuration.js";
import type {
    ClientAttestation,
    ClientAttestationVerifier,
} from "../ports/client-attestation-verifier.js";
import type { OAuthAuthorizationServerFactory } from "../ports/oauth-authorization-server-factory.js";
import { dpopProofVerification } from "../shared/dpop.util.js";
import type { BuildBuiltInAuthorizationServerMetadata } from "./build-built-in-authorization-server-metadata.js";
import {
    offerOfPushedRequest,
    verifyRecordedClientAttestation,
} from "./record-client-attestation.js";
import { NOTHING_PRESENTED, updateRedeemableIssuance } from "./redeem-offer.js";
import {
    assertNoInteractiveSteps,
    grantPushedRequest,
} from "./requested-credential-configurations.js";

export interface PushedAuthorizationRequest {
    tenantId: string;
    body: SessionAuthorization;
    /** Request as seen by the client: absolute URL and normalized headers. */
    request: RequestLike;
    dpopJwt?: string;
    clientAttestation?: ClientAttestation;
}

/**
 * Pushed Authorization Request endpoint (RFC 9126): authenticates the client
 * attestation, validates the FAPI 2.0 parameters and the DPoP proof (required
 * when the built-in entry sets `requireDPoP`), refuses `authorization_details`
 * that name an unknown configuration or one outside the offer (RFC 9396
 * Section 5), a request whose `scope` leaves nothing to grant and one for a
 * configuration that needs interactive authorization, and binds a short-lived
 * `request_uri` to the issuance session.
 */
export class PushAuthorizationRequest {
    constructor(
        private readonly servers: OAuthAuthorizationServerFactory,
        private readonly sessions: Pick<
            SessionStore,
            | "getForTenant"
            | "getIssuanceForWalletReference"
            | "updateIfUnconsumed"
        >,
        private readonly createSession: Pick<CreateSession, "execute">,
        private readonly configuration: BuiltInAuthorizationServerConfiguration,
        private readonly metadata: Pick<
            BuildBuiltInAuthorizationServerMetadata,
            "execute"
        >,
        private readonly clientAttestation: ClientAttestationVerifier,
        private readonly dpopProofs: DpopProofReplayRegistry,
        private readonly unknownConfigurations: UnknownCredentialConfigurations,
        private readonly events: EventRecorder = NO_EVENTS,
    ) {}

    async execute({
        tenantId,
        body,
        request,
        dpopJwt,
        clientAttestation,
    }: PushedAuthorizationRequest): Promise<{
        expires_in: number;
        request_uri: string;
    }> {
        const issuanceConfig =
            await this.configuration.issuanceConfiguration(tenantId);
        assertBuiltInAuthorizationServerEnabled(
            issuanceConfig,
            "invalid_request",
        );
        const authorizationServerMetadata =
            await this.metadata.execute(tenantId);
        const builtInServer = findBuiltInAuthorizationServer(issuanceConfig);
        const walletAttestationPolicy = resolveWalletAttestationPolicy(
            issuanceConfig,
            builtInServer,
        );

        // An accepted attestation is recorded at the token endpoint only:
        // a wallet can push requests for an offer without limit.
        await verifyRecordedClientAttestation({
            events: this.events,
            tenantId,
            endpoint: "par",
            attestationJwt: clientAttestation?.clientAttestationJwt,
            verify: () =>
                this.clientAttestation.verify(
                    tenantId,
                    clientAttestation,
                    authorizationServerMetadata.issuer,
                    walletAttestationPolicy.walletAttestationRequired,
                    walletAttestationPolicy.walletProviderTrustLists,
                    walletAttestationPolicy.walletAttestationStatusCheckMode,
                ),
            findSubject: () =>
                offerOfPushedRequest(
                    this.sessions,
                    tenantId,
                    body?.issuer_state,
                ),
            context: `tenant ${tenantId}`,
            replay: {
                registry: this.dpopProofs,
                attestation: clientAttestation,
            },
        });

        assertValidPushedAuthorizationRequest(body);

        // An issuer_state names the offer this request redeems.
        const offerSession = body.issuer_state
            ? await this.sessions
                  .getIssuanceForWalletReference(tenantId, body.issuer_state)
                  .catch((error: unknown) => {
                      if (error instanceof SessionNotFound) return undefined;
                      throw error;
                  })
            : undefined;
        if (offerSession) {
            assertOfferRedeemable(offerSession, new Date(), "invalid_request");
            // Refused, not treated as unknown: that starts an authorization
            // without an offer.
            if (!mayAuthorizeOffer(offerSession, builtInServer?.id))
                throw new OAuthError("invalid_request", "Invalid issuer_state");
        }

        // The token covers the configurations named here, so a request that
        // names one the wallet may not get is refused now, not narrowed or
        // replaced by the offer later. Its scope is resolved now as well: a
        // later change of a configuration's scope does not widen the grant.
        // All checks come before the DPoP proof is verified, which records
        // its jti: a refused request leaves the proof unused.
        const granted = await grantPushedRequest(
            this.unknownConfigurations,
            tenantId,
            body,
            offerSession ? offeredConfigurationIds(offerSession) : undefined,
            builtInServer?.id,
        );
        await assertNoInteractiveSteps(
            this.unknownConfigurations,
            tenantId,
            granted.ids,
        );

        const { dpop } = await this.servers
            .forTenant(tenantId)
            .verifyPushedAuthorizationRequest({
                authorizationRequest: body,
                authorizationServerMetadata,
                request,
                dpop: {
                    // `requireDPoP` binds the authorization code to a DPoP key
                    // (RFC 9449 Section 10), as on the chained and OID4VP
                    // servers. Issuance `dPopRequired` applies from the
                    // token endpoint on.
                    required: !!builtInServer?.requireDPoP,
                    jwt: dpopJwt,
                    jwkThumbprint: body.dpop_jkt,
                    allowedSigningAlgs:
                        authorizationServerMetadata.dpop_signing_alg_values_supported,
                    ...dpopProofVerification(this.dpopProofs),
                },
            })
            .catch((err) => {
                throw oauthErrorFromLibrary(err);
            });

        const request_uri = `${pushedAuthorizationRequestUriPrefix}${randomUUID()}`;
        const parValues = {
            request_uri,
            request_uri_expires_at: new Date(
                Date.now() + PAR_REQUEST_URI_LIFETIME_SECONDS * 1000,
            ),
            auth_queries: {
                ...body,
                scope: granted.scope,
                authorization_details: granted.authorizationDetails,
            },
            dpop_jkt: dpop?.jwkThumbprint,
        };

        // A PAR request without a known issuer_state session (wallet-initiated
        // flow) gets a dedicated session for the authorization endpoint.
        if (offerSession) {
            await updateRedeemableIssuance(
                this.sessions,
                tenantId,
                offerSession.id,
                { ...parValues, ...NOTHING_PRESENTED },
                "invalid_request",
            );
        } else {
            await this.createSession.execute({
                id: v4(),
                tenantId,
                // Without an offer the session ends with the flow, so that
                // one the wallet abandons does not stay active.
                expiresAt: new Date(
                    Date.now() +
                        (PAR_REQUEST_URI_LIFETIME_SECONDS +
                            AUTHORIZATION_CODE_LIFETIME_SECONDS) *
                            1000,
                ),
                requestedConfigurationIds: granted.ids,
                ...parValues,
            });
        }

        return { expires_in: PAR_REQUEST_URI_LIFETIME_SECONDS, request_uri };
    }
}
