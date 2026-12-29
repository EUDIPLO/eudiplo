import { UnsupportedClaimPattern } from "@eudiplo/config-format/claim-patterns.js";
import {
    BadRequestException,
    ConflictException,
    HttpException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
} from "@nestjs/common";
import {
    Oauth2ErrorCodes,
    Oauth2ServerErrorResponseError,
} from "@openid4vc/oauth2";
import {
    CreateCredentialResponseReturn,
    type CredentialRequest,
    type DeferredCredentialRequest,
    DeferredCredentialResponse,
    type IssuerMetadataResult,
    type Openid4vciIssuer,
    ParseCredentialRequestReturn,
} from "@openid4vc/openid4vci";
import { errors as joseErrors } from "jose";
import { Span, TraceService } from "nestjs-otel";
import { v4 } from "uuid";
import { referencedByOtherSide } from "../../../auth/roles/shared-resource-access.js";
import { EncryptionService } from "../../../crypto/encryption/encryption.service.js";
import { digestOf } from "../../../event-register/domain/digest.js";
import {
    EVENT_REASONS,
    type EventReason,
    rejectionReason,
} from "../../../event-register/domain/event-reasons.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
} from "../../../event-register/ports/event-recorder.js";
import { ChangeSessionState } from "../../../session/application/change-session-state.js";
import { ExternalSessionBindingError } from "../../../session/application/resolve-external-authorization-session.js";
import { SessionNotFound } from "../../../session/application/session-errors.js";
import { SessionStore } from "../../../session/application/session-store.js";
import type { IssuanceError } from "../../../session/domain/issuance-error.js";
import type { SessionData } from "../../../session/domain/session-data.js";
import { SessionStatus } from "../../../session/domain/session-state.js";
import {
    AuditLogContext,
    SessionLoggerService,
} from "../../../session/logging/session-logger.service.js";
import { MissingIssuancePolicy } from "../../configuration/credentials/application/issue-credential.js";
import { CredentialsService } from "../../configuration/credentials/credentials.service.js";
import {
    CredentialClaimsResolutionError,
    CredentialClaimsSourceFailed,
} from "../../configuration/credentials/domain/credential-claims.js";
import { InvalidCredentialClaims } from "../../configuration/credentials/domain/credential-claims-validation.js";
import { CredentialConfigurationDisabled } from "../../configuration/credentials/domain/credential-configuration.js";
import { CredentialSigningFailed } from "../../configuration/credentials/domain/credential-signing-failed.js";
import {
    assertSourceValidityOpen,
    CredentialLifetimeExhausted,
} from "../../configuration/credentials/domain/maintenance-period.js";
import { CredentialOutlivesSigningCertificate } from "../../configuration/credentials/domain/signing-certificate-coverage.js";
import {
    SubjectBindingRejected,
    SubjectBindingSessionMismatch,
} from "../../configuration/credentials/domain/subject-binding.js";
import { WalletUnitUnknown } from "../../configuration/credentials/domain/wallet-unit-revocation-policy.js";
import { CredentialProofType } from "../../configuration/credentials/entities/credential.entity.js";
import { InvalidClaimsException } from "../../configuration/credentials/exceptions/invalid-claims.exception.js";
import { IssuanceService } from "../../configuration/issuance/issuance.service.js";
import { issuanceRequestRefusal } from "../../configuration/issuance-policy/domain/issuance-policy.js";
import type { IssuedStatusEntry } from "../../status-list/domain/issued-status-entry.js";
import { StatusListService } from "../../status-list/status-list.service.js";
import { SubjectKeyService } from "../../status-list/subject-key.service.js";
import { dropUnsupportedCredentialResponseCompression } from "./adapters/credential-request-compat.js";
import { BuildIssuerMetadata } from "./application/build-issuer-metadata.js";
import {
    CorrelateCredentialTokenSession,
    CredentialSessionAuthorizationDenied,
} from "./application/correlate-credential-token-session.js";
import { CreateCredentialOffer } from "./application/create-credential-offer.js";
import { HandleCredentialNotification } from "./application/handle-credential-notification.js";
import { IssueCredentialsFromProofs } from "./application/issue-credentials-from-proofs.js";
import {
    CredentialNotificationNotFound,
    InvalidCredentialNotificationRequest,
} from "./application/record-credential-notification.js";
import {
    CredentialAuthorizationError,
    ResolveAuthorizedCredentialConfiguration,
} from "./application/resolve-authorized-credential-configuration.js";
import {
    CredentialProofResolutionError,
    ResolveCredentialProofs,
    type ResolvedCredentialProofs,
} from "./application/resolve-credential-proofs.js";
import { ResolveCredentialSession } from "./application/resolve-credential-session.js";
import {
    ResolveSessionIssuancePolicies,
    toSessionPolicy,
    withSessionPolicy,
} from "./application/resolve-session-issuance-policies.js";
import { describeLibraryError } from "./authorization/domain/token-errors.js";
import { resolveWalletAttestationPolicy } from "./authorization/domain/wallet-attestation-policy.js";
import {
    type CredentialAccessTokenPayload,
    CredentialAccessTokenVerifier,
} from "./credential-access-token.verifier.js";
import { DeferredCredentialService } from "./deferred-credential.service.js";
import { AuthorizationServerError } from "./domain/authorization-server-errors.js";
import {
    CredentialLifetimeTooLong,
    InvalidCredentialOffer,
    PresentationRequiredByPolicy,
} from "./domain/credential-offer-errors.js";
import { InvalidCredentialProof } from "./domain/credential-proof-errors.js";
import { findMalformedKeyProof } from "./domain/credential-proof-format.js";
import {
    checkCredentialRequestJweHeader,
    InvalidCredentialRequestEncryption,
} from "./domain/credential-request-encryption.js";
import { approvalsRequired } from "./domain/deferred-approval.js";
import { deferralCause } from "./domain/deferred-transaction-event.js";
import { disabledConfigurationRequestRefused } from "./domain/disabled-configuration-request.js";
import type { KeyAttestationRequirements } from "./domain/key-attestation-requirements.js";
import { NotificationRequestSchema } from "./dto/notification-request.dto.js";
import { OfferRequestDto, OfferResponse } from "./dto/offer-request.dto.js";
import {
    CredentialIssuerServerError,
    CredentialRequestException,
} from "./exceptions/index.js";
import { NonceService } from "./nonce.service.js";
import { Oid4vciSdkFactory } from "./oid4vci-sdk.factory.js";
import {
    type OfferCreator,
    WebhookEndpointOfOtherSide,
} from "./ports/issuance-webhook-endpoints.js";
import type { Oid4vciRequestContext } from "./request-context.js";

/**
 * Service for handling OID4VCI (OpenID 4 Verifiable Credential Issuance) operations.
 */
@Injectable()
export class Oid4vciService {
    private readonly logger = new Logger(Oid4vciService.name);
    constructor(
        private readonly sdk: Oid4vciSdkFactory,
        private readonly buildIssuerMetadata: BuildIssuerMetadata,
        private readonly accessTokens: CredentialAccessTokenVerifier,
        private readonly credentialsService: CredentialsService,
        private readonly sessionStore: SessionStore,
        private readonly handleCredentialNotification: HandleCredentialNotification,
        private readonly createCredentialOffer: CreateCredentialOffer,
        private readonly resolveAuthorizedCredentialConfiguration: ResolveAuthorizedCredentialConfiguration,
        private readonly resolveCredentialSession: ResolveCredentialSession,
        private readonly resolveCredentialProofs: ResolveCredentialProofs,
        private readonly issueCredentialsFromProofs: IssueCredentialsFromProofs,
        private readonly auditLogger: SessionLoggerService,
        private readonly issuanceService: IssuanceService,
        private readonly deferredCredentialService: DeferredCredentialService,
        private readonly traceService: TraceService,
        private readonly encryptionService: EncryptionService,
        private readonly nonceService: NonceService,
        private readonly subjectKeyService: SubjectKeyService,
        private readonly statusEntries: StatusListService,
        private readonly changeSessionState: ChangeSessionState,
        private readonly tokenSessions: CorrelateCredentialTokenSession,
        private readonly issuancePolicies: ResolveSessionIssuancePolicies,
        @Inject(EVENT_RECORDER) private readonly events: EventRecorder,
    ) {}

    /**
     * Records the issuance policy of the configuration, in the version that
     * applies now, on the session, and refuses a deferred issuance under a
     * policy that requires immediate issuance.
     */
    private async applyIssuancePolicy(
        session: SessionData,
        credentialConfigurationId: string,
        deferred: boolean,
    ): Promise<void> {
        const policy = await this.issuancePolicies.forConfiguration(
            session.tenantId,
            credentialConfigurationId,
        );
        if (!policy) return;
        const refusal = issuanceRequestRefusal(policy, {
            deferred,
            completedPresentationConfigIds:
                session.completedPresentationConfigIds,
        });
        if (refusal) {
            this.logger.warn(
                `[${session.tenantId}] Credential request of session ${session.id} for ${credentialConfigurationId} refused by issuance policy ${policy.id}: ${refusal}`,
            );
            throw new CredentialRequestException(
                "credential_request_denied",
                refusal === "immediate-issuance-required"
                    ? "The issuance policy of this credential requires immediate issuance"
                    : "The issuance policy of this credential requires a presentation the wallet did not complete",
            );
        }
        session.issuancePolicies = withSessionPolicy(
            session.issuancePolicies,
            toSessionPolicy(credentialConfigurationId, policy),
        );
        await this.sessionStore.updateForTenant(session.tenantId, session.id, {
            issuancePolicies: session.issuancePolicies,
        });
    }

    /**
     * Create a credential offer for a tenant.
     * @param tenantId The ID of the tenant.
     * @param body The request body containing the offer details.
     * @returns The created credential offer.
     */
    @Span("oid4vci.createOffer")
    async createOffer(
        tenantId: string,
        body: OfferRequestDto,
        creator: OfferCreator,
    ): Promise<OfferResponse> {
        try {
            return await this.createCredentialOffer.execute(
                tenantId,
                body,
                creator,
            );
        } catch (error) {
            // Naming the endpoint in an offer is a change of it.
            if (error instanceof WebhookEndpointOfOtherSide)
                throw referencedByOtherSide(
                    `Webhook endpoint ${JSON.stringify(error.endpointId)}`,
                    error.side,
                );
            if (error instanceof InvalidCredentialOffer)
                throw new ConflictException(error.message);
            if (
                error instanceof PresentationRequiredByPolicy ||
                error instanceof CredentialConfigurationDisabled ||
                error instanceof CredentialLifetimeTooLong
            )
                throw new BadRequestException(error.message);
            throw toHttpError(error);
        }
    }

    /**
     * Build the issuer metadata for checking wallet requests, with disabled
     * credential configurations; authorization-server problems become 400.
     */
    private async issuerMetadata(
        tenantId: string,
        issuer: Openid4vciIssuer,
    ): Promise<IssuerMetadataResult> {
        try {
            // Requests of sessions that include a disabled configuration
            // are still served.
            return await this.buildIssuerMetadata.execute(tenantId, issuer, {
                includeDisabled: true,
            });
        } catch (error) {
            throw toHttpError(error);
        }
    }

    /**
     * The token's session with the claims to issue, once the configuration
     * and its issuance policy allow the request. A refusal is recorded on the
     * session: the wallet may try again, and the operator sees why it failed.
     */
    private async resolveIssuableSession(
        tokenPayload: CredentialAccessTokenPayload,
        tenantId: string,
        credentialConfigurationId: string,
    ) {
        let known: SessionData | undefined;
        try {
            const resolved = await this.resolveSessionAndClaims(
                tokenPayload,
                tenantId,
                credentialConfigurationId,
                (session) => {
                    known = session;
                },
            );
            const { session, claimsResult } = resolved;
            if (
                disabledConfigurationRequestRefused(
                    await this.credentialsService.getCredentialConfig(
                        credentialConfigurationId,
                        tenantId,
                    ),
                    session,
                )
            ) {
                // Not in the published metadata: unknown to the wallet.
                throw new CredentialRequestException(
                    "unknown_credential_configuration",
                    `Credential configuration '${credentialConfigurationId}' is disabled`,
                );
            }

            await this.applyIssuancePolicy(
                session,
                credentialConfigurationId,
                !!claimsResult?.deferred,
            );
            return resolved;
        } catch (error) {
            if (known)
                await this.recordRejection(
                    known,
                    credentialConfigurationId,
                    walletError(error),
                    error,
                );
            throw error;
        }
    }

    /** Records a refused credential request in the log, register and session. */
    private async recordRejection(
        session: SessionData,
        credentialConfigurationId: string,
        mapped: unknown,
        original: unknown,
    ): Promise<void> {
        const { reason, message, details } = rejectionOf(mapped, original);
        this.logger.warn(
            `[${session.tenantId}] OID4VCI credential request failed: sessionId=${session.id}, credentialConfigurationId=${credentialConfigurationId}, error=${original instanceof Error ? original.message : "unknown"}`,
        );
        this.auditLogger.logFlowError(
            {
                sessionId: session.id,
                tenantId: session.tenantId,
                flowType: "OID4VCI",
                stage: "credential_request",
            },
            original as Error,
            { credentialConfigurationId },
            { refused: isRefusal(original) },
        );
        await this.events.recordQuietly({
            tenantId: session.tenantId,
            sessionId: session.id,
            reference: session.reference ?? null,
            type: "issuance.rejected",
            outcome: "failure",
            reason,
            diagnosis: message,
            details: {
                endpoint: "credential",
                credentialConfigurationId,
                ...details,
            },
        });
        await this.setIssuanceError(session, {
            credentialConfigurationId,
            error: details.error,
            message,
            occurredAt: new Date().toISOString(),
        });
    }

    /** The answer to the wallet does not depend on this record. */
    private async setIssuanceError(
        session: SessionData,
        lastIssuanceError: IssuanceError | null,
    ): Promise<void> {
        try {
            await this.sessionStore.updateForTenant(
                session.tenantId,
                session.id,
                { lastIssuanceError },
            );
        } catch (error) {
            this.logger.warn(
                `[${session.tenantId}] Could not record the issuance error of session ${session.id}: ${error instanceof Error ? error.message : "unknown"}`,
            );
        }
    }

    /** The credential was issued or deferred: its earlier failure is settled. */
    private async clearIssuanceError(
        session: SessionData,
        credentialConfigurationId: string,
    ): Promise<void> {
        if (
            session.lastIssuanceError?.credentialConfigurationId ===
            credentialConfigurationId
        )
            await this.setIssuanceError(session, null);
    }

    private async resolveSessionAndClaims(
        tokenPayload: CredentialAccessTokenPayload,
        tenantId: string,
        credentialConfigurationId: string,
        onSession: (session: SessionData) => void,
    ) {
        try {
            return await this.resolveCredentialSession.execute(
                tenantId,
                credentialConfigurationId,
                tokenPayload,
                onSession,
            );
        } catch (error) {
            // Denied like claims that do not match the configuration: no
            // claims, an answer for another session, or claims of another
            // person than the presented one. Messages name claim paths only.
            if (
                (error instanceof CredentialClaimsResolutionError &&
                    (error.code === "claims_missing" ||
                        error.code === "claims_unavailable" ||
                        error.code === "valid_until_invalid")) ||
                error instanceof SubjectBindingSessionMismatch ||
                error instanceof SubjectBindingRejected
            )
                throw new CredentialRequestException(
                    "credential_request_denied",
                    error.message,
                    { cause: error },
                );
            // Faults of the configuration or the source, not of the request;
            // the wallet has received this code for them all along.
            if (
                error instanceof CredentialClaimsResolutionError ||
                error instanceof CredentialClaimsSourceFailed
            )
                throw new CredentialRequestException(
                    "invalid_credential_request",
                    error.message,
                    { cause: error },
                );
            if (error instanceof CredentialAuthorizationError)
                throw new CredentialRequestException(error.code, error.message);
            if (error instanceof CredentialSessionAuthorizationDenied)
                throw new CredentialRequestException(
                    "credential_request_denied",
                    error.message,
                );
            // An external token whose binding names no offer of this server
            // that its user may use, such as one carrying the session ID
            // instead of the offer's issuer_state. The reason is logged only.
            if (error instanceof ExternalSessionBindingError) {
                this.logger.warn(
                    `[${tenantId}] OID4VCI credential request refused: ${error.message}`,
                );
                throw new CredentialRequestException(
                    "credential_request_denied",
                    "The access token is not associated with a valid session",
                );
            }
            throw error;
        }
    }

    private async deriveIssuanceSetId(
        request: Oid4vciRequestContext,
    ): Promise<string> {
        const authorization = request.headers.authorization;
        const header = Array.isArray(authorization)
            ? authorization[0]
            : authorization;
        const accessToken = header?.trim().split(/\s+/, 2)[1];
        if (!accessToken) {
            throw new CredentialRequestException(
                "invalid_credential_request",
                "Credential request is missing an access token",
            );
        }
        return this.subjectKeyService.deriveIssuanceSetId(accessToken);
    }

    /**
     * Map generic errors to OID4VCI-compliant credential request exceptions.
     */
    private mapToCredentialRequestException(error: unknown): never {
        if (error instanceof CredentialRequestException) {
            throw error;
        }
        // Resolved claims that do not match the credential configuration, or
        // a stored claim pattern that cannot be used; the message names claim
        // paths or the configuration only, never claim values or patterns.
        if (
            error instanceof InvalidClaimsException ||
            error instanceof InvalidCredentialClaims ||
            error instanceof UnsupportedClaimPattern
        ) {
            throw new CredentialRequestException(
                "credential_request_denied",
                error.message,
            );
        }
        if (error instanceof InvalidCredentialProof) {
            throw new CredentialRequestException(
                "invalid_proof",
                error.message,
            );
        }
        // The validity the claim source gave has ended, or the maintenance
        // period of the attestations the credential follows has: the issuer
        // refuses this credential (OID4VCI 1.0 Section 8.3.1.2), and the
        // same request would fail again. So would one whose wallet unit is
        // unknown.
        if (
            error instanceof CredentialLifetimeExhausted ||
            error instanceof WalletUnitUnknown
        ) {
            throw new CredentialRequestException(
                "credential_request_denied",
                error.message,
            );
        }

        // A fault of the issuer's configuration: the log names the policy,
        // the wallet does not get it.
        if (error instanceof MissingIssuancePolicy) {
            this.logger.error(error.message);
            throw new CredentialRequestException(
                "credential_request_denied",
                "The issuer cannot issue this credential at the moment.",
            );
        }

        // A fault of the issuer's configuration, not of the request: the
        // log names the key chain and the dates, the wallet gets neither.
        if (error instanceof CredentialOutlivesSigningCertificate) {
            this.logger.error(error.message);
            throw new CredentialRequestException(
                "credential_request_denied",
                "The issuer cannot issue this credential at the moment.",
            );
        }

        // A fault of the signing service (KMS or CSC), not of the request:
        // nothing was issued, so the wallet can send the request again. The
        // log keeps the service's error, the wallet gets neither it nor the
        // provider.
        if (error instanceof CredentialSigningFailed) {
            this.logger.error(error.logMessage);
            throw new CredentialIssuerServerError(
                CREDENTIAL_SIGNING_FAILED_DESCRIPTION,
            );
        }

        if (
            error instanceof ConflictException &&
            (error.message?.includes("not found") ||
                error.message?.includes("Credential configuration"))
        ) {
            throw new CredentialRequestException(
                "unknown_credential_configuration",
                error.message,
            );
        }

        if (
            error instanceof Error &&
            (error.message?.toLowerCase().includes("proof") ||
                error.message?.toLowerCase().includes("signature") ||
                error.message?.toLowerCase().includes("jwt"))
        ) {
            throw new CredentialRequestException(
                "invalid_proof",
                error.message,
            );
        }

        throw new CredentialRequestException(
            "credential_request_denied",
            error instanceof Error
                ? error.message
                : "An unexpected error occurred",
        );
    }

    /**
     * Resolve the key proofs of the request against the proof requirements
     * of the credential configuration: none for a configuration that needs
     * no key proof (proofs sent anyway are ignored), otherwise exactly one
     * supported proof type. Returns the key attestation requirements every
     * proof must meet as well, and whether its credentials follow the
     * wallet unit.
     */
    private async resolveProofsForConfiguration(
        tenantId: string,
        credentialConfigurationId: string,
        proofs: unknown,
        batchSize: number | undefined,
    ): Promise<{
        parsedProofs?: ResolvedCredentialProofs;
        keyAttestationsRequired?: KeyAttestationRequirements;
        revokeWithWalletUnit: boolean;
    }> {
        let requirements: Awaited<
            ReturnType<
                CredentialsService["getProofRequirementsForCredentialConfig"]
            >
        >;
        try {
            requirements =
                await this.credentialsService.getProofRequirementsForCredentialConfig(
                    tenantId,
                    credentialConfigurationId,
                );
        } catch (error) {
            this.mapToCredentialRequestException(error);
        }

        let parsedProofs: ResolvedCredentialProofs | undefined;
        try {
            parsedProofs = this.resolveCredentialProofs.execute(proofs, {
                required: requirements.keyProofRequired,
                batchSize,
            });
        } catch (error) {
            if (error instanceof CredentialProofResolutionError) {
                throw new CredentialRequestException(error.code, error.message);
            }
            throw error;
        }
        if (!parsedProofs) {
            return { revokeWithWalletUnit: requirements.revokeWithWalletUnit };
        }

        const { proofType } = parsedProofs;
        if (
            !requirements.proofTypes.includes(proofType as CredentialProofType)
        ) {
            throw new CredentialRequestException(
                "invalid_proof",
                `Proof type '${proofType}' is not supported for credential_configuration_id '${credentialConfigurationId}'`,
            );
        }
        return {
            parsedProofs,
            keyAttestationsRequired: requirements.keyAttestationsRequired,
            revokeWithWalletUnit: requirements.revokeWithWalletUnit,
        };
    }

    /**
     * Get a credential for a specific session.
     * @param req The incoming HTTP request
     * @param tenantId The tenant identifier
     * @returns The credential response or deferred response
     */
    @Span("oid4vci.getCredential")
    async getCredential(
        req: Oid4vciRequestContext,
        tenantId: string,
    ): Promise<CreateCredentialResponseReturn | DeferredCredentialResponse> {
        const issuer = this.sdk.issuer(tenantId);
        const issuerMetadata = await this.issuerMetadata(tenantId, issuer);
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);

        // Parse and validate the credential request
        const known = issuer.getKnownCredentialConfigurationsSupported(
            issuerMetadata.credentialIssuer,
        );
        issuerMetadata.knownCredentialConfigurations = known;

        // Decrypt encrypted credential request (JWE) if Content-Type is application/jwt
        const rawBody = req.body;
        const contentType = req.contentType;
        const isJwtContentType =
            contentType.startsWith("application/jwt") ||
            contentType.startsWith(
                "application/openid4vci-credential-request+jwt",
            );

        this.logger.debug(
            `[${tenantId}] OID4VCI credential request received: encrypted=${isJwtContentType || typeof rawBody === "string"}, contentType=${contentType || "missing"}`,
        );

        let requestBody: CredentialRequest;
        let jweString: string | undefined;
        if (isJwtContentType || typeof rawBody === "string") {
            // Encrypted credential request - need to read and decrypt JWE
            if (typeof rawBody === "string") {
                // Text body parser successfully set req.body as string
                jweString = rawBody;
            } else {
                // Body parser did not consume the stream for non-JSON content types;
                // read raw body from the request stream directly as a fallback.
                throw new CredentialRequestException(
                    "invalid_encryption_parameters",
                    "Encrypted credential request body is empty",
                );
            }
            // Decrypted here, before the library checks the JWE header, so the
            // checks below can answer with their own codes. The header is
            // checked first: the answer to a header the issuer refuses must
            // not depend on the plaintext.
            const requestEncryption =
                issuerMetadata.credentialIssuer.credential_request_encryption;
            try {
                checkCredentialRequestJweHeader(jweString, requestEncryption);
            } catch (error) {
                if (error instanceof InvalidCredentialRequestEncryption) {
                    throw new CredentialRequestException(
                        "invalid_encryption_parameters",
                        error.message,
                    );
                }
                throw error;
            }
            try {
                requestBody =
                    await this.encryptionService.decryptJweToJson<CredentialRequest>(
                        jweString,
                        tenantId,
                        {
                            contentEncryptionAlgorithms:
                                requestEncryption.enc_values_supported,
                        },
                    );
            } catch (error) {
                switch (requestDecryptionFailure(error)) {
                    case "not-json":
                        throw new CredentialRequestException(
                            "invalid_credential_request",
                            "Decrypted credential request is not valid JSON",
                        );
                    case "wallet":
                        throw new CredentialRequestException(
                            "invalid_encryption_parameters",
                            "Failed to decrypt encrypted credential request",
                        );
                    case "server":
                        this.logRequestDecryptionFailure(tenantId, error);
                        throw requestDecryptionServerError(error);
                }
            }
        } else if (rawBody && typeof rawBody === "object") {
            requestBody = rawBody as CredentialRequest;
        } else {
            throw new CredentialRequestException(
                "invalid_credential_request",
                "Credential request body is missing or malformed",
            );
        }

        // Validate credential_configuration_id before parsing to return spec-compliant error code
        const requestedConfigId = requestBody.credential_configuration_id as
            | string
            | undefined;
        if (requestedConfigId && !known[requestedConfigId]) {
            throw new CredentialRequestException(
                "unknown_credential_configuration",
                `Credential configuration '${requestedConfigId}' is not supported`,
            );
        }

        // Validate encryption parameters before parsing to return spec-compliant error code
        const encryptionParams = requestBody.credential_response_encryption;
        if (encryptionParams) {
            const supportedAlg =
                issuerMetadata.credentialIssuer.credential_response_encryption
                    ?.alg_values_supported ?? [];
            const supportedEnc =
                issuerMetadata.credentialIssuer.credential_response_encryption
                    ?.enc_values_supported ?? [];

            if (
                typeof encryptionParams.jwk.alg !== "string" ||
                !supportedAlg.includes(encryptionParams.jwk.alg)
            ) {
                throw new CredentialRequestException(
                    "invalid_encryption_parameters",
                    `Unsupported credential response encryption algorithm '${encryptionParams.jwk.alg ?? "undefined"}'. Supported: ${supportedAlg.join(", ")}`,
                );
            }
            if (
                typeof encryptionParams.enc !== "string" ||
                !supportedEnc.includes(encryptionParams.enc)
            ) {
                throw new CredentialRequestException(
                    "invalid_encryption_parameters",
                    `Unsupported credential response encryption encoding '${encryptionParams.enc ?? "undefined"}'. Supported: ${supportedEnc.join(", ")}`,
                );
            }
        }

        const preparedRequest = dropUnsupportedCredentialResponseCompression(
            requestBody,
            issuerMetadata.credentialIssuer.credential_response_encryption
                ?.zip_values_supported,
        );

        // The request was decrypted above so the checks and compatibility
        // rewrites see the plaintext. The library still gets the body as sent,
        // so it applies the rules of its transport: the advertised key and enc
        // for an encrypted request, encryption_required and "response
        // encryption only in an encrypted request" for a plain one. Its
        // decrypt callback returns the rewritten request. The library passes
        // the advertised key it matched by kid; without one, refuse.
        const parsingIssuer = this.sdk.issuer(
            tenantId,
            undefined,
            (_jwe, options) =>
                options?.jwk
                    ? {
                          decrypted: true,
                          decryptionJwk: options.jwk,
                          payload: JSON.stringify(preparedRequest),
                      }
                    : { decrypted: false },
        );

        let parsedCredentialRequest: ParseCredentialRequestReturn;
        try {
            parsedCredentialRequest =
                await parsingIssuer.parseCredentialRequest({
                    // The library refuses more proofs than batch_size before
                    // it is known whether the configuration needs any; those
                    // of one that needs none are ignored. The limit is
                    // applied in ResolveCredentialProofs.
                    issuerMetadata: {
                        ...issuerMetadata,
                        credentialIssuer: {
                            ...issuerMetadata.credentialIssuer,
                            batch_credential_issuance: {
                                batch_size: Number.MAX_SAFE_INTEGER,
                            },
                        },
                    },
                    contentType:
                        jweString === undefined
                            ? "application/json"
                            : "application/jwt",
                    credentialRequest: jweString ?? preparedRequest,
                });
        } catch (err) {
            // Keep the code so a wallet can tell it has to retry encrypted
            // (OpenID4VCI 1.0 Section 8.3.1.2).
            if (
                err instanceof Oauth2ServerErrorResponseError &&
                err.errorResponse.error === "invalid_encryption_parameters"
            ) {
                throw new CredentialRequestException(
                    "invalid_encryption_parameters",
                    err.errorResponse.error_description,
                );
            }
            // The library refuses a key proof that is not a signed compact
            // JWT, such as an unsecured one (alg none), as a malformed
            // request; the wallet learns that the proof is the problem. When
            // the request has other faults as well, the proof is named.
            const malformedProofType =
                err instanceof Oauth2ServerErrorResponseError &&
                err.errorResponse.error === "invalid_credential_request"
                    ? findMalformedKeyProof(requestBody)
                    : undefined;
            if (malformedProofType) {
                throw new CredentialRequestException(
                    "invalid_proof",
                    `A key proof of type '${malformedProofType}' is not a signed compact JWT`,
                );
            }
            // The message of the library's error response also holds the
            // response as JSON, so the wallet gets its description alone.
            throw new CredentialRequestException(
                "invalid_credential_request",
                describeLibraryError(err) ??
                    "The Credential Request is malformed or missing required parameters",
            );
        }

        this.logger.debug(
            `[${tenantId}] OID4VCI credential request parsed: hasResponseEncryption=${!!requestBody.credential_response_encryption}`,
        );

        // Verify access token
        const tokenPayload = await this.accessTokens.verify(
            req,
            tenantId,
            issuerMetadata,
            issuanceConfig.dPopRequired,
        );
        const issuanceSetId = await this.deriveIssuanceSetId(req);

        // Resolve credentialConfigurationId from either:
        //  - credential_identifier (OID4VCI Final Section 8.2): look it up in the
        //    token's authorization_details[].credential_identifiers to find the
        //    matching credential_configuration_id.
        //  - credential_configuration_id (direct)
        let credentialConfigurationId: string;
        try {
            credentialConfigurationId =
                this.resolveAuthorizedCredentialConfiguration.execute({
                    credentialIdentifier:
                        parsedCredentialRequest.credentialIdentifier as
                            | string
                            | undefined,
                    credentialConfigurationId:
                        parsedCredentialRequest.credentialConfigurationId as
                            | string
                            | undefined,
                    authorizationDetails: tokenPayload.authorization_details,
                });
        } catch (error) {
            if (error instanceof CredentialAuthorizationError) {
                throw new CredentialRequestException(error.code, error.message);
            }
            throw error;
        }

        // The proofs are resolved once the configuration is known: one that
        // needs no key proof accepts a request without `proofs`.
        const { parsedProofs, keyAttestationsRequired, revokeWithWalletUnit } =
            await this.resolveProofsForConfiguration(
                tenantId,
                credentialConfigurationId,
                parsedCredentialRequest.proofs,
                issuanceConfig.batchSize,
            );
        const proofType = parsedProofs?.proofType ?? "none";
        const proofCount = parsedProofs?.values.length ?? 0;
        this.logger.debug(
            `[${tenantId}] OID4VCI credential request proofs: proofType=${proofType}, proofCount=${proofCount}`,
        );

        const { session, claimsResult, isExternalAsToken, isChainedAsToken } =
            await this.resolveIssuableSession(
                tokenPayload,
                tenantId,
                credentialConfigurationId,
            );

        this.logger.debug(
            `[${tenantId}] OID4VCI credential request authorized: sessionId=${session.id}, credentialConfigurationId=${credentialConfigurationId}, deferred=${!!claimsResult?.deferred}, externalAs=${isExternalAsToken}, chainedAs=${isChainedAsToken}`,
        );

        // Add session context to span for trace correlation
        const span = this.traceService.getSpan();
        span?.setAttributes({
            "session.id": session.id,
            "session.tenantId": session.tenantId,
            "oid4vci.credentialConfigurationId": credentialConfigurationId,
            "oid4vci.proofCount": proofCount,
            "oid4vci.proofType": proofType,
            "oid4vci.isExternalAs": isExternalAsToken,
            "oid4vci.isChainedAs": isChainedAsToken,
        });

        // Create session logging context
        const logContext: AuditLogContext = {
            sessionId: session.id,
            tenantId,
            flowType: "OID4VCI",
            stage: "credential_request",
        };

        this.auditLogger.logFlowStart(logContext, {
            credentialConfigurationId,
            proofCount,
            proofType,
            isExternalAs: isExternalAsToken,
            isChainedAs: isChainedAsToken,
        });
        const eventSubject = {
            tenantId,
            sessionId: session.id,
            reference: session.reference ?? null,
        };
        // A configuration that requires approval defers every credential;
        // the resolved claims wait as the dataset to approve.
        const approvalRule = claimsResult?.deferred
            ? null
            : await this.credentialsService.approvalFor(
                  tenantId,
                  credentialConfigurationId,
              );

        await this.events.record({
            ...eventSubject,
            type: "credential.requested",
            details: {
                credentialConfigurationId,
                proofType,
                proofCount,
                deferred: Boolean(claimsResult?.deferred || approvalRule),
            },
        });

        // The status entries of the credentials signed for this request:
        // released when the request fails before they are delivered, so the
        // wallet's retry leaves one entry per credential.
        const issuedStatusEntries: IssuedStatusEntry[] = [];
        try {
            // The dataset an approver reviews is checked against the
            // configuration first, as issuance would check it.
            const approvalClaims = approvalRule
                ? (claimsResult?.claims ??
                  (await this.credentialsService.defaultClaims(
                      tenantId,
                      credentialConfigurationId,
                  )))
                : undefined;
            if (approvalRule) {
                await this.credentialsService.validateClaimsForCredential(
                    credentialConfigurationId,
                    approvalClaims as Record<string, unknown>,
                    tenantId,
                );
                // Nobody should review data that can no longer be issued.
                assertSourceValidityOpen(claimsResult?.validUntil);
            }
            // Check if the webhook indicated deferred issuance
            // A deferred transaction holds one key: a batch request held
            // for review by the subject-binding check or for approval is
            // denied instead of reporting its valid proofs as invalid
            // (OID4VCI 1.0 8.3.1.2).
            if (
                (claimsResult?.heldForReview || approvalRule) &&
                (parsedProofs?.values.length ?? 0) > 1
            ) {
                throw new CredentialRequestException(
                    "credential_request_denied",
                    approvalRule
                        ? "The credential needs approval and can only be deferred for a single key proof"
                        : "The credential is held for review and can only be deferred for a single key proof",
                );
            }
            if (claimsResult?.deferred || approvalRule) {
                // Deliberately not routed through the credential error mapper
                // below; only authorization-server errors are translated.
                return this.deferredCredentialService
                    .createDeferredTransaction({
                        parsedCredentialRequest: {
                            proofs: parsedProofs,
                            credentialConfigurationId,
                        },
                        session,
                        tenantId,
                        interval: claimsResult?.deferred
                            ? claimsResult.interval
                            : undefined,
                        cause: deferralCause(claimsResult),
                        issuanceSetId,
                        keyAttestationsRequired,
                        revokeWithWalletUnit,
                        approval: approvalRule
                            ? {
                                  claims: approvalClaims as Record<
                                      string,
                                      unknown
                                  >,
                                  validUntil: claimsResult?.validUntil,
                                  approvalsRequired:
                                      approvalsRequired(approvalRule),
                              }
                            : undefined,
                    })
                    .then(
                        async (response) => {
                            await this.clearIssuanceError(
                                session,
                                credentialConfigurationId,
                            );
                            // A wallet that asked for an encrypted response
                            // gets the deferral encrypted as well, as it
                            // gets the credential (OID4VCI 1.0 Section 8.3).
                            const encryption =
                                parsedCredentialRequest.credentialResponseEncryption;
                            const transactionId = response.transaction_id;
                            if (!encryption || !transactionId) return response;
                            return issuer
                                .createCredentialResponse({
                                    transactionId,
                                    interval: response.interval,
                                    credentialRequest: parsedCredentialRequest,
                                    credentialResponseEncryption: encryption,
                                })
                                .catch(async () => {
                                    // The wallet never learns the
                                    // transaction: nobody should approve or
                                    // complete it. The parser checked alg
                                    // and enc but not the key itself, and
                                    // the only key used here is the
                                    // wallet's.
                                    await this.deferredCredentialService.abandonTransaction(
                                        tenantId,
                                        transactionId,
                                        EVENT_REASONS.deferralNotEncrypted,
                                    );
                                    const refused =
                                        new CredentialRequestException(
                                            "invalid_encryption_parameters",
                                            "The response cannot be encrypted to the jwk in credential_response_encryption",
                                        );
                                    await this.recordRejection(
                                        session,
                                        credentialConfigurationId,
                                        walletError(refused),
                                        refused,
                                    );
                                    throw refused;
                                });
                        },
                        async (cause: unknown) => {
                            const error = toHttpError(cause);
                            await this.recordRejection(
                                session,
                                credentialConfigurationId,
                                walletError(error),
                                error,
                            );
                            throw error;
                        },
                    );
            }

            // Validate and consume the nonces of the proofs; a request
            // without proofs has none.
            if (parsedProofs) {
                await this.nonceService.validateAndConsume(
                    parsedProofs.values,
                    parsedProofs.proofType,
                    tenantId,
                );
            }

            // Issue one credential per proven key, or one bound to no key
            const walletAttestationPolicy =
                resolveWalletAttestationPolicy(issuanceConfig);
            const credentials = await this.issueCredentialsFromProofs.execute({
                proofs: parsedProofs,
                session,
                credentialConfigurationId,
                claims: claimsResult?.claims,
                validUntil: claimsResult?.validUntil,
                issuanceSetId,
                batchSize: issuanceConfig.batchSize,
                trustLists: walletAttestationPolicy.walletProviderTrustLists,
                keyAttestationStatusCheckMode:
                    walletAttestationPolicy.walletAttestationStatusCheckMode,
                keyAttestationsRequired,
                revokeWithWalletUnit,
                issuedStatusEntries,
                onIssued: (credentialSize) =>
                    this.auditLogger.logCredentialIssuance(
                        logContext,
                        credentialConfigurationId,
                        {
                            credentialSize,
                            proofVerified: parsedProofs !== undefined,
                        },
                    ),
            });

            this.logger.debug(
                `[${tenantId}] OID4VCI credentials issued: sessionId=${session.id}, credentialConfigurationId=${credentialConfigurationId}, credentialCount=${credentials.length}`,
            );

            // Update session with notification
            const notificationId = v4();
            session.notifications.push({
                id: notificationId,
                credentialConfigurationId,
            });
            await this.sessionStore.updateForTenant(
                session.tenantId,
                session.id,
                {
                    notifications: session.notifications,
                },
            );
            // Only the first issuance moves the session on; a later request
            // must not reopen a completed or failed session.
            await this.changeSessionState.executeFrom(
                session,
                [SessionStatus.Active],
                SessionStatus.Fetched,
            );

            this.auditLogger.logFlowComplete(logContext, {
                credentialsIssued: credentials.length,
                notificationId,
            });
            // Built before delivery is recorded: a response that cannot be
            // built (or encrypted) releases the status entries instead.
            const response = await issuer.createCredentialResponse({
                credentials,
                credentialRequest: parsedCredentialRequest,
                cNonce: tokenPayload.nonce as string,
                notificationId,
                credentialResponseEncryption:
                    parsedCredentialRequest.credentialResponseEncryption,
            });
            await this.clearIssuanceError(session, credentialConfigurationId);
            await this.events.recordQuietly({
                ...eventSubject,
                type: "credential.delivered",
                details: {
                    credentialConfigurationId,
                    notificationId,
                    credentialDigests: credentials.map(({ credential }) =>
                        digestOf(credential),
                    ),
                },
            });
            return response;
        } catch (error) {
            await this.statusEntries.releaseUnissuedEntries(
                session,
                issuedStatusEntries,
            );
            try {
                this.mapToCredentialRequestException(error);
            } catch (mapped) {
                await this.recordRejection(
                    session,
                    credentialConfigurationId,
                    mapped,
                    error,
                );
                throw mapped;
            }
        }
    }

    /**
     * Store the notification in the session based on the notification id.
     * The session is resolved from the access token like at the credential
     * endpoint, and the notification id must have been issued in it. The
     * session's webhook endpoint gets the event best effort: a failed
     * delivery is logged and does not fail the request.
     * @throws CredentialNotificationNotFound when the token has no session or
     * the notification id was not issued in it.
     * @param req
     * @param body
     */
    @Span("oid4vci.handleNotification")
    async handleNotification(
        req: Oid4vciRequestContext,
        rawBody: unknown,
        tenantId: string,
    ) {
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);
        if (issuanceConfig.notificationEndpointEnabled === false) {
            throw new NotFoundException(
                "Notification endpoint is disabled for this issuance config",
            );
        }

        const issuerMetadata = await this.issuerMetadata(
            tenantId,
            this.sdk.issuer(tenantId),
        );
        const tokenPayload = await this.accessTokens.verify(
            req,
            tenantId,
            issuerMetadata,
            issuanceConfig.dPopRequired,
        );

        // After the token: a caller without one learns nothing about the
        // request (OID4VCI 1.0 Section 11.3).
        const parsed = NotificationRequestSchema.safeParse(rawBody);
        if (!parsed.success) {
            throw new InvalidCredentialNotificationRequest(
                parsed.error.issues
                    .map(
                        (issue) =>
                            `${issue.path.join(".") || "body"}: ${issue.message}`,
                    )
                    .join("; "),
            );
        }
        const body = parsed.data;

        let session: SessionData;
        try {
            session = await this.tokenSessions.resolveSession(
                tenantId,
                tokenPayload,
            );
        } catch (error) {
            // Reported like an unknown notification_id so that sessions of
            // other tokens cannot be probed.
            if (
                error instanceof CredentialSessionAuthorizationDenied ||
                error instanceof SessionNotFound
            ) {
                this.logger.warn(
                    `[${tenantId}] OID4VCI notification rejected: ${error.message}`,
                );
                throw new CredentialNotificationNotFound(body.notification_id);
            }
            throw error;
        }

        // Add session context to span for trace correlation
        const span = this.traceService.getSpan();
        span?.setAttributes({
            "session.id": session.id,
            "session.tenantId": session.tenantId,
            "oid4vci.notificationId": body.notification_id,
            "oid4vci.event": body.event ?? "",
        });

        // Create session logging context
        const logContext: AuditLogContext = {
            sessionId: session.id,
            tenantId,
            flowType: "OID4VCI",
            stage: "notification",
        };

        const outcome = await this.handleCredentialNotification
            .execute(
                session,
                body.notification_id,
                body.event,
                body.event_description,
            )
            .catch((error: unknown) => {
                this.auditLogger.logError(
                    logContext,
                    error as Error,
                    "Failed to handle notification",
                    {
                        notificationId: body.notification_id,
                    },
                    { refused: isRefusal(error) },
                );
                throw error;
            });
        await this.events.recordQuietly({
            tenantId,
            sessionId: session.id,
            reference: session.reference ?? null,
            type: "notification.received",
            details: {
                notificationId: body.notification_id,
                event: body.event,
            },
        });
        // The event is recorded and the status changed; like presentation
        // results, a failed webhook delivery does not fail the request.
        if (outcome.publicationFailed) {
            const error = outcome.publicationError as Error;
            this.logger.warn(
                `[${tenantId}] OID4VCI notification webhook delivery failed: sessionId=${session.id}, notificationId=${body.notification_id}, error=${error?.message ?? "unknown"}`,
            );
            this.auditLogger.logError(
                logContext,
                error,
                "Failed to deliver the notification webhook",
                {
                    notificationId: body.notification_id,
                },
            );
        }
    }

    /**
     * Log why a credential request could not be decrypted on the issuer's
     * side. The error response carries no detail, and the exception filter
     * does not log the cause.
     */
    private logRequestDecryptionFailure(tenantId: string, error: unknown) {
        this.logger.error(
            `[${tenantId}] Could not decrypt a credential request: ${error instanceof Error ? error.message : String(error)}`,
            error instanceof Error ? error.stack : undefined,
        );
    }

    /**
     * Handle deferred credential request (OpenID4VCI 1.0 Section 9).
     * Called when wallet polls with transaction_id. The request is parsed by
     * the library with the encryption rules of the credential endpoint, and
     * the response is encrypted when the request asks for it.
     * @param req The request
     * @param tenantId The tenant ID
     * @returns The credential response, or the pending transaction
     */
    @Span("oid4vci.getDeferredCredential")
    async getDeferredCredential(
        req: Oid4vciRequestContext,
        tenantId: string,
    ): Promise<DeferredCredentialResult> {
        const issuer = this.sdk.issuer(tenantId);
        const issuerMetadata = await this.issuerMetadata(tenantId, issuer);
        const zipValuesSupported =
            issuerMetadata.credentialIssuer.credential_response_encryption
                ?.zip_values_supported;
        const requestEncValues =
            issuerMetadata.credentialIssuer.credential_request_encryption
                ?.enc_values_supported ?? [];

        // Unlike the credential endpoint, nothing has to be checked before
        // parsing, so the library verifies the JWE header against the
        // advertised key first and only then asks to decrypt. A JWE that does
        // not decrypt is the wallet's error, not a server failure.
        const parsingIssuer = this.sdk.issuer(
            tenantId,
            undefined,
            async (jwe, options) => {
                if (!options?.jwk) return { decrypted: false };
                let request: unknown;
                try {
                    request = await this.encryptionService.decryptJweToJson(
                        jwe,
                        tenantId,
                        { contentEncryptionAlgorithms: requestEncValues },
                    );
                } catch (error) {
                    switch (requestDecryptionFailure(error)) {
                        // Hand the library a payload it refuses as an
                        // invalid credential request.
                        case "not-json":
                            return {
                                decrypted: true,
                                decryptionJwk: options.jwk,
                                payload: "",
                            };
                        case "wallet":
                            return { decrypted: false };
                        // The library reports it as a server error.
                        case "server":
                            this.logRequestDecryptionFailure(tenantId, error);
                            throw error;
                    }
                }
                return {
                    decrypted: true,
                    decryptionJwk: options.jwk,
                    payload: JSON.stringify(
                        isPlainObject(request)
                            ? dropUnsupportedCredentialResponseCompression(
                                  request,
                                  zipValuesSupported,
                              )
                            : request,
                    ),
                };
            },
        );

        let deferredCredentialRequest: DeferredCredentialRequest;
        try {
            ({ deferredCredentialRequest } =
                await parsingIssuer.parseDeferredCredentialRequest({
                    issuerMetadata,
                    contentType:
                        typeof req.body === "string"
                            ? "application/jwt"
                            : "application/json",
                    deferredCredentialRequest: req.body,
                }));
        } catch (err) {
            if (
                err instanceof Oauth2ServerErrorResponseError &&
                (err.errorResponse.error === "invalid_encryption_parameters" ||
                    err.errorResponse.error === "invalid_credential_request")
            ) {
                throw new CredentialRequestException(
                    err.errorResponse.error,
                    err.errorResponse.error_description,
                );
            }
            throw err;
        }

        // Add context to span for trace correlation
        const span = this.traceService.getSpan();
        span?.setAttributes({
            "oid4vci.transactionId": deferredCredentialRequest.transaction_id,
            "session.tenantId": tenantId,
        });

        return this.deferredCredentialService.getDeferredCredential(
            req,
            deferredCredentialRequest.transaction_id,
            tenantId,
            issuerMetadata,
            async (content) => {
                // Section 9.2: the response is encrypted when the request asks
                // for it, whether it carries the credential or the pending
                // transaction.
                const credentialResponseEncryption =
                    deferredCredentialRequest.credential_response_encryption;
                try {
                    const payload =
                        content.kind === "ready"
                            ? {
                                  credentials: [
                                      { credential: content.credential },
                                  ],
                              }
                            : {
                                  transactionId: content.transactionId,
                                  interval: content.interval,
                              };
                    const response =
                        await issuer.createDeferredCredentialResponse({
                            ...payload,
                            credentialResponseEncryption,
                        });
                    return { ...response, pending: content.kind === "pending" };
                } catch (error) {
                    // The parser checked alg and enc but not the key itself;
                    // the only key used here is the wallet's.
                    if (credentialResponseEncryption) {
                        throw new CredentialRequestException(
                            "invalid_encryption_parameters",
                            "The response cannot be encrypted to the jwk in credential_response_encryption",
                        );
                    }
                    throw error;
                }
            },
        );
    }
}

/**
 * The deferred credential response, with its JWE when it is encrypted.
 * `pending` is true when it carries a pending transaction instead of the
 * credential, which Section 9.2 answers with HTTP 202.
 */
export type DeferredCredentialResult = Awaited<
    ReturnType<Openid4vciIssuer["createDeferredCredentialResponse"]>
> & { pending: boolean };

/**
 * A failure to decrypt a credential request that is not the wallet's (key
 * lookup or import, KMS failure), reported as the library reports it at the
 * deferred credential endpoint.
 */
function requestDecryptionServerError(
    cause: unknown,
): Oauth2ServerErrorResponseError {
    return new Oauth2ServerErrorResponseError(
        {
            error: Oauth2ErrorCodes.ServerError,
            error_description: "Unable to decrypt credential request",
        },
        {
            status: 500,
            cause,
            internalMessage: "Error decoding encrypted credential request",
        },
    );
}

/**
 * Why `decryptJweToJson` failed for a credential or deferred credential
 * request: `not-json` when it decrypted to something that is not JSON;
 * `wallet` for a JWE the tenant key cannot decrypt, or with an alg or enc the
 * issuer did not advertise; `server` for anything else (key lookup or import,
 * KMS failure).
 */
function requestDecryptionFailure(
    error: unknown,
): "not-json" | "wallet" | "server" {
    if (error instanceof SyntaxError) return "not-json";
    if (
        error instanceof joseErrors.JOSEAlgNotAllowed ||
        error instanceof joseErrors.JWEDecryptionFailed ||
        error instanceof joseErrors.JWEInvalid ||
        error instanceof joseErrors.JOSENotSupported
    ) {
        return "wallet";
    }
    return "server";
}

/** True for a JSON object (not an array or null). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Authorization-server configuration and discovery problems are client errors. */
function toHttpError(error: unknown): unknown {
    return error instanceof AuthorizationServerError
        ? new BadRequestException(error.message)
        : error;
}

/**
 * What the wallet receives for an error that does not pass the credential
 * error mapper: the credential endpoint answers any error without an OID4VCI
 * code of its own as `invalid_credential_request`.
 */
function walletError(error: unknown): unknown {
    if (
        error instanceof CredentialRequestException ||
        error instanceof CredentialIssuerServerError
    )
        return error;
    return new CredentialRequestException(
        "invalid_credential_request",
        error instanceof Error ? error.message : String(error),
    );
}

/**
 * A rejected wallet request for the event register (`reason`, a fixed text)
 * and for the session (`message`, the description the wallet receives), with
 * the error code of both. The description is kept only when the error is one
 * the issuer raises on purpose (an HTTP or OID4VCI error, or a domain error
 * with a reviewed message); any other error, such as one from a database
 * driver or SDK, is recorded as "Internal error", since its message may
 * describe internals.
 */
function rejectionOf(
    mapped: unknown,
    original: unknown,
): {
    reason: EventReason;
    message: string;
    details: { error: string };
} {
    const internal = (error: string) => ({
        reason: EVENT_REASONS.internalError,
        message: EVENT_REASONS.internalError,
        details: { error },
    });
    if (!(mapped instanceof HttpException)) return internal("server_error");
    const response = mapped.getResponse();
    const body =
        typeof response === "object" && response !== null
            ? (response as { error?: unknown; error_description?: unknown })
            : {};
    const error =
        typeof body.error === "string"
            ? body.error
            : `http_${mapped.getStatus()}`;
    if (!EXPECTED_ERRORS.some((type) => original instanceof type))
        return internal(error);
    const description =
        typeof body.error_description === "string"
            ? body.error_description
            : undefined;
    return {
        reason: rejectionReason(error),
        message: description ?? error,
        details: { error },
    };
}

/**
 * Whether the issuer refused the request on purpose. Anything else counts as a
 * failure of the issuer, its configuration or its claim source, although the
 * wallet gets a 4xx for most of them.
 */
function isRefusal(error: unknown): boolean {
    if (error instanceof CredentialRequestException)
        return !(
            error.cause instanceof CredentialClaimsResolutionError ||
            error.cause instanceof CredentialClaimsSourceFailed
        );
    return (
        error instanceof InvalidCredentialProof ||
        error instanceof CredentialLifetimeExhausted ||
        error instanceof WalletUnitUnknown ||
        error instanceof CredentialNotificationNotFound
    );
}

/** Errors whose message the wallet is meant to receive. */
const EXPECTED_ERRORS: (abstract new (...args: never[]) => Error)[] = [
    HttpException,
    InvalidClaimsException,
    InvalidCredentialClaims,
    UnsupportedClaimPattern,
    InvalidCredentialProof,
    CredentialLifetimeExhausted,
    WalletUnitUnknown,
    CredentialOutlivesSigningCertificate,
    CredentialSigningFailed,
];

/** What the wallet receives when the signing of its credential failed. */
const CREDENTIAL_SIGNING_FAILED_DESCRIPTION =
    "The credential could not be signed. Request a new nonce and send the request again.";
