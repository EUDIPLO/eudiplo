import { Inject, Injectable } from "@nestjs/common";
import type {
    DeferredCredentialResponse,
    IssuerMetadataResult,
} from "@openid4vc/openid4vci";
import type { Jwk } from "@owf/jose";
import { Span, TraceService } from "nestjs-otel";
import { v4 } from "uuid";
import { digestOf } from "../../../event-register/domain/digest.js";
import type { EventReason } from "../../../event-register/domain/event-reasons.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
} from "../../../event-register/ports/event-recorder.js";
import type { SessionData as Session } from "../../../session/domain/session-data.js";
import {
    assertMaintenancePeriodOpen,
    CredentialLifetimeExhausted,
    maintenancePeriodEnd,
} from "../../configuration/credentials/domain/maintenance-period.js";
import {
    assertWalletUnitKnown,
    WalletUnitUnknown,
} from "../../configuration/credentials/domain/wallet-unit-revocation-policy.js";
import { IssuanceService } from "../../configuration/issuance/issuance.service.js";
import type { WalletUnitReference } from "../../status-list/domain/wallet-unit-reference.js";
import {
    CorrelateCredentialTokenSession,
    CredentialSessionAuthorizationDenied,
} from "./application/correlate-credential-token-session.js";
import { FailDeferredCredential } from "./application/fail-deferred-credential.js";
import {
    CredentialAuthorizationError,
    ResolveAuthorizedCredentialConfiguration,
} from "./application/resolve-authorized-credential-configuration.js";
import type { ResolvedCredentialProofs } from "./application/resolve-credential-proofs.js";
import { ResolveDeferredCredentialRetrieval } from "./application/resolve-deferred-credential-retrieval.js";
import {
    CredentialNonceValidationError,
    ValidateAndConsumeCredentialNonces,
} from "./application/validate-and-consume-credential-nonces.js";
import { resolveWalletAttestationPolicy } from "./authorization/domain/wallet-attestation-policy.js";
import { CredentialAccessTokenVerifier } from "./credential-access-token.verifier.js";
import { InvalidCredentialProof } from "./domain/credential-proof-errors.js";
import { datasetDigest } from "./domain/deferred-approval.js";
import { deferredChecks } from "./domain/deferred-checks.js";
import type { DeferredResponseContent } from "./domain/deferred-response-content.js";
import type { DeferralCause } from "./domain/deferred-transaction-event.js";
import { DeferredTransactionStatus } from "./domain/deferred-transaction-status.js";
import {
    assertKeyAttestationRequirements,
    type KeyAttestationRequirements,
} from "./domain/key-attestation-requirements.js";
import {
    CredentialRequestException,
    DeferredCredentialException,
} from "./exceptions/index.js";
import {
    CREDENTIAL_NONCE_REPOSITORY,
    type CredentialNonceRepository,
} from "./ports/credential-nonce.repository.js";
import {
    CREDENTIAL_PROOF_VERIFIER,
    type CredentialProofVerifier,
} from "./ports/credential-proof-verifier.js";
import {
    DEFERRED_TRANSACTION_REPOSITORY,
    type DeferredTransactionRepository,
} from "./ports/deferred-transaction.repository.js";
import {
    DEFERRED_TRANSACTION_EVENTS,
    type DeferredTransactionEvents,
} from "./ports/deferred-transaction-events.js";
import type { Oid4vciRequestContext } from "./request-context.js";

/** Lifetime of a deferred transaction. */
const DEFERRED_TRANSACTION_TTL_HOURS = 24;

/**
 * Parameters for creating a deferred credential transaction.
 */
export interface CreateDeferredTransactionParams {
    /** The parsed credential request */
    parsedCredentialRequest: {
        /**
         * The key proofs of the request; undefined for a configuration that
         * needs no key proof, whose credential is bound to no key.
         */
        proofs?: ResolvedCredentialProofs;
        credentialConfigurationId: string;
    };
    /** The session */
    session: Session;
    /** The tenant ID */
    tenantId: string;
    /** The interval for wallet polling (in seconds) */
    interval?: number;
    /** Why issuance is deferred; reported with `deferred.pending`. */
    cause: DeferralCause;
    /** Opaque access-token fingerprint for active-credential batch grouping */
    issuanceSetId?: string;
    /** Key attestation requirements of the requested credential configuration */
    keyAttestationsRequired?: KeyAttestationRequirements;
    /** Whether the credential follows its wallet unit and its maintenance period */
    revokeWithWalletUnit?: boolean;
    /**
     * Deferred for approval: the dataset to issue once approved and the
     * number of approvals it needs. Without it, the transaction waits for
     * claims from `complete`.
     */
    approval?: {
        claims: Record<string, unknown>;
        /** End of validity the source of the claims gave, if any. */
        validUntil?: Date;
        approvalsRequired: number;
    };
}

/**
 * Wallet-facing part of deferred issuance (OID4VCI Section 9): creating a
 * transaction when claims are deferred, and serving the deferred credential
 * endpoint. Completing or failing a transaction is done by the
 * `CompleteDeferredCredential` and `FailDeferredCredential` use cases.
 */
@Injectable()
export class DeferredCredentialService {
    constructor(
        private readonly issuanceService: IssuanceService,
        private readonly traceService: TraceService,
        private readonly accessTokens: CredentialAccessTokenVerifier,
        @Inject(CREDENTIAL_NONCE_REPOSITORY)
        private readonly nonceRepository: CredentialNonceRepository,
        @Inject(CREDENTIAL_PROOF_VERIFIER)
        private readonly proofVerifier: CredentialProofVerifier,
        @Inject(DEFERRED_TRANSACTION_REPOSITORY)
        private readonly transactions: DeferredTransactionRepository,
        private readonly resolveDeferredCredentialRetrieval: ResolveDeferredCredentialRetrieval,
        private readonly resolveAuthorizedCredentialConfiguration: ResolveAuthorizedCredentialConfiguration,
        private readonly tokenSessions: CorrelateCredentialTokenSession,
        @Inject(EVENT_RECORDER) private readonly events: EventRecorder,
        @Inject(DEFERRED_TRANSACTION_EVENTS)
        private readonly transactionEvents: DeferredTransactionEvents,
    ) {}

    /**
     * Ends a transaction whose ID never reached the wallet, so that it is
     * neither approved nor completed for nobody. Recorded and published as
     * any other failed transaction.
     */
    async abandonTransaction(
        tenantId: string,
        transactionId: string,
        reason: EventReason,
    ): Promise<void> {
        await new FailDeferredCredential(
            this.transactions,
            this.events,
            this.transactionEvents,
        ).execute({ tenantId, transactionId, reason });
    }

    /**
     * Create a deferred credential transaction.
     * Called when the claims provider indicates that issuance should be deferred.
     * Consumes the proof nonce, verifies the single key proof and stores the
     * holder key for later issuance. A configuration that needs no key proof
     * stores no holder key.
     *
     * @returns A deferred credential response with transaction_id and interval
     */
    @Span("oid4vci.createDeferredTransaction")
    async createDeferredTransaction(
        params: CreateDeferredTransactionParams,
    ): Promise<DeferredCredentialResponse> {
        const {
            parsedCredentialRequest,
            session,
            tenantId,
            interval = 5,
            issuanceSetId,
            keyAttestationsRequired,
            revokeWithWalletUnit,
            approval,
            cause,
        } = params;

        this.traceService.getSpan()?.setAttributes({
            "session.id": session.id,
            "session.tenantId": tenantId,
            "oid4vci.credentialConfigurationId":
                parsedCredentialRequest.credentialConfigurationId,
            "oid4vci.interval": interval,
        });

        // Without proofs, the credential is bound to no key, and only the
        // wallet attestation names its wallet unit.
        if (!parsedCredentialRequest.proofs) {
            this.assertRevocable(undefined, undefined, {
                revokeWithWalletUnit,
                session,
            });
        }
        const { holderCnf, walletUnit, keyAttested } =
            parsedCredentialRequest.proofs
                ? await this.verifyDeferredProof(
                      tenantId,
                      parsedCredentialRequest.proofs,
                      keyAttestationsRequired,
                      { revokeWithWalletUnit, session },
                  )
                : { holderCnf: null, walletUnit: null, keyAttested: false };

        const transactionId = v4();
        const expiresAt = new Date();
        expiresAt.setHours(
            expiresAt.getHours() + DEFERRED_TRANSACTION_TTL_HOURS,
        );

        const checks = deferredChecks({
            holderKeyProven: holderCnf !== null,
            keyAttestationVerified: keyAttested,
            walletAttestationAccepted: !!session.client_key_jkt,
            presentedCredentials: session.credentials?.length ?? 0,
        });
        const credentialConfigurationId =
            parsedCredentialRequest.credentialConfigurationId;
        await this.transactions.create({
            transactionId,
            tenantId,
            checks,
            ...(approval
                ? {
                      claims: approval.claims,
                      claimsValidUntil: approval.validUntil ?? null,
                      approvalsRequired: approval.approvalsRequired,
                      datasetDigest: datasetDigest({
                          credentialConfigurationId,
                          claims: approval.claims,
                          validUntil: approval.validUntil,
                          holderCnf: holderCnf as Record<
                              string,
                              unknown
                          > | null,
                      }),
                      approvals: [],
                  }
                : {}),
            sessionId: session.id,
            credentialConfigurationId:
                parsedCredentialRequest.credentialConfigurationId,
            issuanceSetId,
            holderCnf: holderCnf as Record<string, unknown> | null,
            walletUnit,
            status: DeferredTransactionStatus.Pending,
            interval,
            expiresAt,
        });
        await this.events.recordQuietly({
            tenantId,
            sessionId: session.id,
            reference: session.reference ?? null,
            type: "deferred.pending",
            details: {
                transactionId,
                credentialConfigurationId:
                    parsedCredentialRequest.credentialConfigurationId,
            },
        });
        await this.transactionEvents.publish({
            tenantId,
            sessionId: session.id,
            transactionId,
            credentialConfigurationId,
            change: "pending",
            changedAt: new Date(),
            cause,
            interval,
            expiresAt,
        });

        return {
            transaction_id: transactionId,
            interval,
        };
    }

    /**
     * Consumes the proof nonce and verifies the single key proof of a
     * deferred request; returns the proven key and its wallet unit.
     */
    private async verifyDeferredProof(
        tenantId: string,
        proofs: ResolvedCredentialProofs,
        keyAttestationsRequired: KeyAttestationRequirements | undefined,
        maintenance: Pick<
            CreateDeferredTransactionParams,
            "revokeWithWalletUnit" | "session"
        >,
    ): Promise<{
        holderCnf: Jwk;
        walletUnit: WalletUnitReference | null;
        /** The proof carried a verified key attestation. */
        keyAttested: boolean;
    }> {
        if (proofs.values.length !== 1) {
            throw new CredentialRequestException(
                "invalid_proof",
                "Deferred issuance requires exactly one key proof",
            );
        }

        const proof = proofs.values[0];
        if (!proof) {
            throw new CredentialRequestException(
                "invalid_proof",
                "No key proof was provided for deferred issuance",
            );
        }

        // The nonce is checked by the rule of a credential issued at once:
        // it must be one of this issuer, not expired, and is used up here.
        // A refused nonce is not written to the session log on this path.
        try {
            await new ValidateAndConsumeCredentialNonces(
                this.nonceRepository,
            ).execute([proof], proofs.proofType, tenantId);
        } catch (error) {
            if (error instanceof CredentialNonceValidationError)
                throw new CredentialRequestException(error.code, error.message);
            throw error;
        }

        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);
        const walletAttestationPolicy =
            resolveWalletAttestationPolicy(issuanceConfig);
        const verifier = await this.proofVerifier.prepare(
            tenantId,
            walletAttestationPolicy.walletProviderTrustLists,
            walletAttestationPolicy.walletAttestationStatusCheckMode,
        );
        const verified = await verifier
            .verify(proof, proofs.proofType)
            .catch((error: unknown) => {
                // A key attestation whose status rejects it.
                if (error instanceof InvalidCredentialProof) {
                    throw new CredentialRequestException(
                        "invalid_proof",
                        error.message,
                    );
                }
                throw error;
            });
        const holderKeys = verified.holderKeys;
        if (proofs.proofType === "attestation") {
            if (!Array.isArray(holderKeys) || holderKeys.length === 0) {
                throw new CredentialRequestException(
                    "invalid_proof",
                    "Attestation proof does not contain any attested keys",
                );
            }
            if (holderKeys.length !== 1) {
                throw new CredentialRequestException(
                    "invalid_proof",
                    "Deferred issuance supports exactly one attested key",
                );
            }
        }
        this.assertProofAllowsIssuance(
            verified,
            keyAttestationsRequired,
            maintenance,
        );
        return {
            holderCnf: holderKeys[0] as Jwk,
            walletUnit: verified.keyAttestation?.walletUnit ?? null,
            keyAttested: !!verified.keyAttestation,
        };
    }

    /**
     * Checks the verified proof against the key attestation requirements
     * and the status maintenance period, as protocol errors.
     */
    private assertProofAllowsIssuance(
        verified: Parameters<typeof assertKeyAttestationRequirements>[1],
        keyAttestationsRequired: KeyAttestationRequirements | undefined,
        maintenance: Pick<
            CreateDeferredTransactionParams,
            "revokeWithWalletUnit" | "session"
        >,
    ): void {
        try {
            assertKeyAttestationRequirements(keyAttestationsRequired, verified);
        } catch (error) {
            if (error instanceof InvalidCredentialProof) {
                throw new CredentialRequestException(
                    "invalid_proof",
                    error.message,
                );
            }
            throw error;
        }
        this.assertRevocable(
            keyAttestationsRequired,
            verified.keyAttestation?.walletUnit,
            maintenance,
        );
    }

    /**
     * Refuses now rather than when the transaction is completed: a
     * credential that follows its wallet unit needs an attestation to
     * follow, and a maintenance period that has ended leaves it no validity.
     */
    private assertRevocable(
        keyAttestationsRequired: KeyAttestationRequirements | undefined,
        walletUnit: WalletUnitReference | undefined,
        {
            revokeWithWalletUnit,
            session,
        }: Pick<
            CreateDeferredTransactionParams,
            "revokeWithWalletUnit" | "session"
        >,
    ): void {
        try {
            assertWalletUnitKnown(
                { revokeWithWalletUnit, keyAttestationsRequired },
                walletUnit,
                session.walletInstanceStatus,
            );
            const bound = maintenancePeriodEnd(
                revokeWithWalletUnit,
                walletUnit,
                session.walletInstanceStatus,
            );
            if (bound) assertMaintenancePeriodOpen(bound);
        } catch (error) {
            if (
                error instanceof CredentialLifetimeExhausted ||
                error instanceof WalletUnitUnknown
            ) {
                throw new CredentialRequestException(
                    "credential_request_denied",
                    error.message,
                );
            }
            throw error;
        }
    }

    /**
     * Handle deferred credential request (OpenID4VCI 1.0 Section 9).
     * Called when wallet polls with transaction_id.
     *
     * @param buildResponse Builds the HTTP response, for example an encrypted
     * one, from the issued credential or, while the transaction is pending,
     * from its `transaction_id` and `interval` (Section 9.2). For a credential
     * it runs before the transaction is marked retrieved, so a failure leaves
     * the credential retrievable.
     * @returns The built response; throws `invalid_transaction_id` for an
     * unknown, foreign, expired or used transaction and
     * `credential_request_denied` for a failed one (Section 9.3)
     */
    @Span("oid4vci.getDeferredCredentialInternal")
    async getDeferredCredential<T>(
        req: Oid4vciRequestContext,
        transactionId: string,
        tenantId: string,
        issuerMetadata: IssuerMetadataResult,
        buildResponse: (content: DeferredResponseContent) => Promise<T>,
    ): Promise<T> {
        const issuanceConfig =
            await this.issuanceService.getIssuanceConfiguration(tenantId);
        const tokenPayload = await this.accessTokens.verify(
            req,
            tenantId,
            issuerMetadata,
            issuanceConfig.dPopRequired,
        );

        const transaction = await this.transactions.find(
            tenantId,
            transactionId,
        );
        // The token must belong to the session that created the transaction.
        // A mismatch is reported like an unknown id so that transaction ids
        // of other sessions cannot be probed.
        if (
            !transaction ||
            !(await this.tokenSessions.belongsToSession(
                tenantId,
                tokenPayload,
                transaction.sessionId,
            ))
        ) {
            throw new DeferredCredentialException(
                "invalid_transaction_id",
                "The transaction_id is invalid or has expired",
            );
        }

        // As at the credential endpoint: a configuration bound to other
        // authorization servers since the transaction began is not issued.
        try {
            await this.tokenSessions.assertServerAuthorizes(
                tenantId,
                await this.tokenSessions.execute(tenantId, tokenPayload),
                transaction.credentialConfigurationId,
            );
        } catch (error) {
            if (error instanceof CredentialSessionAuthorizationDenied) {
                throw new CredentialRequestException(
                    "credential_request_denied",
                    error.message,
                );
            }
            throw error;
        }

        // OID4VCI Section 6: when the token carries `authorization_details`,
        // the deferred credential's configuration must be one of them.
        try {
            this.resolveAuthorizedCredentialConfiguration.execute({
                credentialConfigurationId:
                    transaction.credentialConfigurationId,
                authorizationDetails: tokenPayload.authorization_details,
            });
        } catch (error) {
            if (error instanceof CredentialAuthorizationError) {
                throw new CredentialRequestException(error.code, error.message);
            }
            throw error;
        }

        this.traceService.getSpan()?.setAttributes({
            "session.id": transaction.sessionId,
            "session.tenantId": tenantId,
            "oid4vci.transactionId": transaction.transactionId,
            "oid4vci.status": transaction.status,
            "oid4vci.credentialConfigurationId":
                transaction.credentialConfigurationId,
        });

        const retrieval = this.resolveDeferredCredentialRetrieval.execute({
            status: transaction.status,
            interval: transaction.interval,
            expiresAt: transaction.expiresAt,
            credential: transaction.credential,
            errorMessage: transaction.errorMessage,
        });

        switch (retrieval.kind) {
            case "expire":
                await this.transactions.markExpired(tenantId, transactionId);
                throw new DeferredCredentialException(
                    "invalid_transaction_id",
                    "The transaction has expired",
                );
            case "pending":
                return buildResponse({
                    kind: "pending",
                    transactionId: transaction.transactionId,
                    interval: retrieval.interval,
                });
            case "rejected":
            case "failed":
                // Section 9.3: the issuer can no longer issue the credential,
                // because it failed or an approver rejected the request.
                throw new DeferredCredentialException(
                    "credential_request_denied",
                    retrieval.message,
                );
            case "expired":
            case "retrieved":
            case "unavailable":
                throw new DeferredCredentialException(
                    "invalid_transaction_id",
                    retrieval.message,
                );
            case "ready": {
                const response = await buildResponse({
                    kind: "ready",
                    credential: retrieval.credential,
                });
                if (
                    !(await this.transactions.markRetrieved(
                        tenantId,
                        transactionId,
                    ))
                ) {
                    throw new DeferredCredentialException(
                        "invalid_transaction_id",
                        "The credential has already been retrieved",
                    );
                }
                await this.events.recordQuietly({
                    tenantId,
                    sessionId: transaction.sessionId,
                    type: "deferred.delivered",
                    details: {
                        transactionId,
                        credentialConfigurationId:
                            transaction.credentialConfigurationId,
                        credentialDigests: [digestOf(retrieval.credential)],
                    },
                });
                await this.transactionEvents.publish({
                    tenantId,
                    sessionId: transaction.sessionId,
                    transactionId,
                    credentialConfigurationId:
                        transaction.credentialConfigurationId,
                    change: "delivered",
                    changedAt: new Date(),
                });
                return response;
            }
        }
    }
}
