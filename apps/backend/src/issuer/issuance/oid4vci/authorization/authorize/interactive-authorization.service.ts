import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
    type AuthorizationServerMetadata,
    Oauth2ErrorCodes,
} from "@openid4vc/oauth2";
import { Jwk } from "@owf/jose";
import { v4 } from "uuid";
import type { ConfigAllowList } from "../../../../../auth/client/domain/config-allow-list.js";
import { CryptoService } from "../../../../../crypto/crypto.service.js";
import { EVENT_REASONS } from "../../../../../event-register/domain/event-reasons.js";
import { ALL_PRESENTATION_CHECKS_PASSED } from "../../../../../event-register/domain/event-types.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
    NO_EVENTS,
} from "../../../../../event-register/ports/event-recorder.js";
import { CreateSession } from "../../../../../session/application/create-session.js";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import { SessionStore } from "../../../../../session/application/session-store.js";
import type {
    SessionData,
    SessionUpdate,
} from "../../../../../session/domain/session-data.js";
import { withinConfigLimits } from "../../../../../session/domain/session-list.js";
import { SessionStatus } from "../../../../../session/domain/session-state.js";
import { SessionLoggerService } from "../../../../../session/logging/session-logger.service.js";
import type { AuthorizationResponse } from "../../../../../verifier/oid4vp/dto/authorization-response.dto.js";
import { Oid4vpService } from "../../../../../verifier/oid4vp/oid4vp.service.js";
import { PresentationConfigService } from "../../../../../verifier/presentations/configuration/presentation-config.service.js";
import { CredentialsService } from "../../../../configuration/credentials/credentials.service.js";
import {
    type IaeAction,
    IaeActionType,
} from "../../../../configuration/credentials/entities/iae-action.dto.js";
import { IssuanceService } from "../../../../configuration/issuance/issuance.service.js";
import { offeredConfigurationIds } from "../../domain/offered-configuration-ids.js";
import {
    OID4VCI_SETTINGS,
    type Oid4vciSettings,
} from "../../oid4vci-settings.js";
import {
    UNKNOWN_CREDENTIAL_CONFIGURATIONS,
    type UnknownCredentialConfigurations,
} from "../../ports/unknown-credential-configurations.js";
import type { Oid4vciRequestContext } from "../../request-context.js";
import {
    NOTHING_PRESENTED,
    presentedCredentials,
    updateRedeemableIssuance,
} from "../application/redeem-offer.js";
import {
    type GrantedAuthorization,
    grantRequestedConfigurations,
} from "../application/requested-credential-configurations.js";
import { storedConfigurationIds } from "../domain/authorization-details.js";
import { combineIaeSteps } from "../domain/iae-steps.js";
import {
    type InteractiveAuthSession,
    InteractiveAuthSessionStatus,
} from "../domain/interactive-auth-session.js";
import { OAuthError } from "../domain/oauth-error.js";
import {
    assertOfferRedeemable,
    mayAuthorizeOffer,
} from "../domain/offer-redemption.js";
import { assertS256CodeChallenge, checkS256Pkce } from "../domain/pkce.js";
import { AUTHORIZATION_CODE_LIFETIME_SECONDS } from "../domain/pushed-authorization-request.js";
import {
    assertBuiltInAuthorizationServerEnabled,
    findBuiltInAuthorizationServer,
    hashAuthorizationCode,
} from "../domain/token-grant-rules.js";
import {
    INTERACTIVE_AUTH_SESSION_REPOSITORY,
    type InteractiveAuthSessionRepository,
} from "../ports/interactive-auth-session.repository.js";
import {
    InteractionType,
    InteractiveAuthorizationRequestDto,
    InteractiveAuthorizationRequestType,
    type InteractiveAuthorizationResponse,
    type Openid4vpRequestDto,
} from "./dto/interactive-authorization.dto.js";

/**
 * What the wallet gets for an unexpected error. Its message can name internals
 * such as KMS providers or hosts, so only the log has it, next to this text.
 */
const REQUEST_FAILED = "The interactive authorization request failed";
const PRESENTATION_REQUEST_FAILED = "Failed to create presentation request";

/**
 * Initial interactive authorization request from wallet.
 */
interface InteractiveAuthInitialRequest {
    response_type: string;
    client_id: string;
    interaction_types_supported: string;
    redirect_uri?: string;
    scope?: string;
    code_challenge?: string;
    code_challenge_method?: string;
    /** As sent: an array, or a JSON string when form-encoded. */
    authorization_details?: unknown;
    state?: string;
    issuer_state?: string;
}

/**
 * Follow-up interactive authorization request from wallet.
 */
interface InteractiveAuthFollowUpRequest {
    auth_session: string;
    openid4vp_response?: string;
    code_verifier?: string;
}

/**
 * Parsed result from interactive authorization request.
 */
interface ParsedInteractiveAuthorizationRequest {
    type: InteractiveAuthorizationRequestType;
    request: InteractiveAuthInitialRequest | InteractiveAuthFollowUpRequest;
    dpop?: {
        jwk: Jwk;
        jwt: string;
    };
    clientAttestation?: {
        clientAttestationJwt: string;
        clientAttestationPopJwt: string;
    };
}

/**
 * Service for handling Interactive Authorization Endpoint (IAE) operations.
 *
 * The IAE enables a presentation flow during credential issuance, allowing
 * the issuer to request verifiable presentations from the wallet before
 * issuing credentials.
 *
 * Supports two interaction types:
 * - openid4vp_presentation: Requests a verifiable presentation via OpenID4VP
 * - redirect_to_web: Redirects to a web-based authorization flow
 */
@Injectable()
export class InteractiveAuthorizationService {
    private readonly logger = new Logger(InteractiveAuthorizationService.name);

    constructor(
        @Inject(OID4VCI_SETTINGS) private readonly settings: Oid4vciSettings,
        private readonly cryptoService: CryptoService,
        private readonly createSession: CreateSession,
        private readonly sessionStore: SessionStore,
        private readonly issuanceService: IssuanceService,
        private readonly credentialsService: CredentialsService,
        private readonly oid4vpService: Oid4vpService,
        private readonly presentationConfigService: PresentationConfigService,
        @Inject(INTERACTIVE_AUTH_SESSION_REPOSITORY)
        private readonly authSessionRepository: InteractiveAuthSessionRepository,
        @Inject(UNKNOWN_CREDENTIAL_CONFIGURATIONS)
        private readonly unknownConfigurations: UnknownCredentialConfigurations,
        private readonly sessionLog: SessionLoggerService,
        @Inject(EVENT_RECORDER)
        private readonly events: EventRecorder = NO_EVENTS,
    ) {}

    /**
     * Get the authorization server metadata for interactive authorization.
     * @param tenantId The tenant ID
     * @returns The authorization server metadata
     */
    getAuthorizationServerMetadata(
        tenantId: string,
    ): AuthorizationServerMetadata {
        const authServer = `${this.settings.publicUrl}/issuers/${tenantId}`;
        return {
            issuer: authServer,
            authorization_endpoint: `${authServer}/authorize`,
            token_endpoint: `${authServer}/authorize/token`,
            interactive_authorization_endpoint: `${authServer}/authorize/interactive`,
        };
    }

    /**
     * Parse an interactive authorization request.
     * Determines if the request is an initial or follow-up request.
     *
     * @param body The request body
     * @param req The Express request
     * @param tenantId The tenant ID
     * @returns Parsed request with type indication
     */
    parseRequest(
        body: InteractiveAuthorizationRequestDto,
        req: Oid4vciRequestContext,
        tenantId: string,
    ): ParsedInteractiveAuthorizationRequest {
        // Check for client attestation headers
        const clientAttestationJwt = req.headers["oauth-client-attestation"] as
            | string
            | undefined;
        const clientAttestationPopJwt = req.headers[
            "oauth-client-attestation-pop"
        ] as string | undefined;
        const clientAttestation =
            clientAttestationJwt && clientAttestationPopJwt
                ? { clientAttestationJwt, clientAttestationPopJwt }
                : undefined;

        // Check for DPoP header
        const dpopHeader = req.headers["dpop"] as string | undefined;
        // DPoP parsing would require JWT decoding - simplified for now
        const dpop = dpopHeader
            ? { jwt: dpopHeader, jwk: {} as Jwk }
            : undefined;

        // Determine request type based on presence of auth_session vs interaction_types_supported
        if (body.auth_session) {
            // This is a follow-up request
            return {
                type: InteractiveAuthorizationRequestType.FOLLOW_UP,
                request: {
                    auth_session: body.auth_session,
                    openid4vp_response: body.openid4vp_response,
                    code_verifier: body.code_verifier,
                },
            };
        }

        if (!body.interaction_types_supported) {
            throw new OAuthError(
                Oauth2ErrorCodes.InvalidRequest,
                "Missing required parameter: interaction_types_supported",
            );
        }

        // This is an initial request
        return {
            type: InteractiveAuthorizationRequestType.INITIAL,
            request: {
                response_type: body.response_type || "code",
                client_id: body.client_id || "",
                interaction_types_supported: body.interaction_types_supported,
                redirect_uri: body.redirect_uri,
                scope: body.scope,
                code_challenge: body.code_challenge,
                code_challenge_method: body.code_challenge_method,
                authorization_details: body.authorization_details,
                state: body.state,
                issuer_state: body.issuer_state,
            },
            dpop,
            clientAttestation,
        };
    }

    /**
     * Handle an interactive authorization request.
     * Routes to the appropriate handler based on request type.
     *
     * @param body The request body
     * @param req The Express request
     * @param tenantId The tenant ID
     * @param origin The request origin
     * @returns The interactive authorization response
     */
    async handleRequest(
        body: InteractiveAuthorizationRequestDto,
        req: Oid4vciRequestContext,
        tenantId: string,
        origin: string,
    ): Promise<InteractiveAuthorizationResponse> {
        try {
            // Checked before anything is presented: the token endpoint would
            // refuse the code.
            assertBuiltInAuthorizationServerEnabled(
                await this.issuanceService.getIssuanceConfigurationOrDefault(
                    tenantId,
                    { store: false },
                ),
                "invalid_request",
            );

            const parsed = this.parseRequest(body, req, tenantId);

            if (parsed.type === InteractiveAuthorizationRequestType.INITIAL) {
                return await this.handleInitialRequest(
                    parsed.request as InteractiveAuthInitialRequest,
                    tenantId,
                    origin,
                    parsed.dpop,
                    parsed.clientAttestation,
                );
            } else {
                return await this.handleFollowUpRequest(
                    parsed.request as InteractiveAuthFollowUpRequest,
                    tenantId,
                    origin,
                );
            }
        } catch (error) {
            if (error instanceof OAuthError) {
                return {
                    error: error.code,
                    error_description: error.description,
                };
            }
            this.logger.error(REQUEST_FAILED, error);
            return {
                error: Oauth2ErrorCodes.ServerError,
                error_description: REQUEST_FAILED,
            };
        }
    }

    /**
     * Handle an initial interactive authorization request.
     * Creates an auth session and returns the appropriate interaction response.
     *
     * The steps are the `iaeActions` of every credential configuration the
     * issued code will authorize (see {@link grantRequestedConfigurations}).
     * If none of them has actions, one step is picked from the
     * wallet-supported interaction types.
     */
    private async handleInitialRequest(
        request: InteractiveAuthInitialRequest,
        tenantId: string,
        origin: string,
        dpop?: { jwk: Jwk; jwt: string },
        clientAttestation?: {
            clientAttestationJwt: string;
            clientAttestationPopJwt: string;
        },
    ): Promise<InteractiveAuthorizationResponse> {
        // Validate required fields
        if (!request.client_id) {
            return {
                error: Oauth2ErrorCodes.InvalidRequest,
                error_description: "Missing required parameter: client_id",
            };
        }

        // PKCE with S256 is mandatory for every interaction (HAIP 1.0
        // Section 4): the token endpoint only redeems the issued code with the
        // matching code_verifier.
        assertS256CodeChallenge(
            request.code_challenge,
            request.code_challenge_method,
        );

        // The issuer_state is the offer's wallet reference; the auth session
        // keeps the offer's session ID.
        let offerSessionId: string | undefined;
        let offerConfigurationIds: string[] | undefined;
        if (request.issuer_state) {
            const redemption = await this.redeemableOffer(
                tenantId,
                request.issuer_state,
            );
            if ("error" in redemption) {
                return redemption.error;
            }
            offerSessionId = redemption.offer.id;
            offerConfigurationIds = offeredConfigurationIds(redemption.offer);
        }

        // Parse supported interaction types
        const supportedTypes = request.interaction_types_supported
            .split(",")
            .map((t) => t.trim()) as InteractionType[];

        // The code is redeemed for a token covering every configuration
        // computed here, so the steps of every one of them are required.
        // Resolved as at the PAR endpoints. Without an offer it may cover
        // none: such a request leads to no issuance session.
        let authorized: GrantedAuthorization;
        try {
            authorized = await grantRequestedConfigurations(
                this.unknownConfigurations,
                tenantId,
                request,
                offerConfigurationIds,
                findBuiltInAuthorizationServer(
                    await this.issuanceService.getIssuanceConfigurationOrDefault(
                        tenantId,
                        { store: false },
                    ),
                )?.id,
            );
        } catch (error) {
            if (error instanceof OAuthError) {
                return {
                    error: error.code,
                    error_description: error.description,
                };
            }
            throw error;
        }
        const actionLists: IaeAction[][] = [];
        for (const credentialConfigId of authorized.ids) {
            const credentialConfig =
                await this.credentialsService.getCredentialConfig(
                    credentialConfigId,
                    tenantId,
                );
            if (!credentialConfig) {
                // Only the offer names it (the requested ones were checked
                // above) and it was deleted since: it has no steps, and no
                // credential can be issued for it.
                continue;
            }
            actionLists.push(credentialConfig.iaeActions ?? []);
        }
        const combinedActions = combineIaeSteps(actionLists);
        const iaeActions = combinedActions.length ? combinedActions : undefined;
        if (iaeActions) {
            this.logger.debug(
                `Loaded ${iaeActions.length} IAE actions for credentials ${authorized.ids.join(", ")}`,
            );
        }

        // Create auth session
        const authSession = v4();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

        // Store the auth session
        await this.authSessionRepository.create({
            authSession,
            tenantId,
            clientId: request.client_id,
            redirectUri: request.redirect_uri,
            scope: authorized.scope,
            codeChallenge: request.code_challenge,
            codeChallengeMethod: request.code_challenge_method,
            issuerState: offerSessionId,
            state: request.state,
            authorizationDetails: authorized.authorizationDetails
                ? JSON.stringify(authorized.authorizationDetails)
                : undefined,
            interactionTypesSupported: request.interaction_types_supported,
            dpopJwk: dpop?.jwk ? JSON.stringify(dpop.jwk) : undefined,
            iaeActions: iaeActions ? JSON.stringify(iaeActions) : undefined,
            currentStepIndex: 0,
            completedStepsData: JSON.stringify([]),
            expiresAt,
            status: InteractiveAuthSessionStatus.Pending,
        });

        // If IAE actions are defined, execute the first one
        if (iaeActions?.length) {
            return this.executeIaeAction(
                authSession,
                tenantId,
                origin,
                iaeActions[0],
                supportedTypes,
            );
        }

        // Without IAE actions, pick one step from the wallet's supported
        // interaction types: a presentation if it supports one.
        if (supportedTypes.includes(InteractionType.OPENID4VP_PRESENTATION)) {
            return await this.createOpenid4vpInteractionResponse(
                authSession,
                tenantId,
                origin,
            );
        }

        // Otherwise a web step.
        if (supportedTypes.includes(InteractionType.REDIRECT_TO_WEB)) {
            return await this.createRedirectToWebResponse(
                authSession,
                tenantId,
            );
        }

        // No supported interaction type found
        return {
            error: Oauth2ErrorCodes.InvalidRequest,
            error_description: "No supported interaction type available",
        };
    }

    /**
     * Execute a specific IAE action.
     */
    private async executeIaeAction(
        authSession: string,
        tenantId: string,
        origin: string,
        action: IaeAction,
        supportedTypes: InteractionType[],
    ): Promise<InteractiveAuthorizationResponse> {
        switch (action.type) {
            case IaeActionType.OPENID4VP_PRESENTATION: {
                if (
                    !supportedTypes.includes(
                        InteractionType.OPENID4VP_PRESENTATION,
                    )
                ) {
                    return {
                        error: Oauth2ErrorCodes.InvalidRequest,
                        error_description:
                            "Wallet does not support openid4vp_presentation interaction type",
                    };
                }
                return this.createOpenid4vpInteractionResponseForConfig(
                    authSession,
                    tenantId,
                    origin,
                    action.presentationConfigId,
                    action.label,
                );
            }
            case IaeActionType.REDIRECT_TO_WEB: {
                if (!supportedTypes.includes(InteractionType.REDIRECT_TO_WEB)) {
                    return {
                        error: Oauth2ErrorCodes.InvalidRequest,
                        error_description:
                            "Wallet does not support redirect_to_web interaction type",
                    };
                }
                return await this.createRedirectToWebResponseForUrl(
                    authSession,
                    tenantId,
                    action.url,
                    action.description,
                );
            }
            case IaeActionType.AUTHENTIC_SOURCE_AUTHORIZATION: {
                // The wallet opens the request_uri at the authorization
                // endpoint, which sends the person to the authentic source;
                // its callback completes the step.
                if (!supportedTypes.includes(InteractionType.REDIRECT_TO_WEB)) {
                    return {
                        error: Oauth2ErrorCodes.InvalidRequest,
                        error_description:
                            "Wallet does not support redirect_to_web interaction type",
                    };
                }
                return await this.createRedirectToWebResponseForUrl(
                    authSession,
                    tenantId,
                    undefined,
                    action.description,
                );
            }
            default:
                return {
                    error: Oauth2ErrorCodes.InvalidRequest,
                    error_description: `Unknown IAE action type: ${(action as any).type}`,
                };
        }
    }

    /**
     * Handle a follow-up interactive authorization request.
     * Validates the submitted interaction response and either:
     * - Advances to the next IAE action, or
     * - Issues an authorization code if all steps are complete.
     */
    private async handleFollowUpRequest(
        request: InteractiveAuthFollowUpRequest,
        tenantId: string,
        origin: string,
    ): Promise<InteractiveAuthorizationResponse> {
        // Retrieve and validate the auth session
        const validationResult = await this.validateAuthSession(
            request.auth_session,
            tenantId,
        );
        // Check if it's an error response (has 'error' property) vs entity (has 'id' property)
        if ("error" in validationResult) {
            return validationResult;
        }
        const authSessionEntity = validationResult as InteractiveAuthSession;
        // An auth_session yields a single authorization code.
        if (authSessionEntity.authorizationCode) {
            return {
                error: Oauth2ErrorCodes.InvalidRequest,
                error_description: "The auth_session was already used",
            };
        }

        // Parse session context
        const sessionContext = this.parseSessionContext(authSessionEntity);
        // A step is only completed by the interaction it requested.
        const expectedInteraction = currentInteraction(
            authSessionEntity,
            sessionContext,
        );
        const interactionError = (interaction: InteractionType) =>
            expectedInteraction === interaction
                ? undefined
                : {
                      error: Oauth2ErrorCodes.InvalidRequest,
                      error_description: `The current step does not expect a ${interaction} response`,
                  };

        // Handle OpenID4VP response
        if (request.openid4vp_response) {
            const error = interactionError(
                InteractionType.OPENID4VP_PRESENTATION,
            );
            if (error) return error;
            return this.processOpenid4vpFollow(
                request.openid4vp_response,
                authSessionEntity,
                sessionContext,
                tenantId,
                origin,
            );
        }

        // Handle code_verifier for redirect_to_web flow
        if (request.code_verifier) {
            const error = interactionError(InteractionType.REDIRECT_TO_WEB);
            if (error) return error;
            return this.processCodeVerifierFollow(
                request.code_verifier,
                authSessionEntity,
                sessionContext,
                tenantId,
                origin,
            );
        }

        return {
            error: Oauth2ErrorCodes.InvalidRequest,
            error_description: "Missing openid4vp_response or code_verifier",
        };
    }

    /**
     * Validate and retrieve an auth session.
     */
    private async validateAuthSession(
        authSession: string,
        tenantId: string,
    ): Promise<InteractiveAuthSession | InteractiveAuthorizationResponse> {
        const authSessionEntity =
            await this.authSessionRepository.findForTenant(
                tenantId,
                authSession,
            );

        if (!authSessionEntity) {
            return {
                error: Oauth2ErrorCodes.InvalidRequest,
                error_description: "Invalid or expired auth_session",
            };
        }

        if (authSessionEntity.expiresAt < new Date()) {
            await this.authSessionRepository.delete(authSessionEntity);
            return {
                error: Oauth2ErrorCodes.InvalidRequest,
                error_description: "Auth session has expired",
            };
        }

        return authSessionEntity;
    }

    /**
     * Parse session context data.
     */
    private parseSessionContext(authSession: InteractiveAuthSession): {
        iaeActions: IaeAction[] | undefined;
        completedStepsData: CompletedStep[];
        supportedTypes: InteractionType[];
    } {
        return {
            iaeActions: authSession.iaeActions
                ? JSON.parse(authSession.iaeActions)
                : undefined,
            completedStepsData: authSession.completedStepsData
                ? JSON.parse(authSession.completedStepsData)
                : [],
            supportedTypes: authSession.interactionTypesSupported
                .split(",")
                .map((t) => t.trim()) as InteractionType[],
        };
    }

    /**
     * Process OpenID4VP follow-up response.
     */
    private async processOpenid4vpFollow(
        openid4vpResponse: string,
        authSession: InteractiveAuthSession,
        context: ReturnType<typeof this.parseSessionContext>,
        tenantId: string,
        origin: string,
    ): Promise<InteractiveAuthorizationResponse> {
        const presentationSessionId =
            authSession.presentationSessionId ?? undefined;
        const result = await this.handleOpenid4vpResponse(
            openid4vpResponse,
            authSession,
        );
        if (!("success" in result)) return result;

        const action = context.iaeActions?.[authSession.currentStepIndex] as
            | { presentationConfigId?: string }
            | undefined;

        context.completedStepsData.push({
            stepIndex: authSession.currentStepIndex,
            type: IaeActionType.OPENID4VP_PRESENTATION,
            data: openid4vpResponse,
            completedAt: new Date().toISOString(),
            presentationSessionId,
            presentationConfigId: action?.presentationConfigId,
        });

        return this.advanceOrComplete(authSession, context, tenantId, origin);
    }

    /**
     * Process code_verifier follow-up response.
     */
    private async processCodeVerifierFollow(
        codeVerifier: string,
        authSession: InteractiveAuthSession,
        context: ReturnType<typeof this.parseSessionContext>,
        tenantId: string,
        origin: string,
    ): Promise<InteractiveAuthorizationResponse> {
        const result = await this.handleCodeVerifier(codeVerifier, authSession);
        if (!("success" in result)) return result;

        context.completedStepsData.push({
            stepIndex: authSession.currentStepIndex,
            type: IaeActionType.REDIRECT_TO_WEB,
            completedAt: new Date().toISOString(),
        });

        return this.advanceOrComplete(authSession, context, tenantId, origin);
    }

    /**
     * Advance to next IAE action or complete the flow.
     */
    private async advanceOrComplete(
        authSession: InteractiveAuthSession,
        context: ReturnType<typeof this.parseSessionContext>,
        tenantId: string,
        origin: string,
    ): Promise<InteractiveAuthorizationResponse> {
        const { iaeActions, completedStepsData, supportedTypes } = context;

        // Check if there are more actions
        if (
            iaeActions &&
            authSession.currentStepIndex < iaeActions.length - 1
        ) {
            const nextStepIndex = authSession.currentStepIndex + 1;
            await this.authSessionRepository.update(authSession.id, {
                currentStepIndex: nextStepIndex,
                completedStepsData: JSON.stringify(completedStepsData),
                status: InteractiveAuthSessionStatus.Pending,
            });

            return this.executeIaeAction(
                authSession.authSession,
                tenantId,
                origin,
                iaeActions[nextStepIndex],
                supportedTypes,
            );
        }

        // All steps complete
        await this.authSessionRepository.update(authSession.id, {
            completedStepsData: JSON.stringify(completedStepsData),
            status: InteractiveAuthSessionStatus.AllStepsCompleted,
        });

        return this.issueAuthorizationCode(authSession, completedStepsData);
    }

    /**
     * Verify the wallet's OpenID4VP authorization response against the
     * presentation request created for this auth session, with the verifier's
     * direct_post pipeline: decryption with the request's ephemeral key,
     * nonce, client_id/audience, DCQL completeness and issuer trust. A
     * response the wallet already posted to the request's response_uri counts
     * as well. Only a verified presentation completes the step.
     */
    private async handleOpenid4vpResponse(
        openid4vpResponse: string,
        authSession: InteractiveAuthSession,
    ): Promise<{ success: true } | InteractiveAuthorizationResponse> {
        const response = parseAuthorizationResponse(openid4vpResponse);
        if (!response) {
            return {
                error: Oauth2ErrorCodes.InvalidRequest,
                error_description: "Invalid openid4vp_response format",
            };
        }

        const { tenantId } = authSession;
        const presentation = await this.presentationSession(
            tenantId,
            authSession.presentationSessionId,
        );
        if (!presentation) {
            return {
                error: Oauth2ErrorCodes.InvalidRequest,
                error_description:
                    "No presentation was requested for this auth_session",
            };
        }
        let rejection: string | undefined;
        if (presentation.status !== SessionStatus.Completed) {
            try {
                await this.oid4vpService.getResponse(
                    response,
                    presentation.walletNonce ?? presentation.id,
                );
            } catch (error) {
                rejection =
                    error instanceof Error ? error.message : String(error);
                this.logger.warn(
                    `OpenID4VP response for interactive authorization ${authSession.id} was rejected: ${error instanceof Error ? error.message : String(error)}`,
                );
            }
        }
        const verified = await this.presentationSession(
            tenantId,
            authSession.presentationSessionId,
        );
        const presentationEvent = {
            tenantId,
            sessionId: authSession.issuerState ?? null,
            type: "presentation.verified" as const,
        };
        if (verified?.status !== SessionStatus.Completed) {
            await this.events.recordQuietly({
                ...presentationEvent,
                outcome: "failure",
                reason: EVENT_REASONS.presentationNotVerified,
                // A wallet's error response is no rejection, only on the session.
                diagnosis: rejection ?? verified?.errorReason ?? undefined,
                details: {
                    step: "openid4vp_presentation",
                    presentationSessionId: presentation.id,
                },
            });
            return {
                error: Oauth2ErrorCodes.AccessDenied,
                error_description: "The presentation could not be verified",
            };
        }
        await this.events.recordQuietly({
            ...presentationEvent,
            details: {
                step: "openid4vp_presentation",
                presentationSessionId: presentation.id,
                checks: ALL_PRESENTATION_CHECKS_PASSED,
            },
        });

        // The verified session counts for this step only: a later step that
        // fails to create its request must not be completed by it.
        await this.authSessionRepository.update(authSession.id, {
            status: "presentation_received",
            presentationData: openid4vpResponse,
            presentationSessionId: null,
        });

        // Return success indicator (auth code will be issued by advanceOrComplete)
        return { success: true };
    }

    /**
     * What the person presented in the steps of one authorization, for the
     * issuance session: the credentials of the last presentation, forwarded to
     * attribute providers like those of the OID4VP authorization server, and
     * the completed presentations an issuance policy can require. Written with
     * the code, not after each step, because several people can run an
     * authorization for one offer.
     */
    private async presentedIn(
        tenantId: string,
        steps: readonly CompletedStep[],
    ): Promise<SessionUpdate> {
        const presentations = steps.filter(
            (step) => step.presentationSessionId,
        );
        const last = presentations.at(-1)?.presentationSessionId;
        if (!last) return NOTHING_PRESENTED;
        const configIds = presentations.flatMap(
            ({ presentationConfigId }) => presentationConfigId ?? [],
        );
        return {
            credentials: await presentedCredentials(
                this.sessionStore,
                tenantId,
                last,
                "invalid_request",
            ),
            completedPresentationConfigIds: [...new Set(configIds)],
        };
    }

    /** Verifier session of the current presentation request of an auth session. */
    private async presentationSession(
        tenantId: string,
        presentationSessionId: string | null | undefined,
    ): Promise<SessionData | undefined> {
        if (!presentationSessionId) return undefined;
        return this.sessionStore
            .getForTenant(tenantId, presentationSessionId)
            .catch((error: unknown) => {
                if (error instanceof SessionNotFound) return undefined;
                throw error;
            });
    }

    /**
     * The authorization code offer that `issuer_state` names, or the error
     * response when it names none that can still be redeemed. The issued
     * code, its PKCE binding and the verified credentials are bound to that
     * offer, so a pre-authorized offer (redeemable with its tx_code only) and
     * an offer of another authorization server are rejected as well.
     */
    private async redeemableOffer(
        tenantId: string,
        issuerState: string,
    ): Promise<
        { offer: SessionData } | { error: InteractiveAuthorizationResponse }
    > {
        const offer = await this.sessionStore
            .getIssuanceForWalletReference(tenantId, issuerState)
            .catch((error: unknown) => {
                if (error instanceof SessionNotFound) return undefined;
                throw error;
            });
        const builtInServer = findBuiltInAuthorizationServer(
            await this.issuanceService.getIssuanceConfigurationOrDefault(
                tenantId,
                { store: false },
            ),
        );
        if (!offer || !mayAuthorizeOffer(offer, builtInServer?.id)) {
            return {
                error: {
                    error: Oauth2ErrorCodes.InvalidRequest,
                    error_description: "Invalid issuer_state",
                },
            };
        }
        try {
            assertOfferRedeemable(offer, new Date(), "invalid_request");
        } catch (error) {
            if (error instanceof OAuthError) {
                return {
                    error: {
                        error: error.code,
                        error_description: error.description,
                    },
                };
            }
            throw error;
        }
        return { offer };
    }

    /**
     * Handle PKCE code_verifier for redirect_to_web flow.
     * Validates the code_verifier and returns success or error.
     */
    private async handleCodeVerifier(
        codeVerifier: string,
        authSession: InteractiveAuthSession,
    ): Promise<{ success: true } | InteractiveAuthorizationResponse> {
        // Verify PKCE
        if (!authSession.codeChallenge) {
            return {
                error: Oauth2ErrorCodes.InvalidRequest,
                error_description:
                    "No code_challenge was provided in initial request",
            };
        }

        // The initial request only accepts S256 challenges.
        const verifierValid =
            checkS256Pkce(
                authSession.codeChallenge,
                authSession.codeChallengeMethod,
                codeVerifier,
            ) === "valid";

        if (!verifierValid) {
            return {
                error: Oauth2ErrorCodes.InvalidGrant,
                error_description: "Invalid code_verifier",
            };
        }

        // Check if web authorization was completed
        if (authSession.status !== "web_auth_completed") {
            return {
                error: Oauth2ErrorCodes.AccessDenied,
                error_description: "Web authorization not completed",
            };
        }

        // Return success indicator (auth code will be issued by advanceOrComplete)
        return { success: true };
    }

    /**
     * Create an OpenID4VP interaction response for an authorization without
     * configured actions: a presentation request for the tenant's first
     * presentation configuration. Configurations with `iaeActions` never get
     * here; their actions name the presentation configuration.
     */
    private async createOpenid4vpInteractionResponse(
        authSession: string,
        tenantId: string,
        origin: string,
    ): Promise<InteractiveAuthorizationResponse> {
        try {
            const configs =
                await this.presentationConfigService.getPresentationConfigs(
                    tenantId,
                );
            const configId: string | undefined = configs[0]?.id;
            if (!configId) {
                return {
                    error: Oauth2ErrorCodes.ServerError,
                    error_description:
                        "No presentation configuration available",
                };
            }

            return this.createOpenid4vpInteractionResponseForConfig(
                authSession,
                tenantId,
                origin,
                configId,
            );
        } catch (error) {
            this.logger.error(PRESENTATION_REQUEST_FAILED, error);
            await this.logPresentationRequestFailure(
                tenantId,
                authSession,
                error,
            );
            return {
                error: Oauth2ErrorCodes.ServerError,
                error_description: PRESENTATION_REQUEST_FAILED,
            };
        }
    }

    /**
     * Create an OpenID4VP interaction response for a specific presentation config.
     */
    private async createOpenid4vpInteractionResponseForConfig(
        authSession: string,
        tenantId: string,
        origin: string,
        presentationConfigId: string,
        label?: string,
    ): Promise<InteractiveAuthorizationResponse> {
        try {
            // The verifier session gets its own ID: the management API lists
            // it, and the auth_session lets the wallet finish the
            // authorization. Each presentation step gets a new one.
            const presentationSessionId = randomUUID();
            const bound = await this.authSessionRepository.updateForTenant(
                tenantId,
                authSession,
                { presentationSessionId },
            );
            if (!bound) {
                return {
                    error: Oauth2ErrorCodes.InvalidRequest,
                    error_description: "Invalid or expired auth_session",
                };
            }

            // The verifier session must exist before the request is created,
            // which stores the wallet-facing nonce the request_uri refers to.
            await this.createSession.execute({
                id: presentationSessionId,
                tenantId,
                requestId: presentationConfigId,
            });

            // Create the presentation request
            const presentationResult = await this.oid4vpService.createRequest(
                presentationConfigId,
                { session: presentationSessionId },
                tenantId,
                false, // useDcApi
                origin,
            );

            // Create the OpenID4VP request object
            const openid4vpRequest: Openid4vpRequestDto = {
                request: presentationResult.uri,
            };

            return {
                status: "require_interaction",
                type: "openid4vp_presentation",
                auth_session: authSession,
                openid4vp_request: openid4vpRequest,
            };
        } catch (error) {
            this.logger.error(PRESENTATION_REQUEST_FAILED, error);
            await this.logPresentationRequestFailure(
                tenantId,
                authSession,
                error,
            );
            return {
                error: Oauth2ErrorCodes.ServerError,
                error_description: PRESENTATION_REQUEST_FAILED,
            };
        }
    }

    /**
     * Shows in the log of the issuance session, not of the presentation the
     * request may be bound to, why the authorization ended.
     */
    private async logPresentationRequestFailure(
        tenantId: string,
        authSession: string,
        error: unknown,
    ): Promise<void> {
        const session = await this.authSessionRepository
            .findForTenant(tenantId, authSession)
            .catch(() => null);
        if (!session?.issuerState) return;
        this.sessionLog.logFailedAuthorization(
            { sessionId: session.issuerState, tenantId },
            `The presentation for the authorization could not be requested: ${error instanceof Error ? error.message : "Unknown error"}`,
        );
    }

    /**
     * Create a redirect_to_web interaction response.
     * Generates a PAR request URI for web-based authorization.
     */
    private createRedirectToWebResponse(
        authSession: string,
        tenantId: string,
    ): Promise<InteractiveAuthorizationResponse> {
        return this.createRedirectToWebResponseForUrl(authSession, tenantId);
    }

    /**
     * Create a redirect_to_web interaction response for a specific URL.
     */
    private async createRedirectToWebResponseForUrl(
        authSession: string,
        tenantId: string,
        url?: string,
        description?: string,
    ): Promise<InteractiveAuthorizationResponse> {
        // Create a request_uri for PAR-based web authorization
        const requestUri = `urn:ietf:params:oauth:request_uri:${randomUUID()}`;
        const expiresIn = 600; // 10 minutes

        // Await the write: a failure must fail the request, not go unhandled
        const stored = await this.authSessionRepository.updateForTenant(
            tenantId,
            authSession,
            {
                requestUri,
                parExpiresAt: new Date(Date.now() + expiresIn * 1000),
            },
        );
        if (!stored) {
            return {
                error: Oauth2ErrorCodes.InvalidRequest,
                error_description: "Invalid or expired auth_session",
            };
        }

        return {
            status: "require_interaction",
            type: "redirect_to_web",
            auth_session: authSession,
            request_uri: requestUri,
            expires_in: expiresIn,
        };
    }

    /**
     * Issue an authorization code after successful interaction.
     */
    private async issueAuthorizationCode(
        authSession: InteractiveAuthSession,
        completedSteps: readonly CompletedStep[],
    ): Promise<InteractiveAuthorizationResponse> {
        const authorizationCode = randomUUID();

        // The offer's session first: a code of an offer that was redeemed
        // meanwhile is not issued. Only the hash of the code is stored.
        if (authSession.issuerState) {
            await updateRedeemableIssuance(
                this.sessionStore,
                authSession.tenantId,
                authSession.issuerState,
                {
                    ...(await this.presentedIn(
                        authSession.tenantId,
                        completedSteps,
                    )),
                    authorization_code:
                        hashAuthorizationCode(authorizationCode),
                    // Short-lived like codes of the authorization endpoint.
                    authorization_code_expires_at: new Date(
                        Date.now() + AUTHORIZATION_CODE_LIFETIME_SECONDS * 1000,
                    ),
                    // The token endpoint verifies the code_verifier
                    // against this challenge (RFC 7636 Section 4.6).
                    // It also derives the token's authorization_details
                    // from the request's; the steps covered all of them.
                    auth_queries: {
                        scope: authSession.scope,
                        code_challenge: authSession.codeChallenge,
                        code_challenge_method: authSession.codeChallengeMethod,
                        authorization_details: authSession.authorizationDetails
                            ? JSON.parse(authSession.authorizationDetails)
                            : undefined,
                    },
                },
                "invalid_request",
            );
        }
        await this.authSessionRepository.update(authSession.id, {
            authorizationCode: hashAuthorizationCode(authorizationCode),
            status: "code_issued",
        });

        await this.events.recordQuietly({
            tenantId: authSession.tenantId,
            sessionId: authSession.issuerState ?? null,
            type: "authorization.completed",
            details: { method: "interactive" },
        });

        return {
            status: "ok",
            code: authorizationCode,
        };
    }

    /**
     * Mark the web authorization of an auth session as completed. Called by
     * the issuer's backend (authenticated at the controller) once the user
     * finished the web interaction; only an unexpired auth session whose
     * current step is `redirect_to_web` can be completed. An authentic
     * source authorization step is completed by the authentic source's
     * callback only.
     *
     * @param allowedIssuanceConfigs The configurations the caller is limited
     *   to: an auth session whose code would grant another one, or none, is
     *   treated as missing. Null or absent is no limit.
     */
    async completeWebAuthorization(
        authSession: string,
        tenantId: string,
        allowedIssuanceConfigs: ConfigAllowList | undefined,
    ): Promise<boolean> {
        const session = await this.authSessionRepository.findForTenant(
            tenantId,
            authSession,
        );
        if (!session || session.expiresAt < new Date()) return false;
        // The configurations its code will grant; none is outside every list.
        const granted = {
            credentialConfigurationIds: storedConfigurationIds(
                session.authorizationDetails,
            ),
        };
        if (!withinConfigLimits(granted, { issuance: allowedIssuanceConfigs }))
            return false;
        const context = this.parseSessionContext(session);
        if (
            currentInteraction(session, context) !==
                InteractionType.REDIRECT_TO_WEB ||
            context.iaeActions?.[session.currentStepIndex]?.type ===
                IaeActionType.AUTHENTIC_SOURCE_AUTHORIZATION
        ) {
            return false;
        }
        return this.authSessionRepository.updateForTenant(
            tenantId,
            authSession,
            { status: "web_auth_completed" },
        );
    }

    /**
     * Create an error response.
     */
    createErrorResponse(
        error: string,
        errorDescription?: string,
    ): InteractiveAuthorizationResponse {
        return {
            error,
            error_description: errorDescription,
        };
    }
}

/** A completed step, stored as JSON in `completedStepsData`. */
interface CompletedStep {
    stepIndex: number;
    type: IaeActionType;
    completedAt: string;
    /** The wallet's `openid4vp_response`. */
    data?: string;
    /** Verifier session that holds the credentials of a presentation. */
    presentationSessionId?: string;
    presentationConfigId?: string;
}

/**
 * Interaction the current step of an auth session expects: the type of the
 * configured action, otherwise the one the initial request chose
 * (`openid4vp_presentation` when the wallet supports it, else
 * `redirect_to_web`).
 */
function currentInteraction(
    authSession: Pick<InteractiveAuthSession, "currentStepIndex">,
    context: { iaeActions?: IaeAction[]; supportedTypes: InteractionType[] },
): InteractionType | undefined {
    if (context.iaeActions) {
        const action = context.iaeActions[authSession.currentStepIndex];
        if (!action) return undefined;
        return action.type === IaeActionType.OPENID4VP_PRESENTATION
            ? InteractionType.OPENID4VP_PRESENTATION
            : InteractionType.REDIRECT_TO_WEB;
    }
    return [
        InteractionType.OPENID4VP_PRESENTATION,
        InteractionType.REDIRECT_TO_WEB,
    ].find((type) => context.supportedTypes.includes(type));
}

const AUTHORIZATION_RESPONSE_FIELDS = [
    "response",
    "error",
    "error_description",
    "error_uri",
    "state",
] as const;

/**
 * The OpenID4VP authorization response the wallet sends as
 * `openid4vp_response`: a JSON object with the encrypted `response`
 * (`direct_post.jwt`) or an error response. `undefined` when malformed.
 */
function parseAuthorizationResponse(
    value: string,
): AuthorizationResponse | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        return undefined;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return undefined;
    }
    const response: AuthorizationResponse = {};
    for (const field of AUTHORIZATION_RESPONSE_FIELDS) {
        const fieldValue = (parsed as Record<string, unknown>)[field];
        if (fieldValue === undefined) continue;
        if (typeof fieldValue !== "string") return undefined;
        response[field] = fieldValue;
    }
    return response;
}
