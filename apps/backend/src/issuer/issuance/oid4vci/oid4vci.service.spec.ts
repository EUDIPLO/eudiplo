import { UnsupportedClaimPattern } from "@eudiplo/config-format/claim-patterns.js";
import {
    BadRequestException,
    ConflictException,
    HttpException,
    NotFoundException,
} from "@nestjs/common";
import { Oauth2ServerErrorResponseError } from "@openid4vc/oauth2";
import { errors as joseErrors } from "jose";
import { describe, expect, it, vi } from "vitest";
import { NO_EVENTS } from "../../../event-register/ports/event-recorder.js";
import { ExternalSessionBindingError } from "../../../session/application/resolve-external-authorization-session.js";
import { SessionNotFound } from "../../../session/application/session-errors.js";
import { MissingIssuancePolicy } from "../../configuration/credentials/application/issue-credential.js";
import {
    CredentialClaimsResolutionError,
    CredentialClaimsSourceFailed,
} from "../../configuration/credentials/domain/credential-claims.js";
import { CredentialSigningFailed } from "../../configuration/credentials/domain/credential-signing-failed.js";
import { CredentialLifetimeExhausted } from "../../configuration/credentials/domain/maintenance-period.js";
import { CredentialOutlivesSigningCertificate } from "../../configuration/credentials/domain/signing-certificate-coverage.js";
import { WalletUnitUnknown } from "../../configuration/credentials/domain/wallet-unit-revocation-policy.js";
import { InvalidClaimsException } from "../../configuration/credentials/exceptions/invalid-claims.exception.js";
import {
    CorrelateCredentialTokenSession,
    CredentialSessionAuthorizationDenied,
} from "./application/correlate-credential-token-session.js";
import { HandleCredentialNotification } from "./application/handle-credential-notification.js";
import {
    CredentialNotificationNotFound,
    RecordCredentialNotification,
} from "./application/record-credential-notification.js";
import {
    CredentialAuthorizationError,
    ResolveAuthorizedCredentialConfiguration,
} from "./application/resolve-authorized-credential-configuration.js";
import { ResolveCredentialProofs } from "./application/resolve-credential-proofs.js";
import {
    AuthorizationServerMetadataUnavailable,
    AuthorizationServerNotConfigured,
} from "./domain/authorization-server-errors.js";
import { InvalidCredentialOffer } from "./domain/credential-offer-errors.js";
import { InvalidCredentialProof } from "./domain/credential-proof-errors.js";
import type { DeferredResponseContent } from "./domain/deferred-response-content.js";
import {
    CredentialIssuerServerError,
    CredentialRequestException,
} from "./exceptions/index.js";
import { Oid4vciService } from "./oid4vci.service.js";
import { WebhookEndpointOfOtherSide } from "./ports/issuance-webhook-endpoints.js";
import type { Oid4vciRequestContext } from "./request-context.js";

const issuerMetadata = {
    authorizationServers: [],
    credentialIssuer: { credential_issuer: "https://issuer.example" },
};

function service(overrides: Record<string, unknown>): Oid4vciService {
    return Object.assign(
        Object.create(Oid4vciService.prototype) as Oid4vciService,
        {
            logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
            traceService: { getSpan: () => undefined },
            sdk: { issuer: vi.fn() },
            buildIssuerMetadata: {
                execute: vi.fn().mockResolvedValue(issuerMetadata),
            },
            issuancePolicies: {
                forConfiguration: vi.fn().mockResolvedValue(undefined),
            },
            events: NO_EVENTS,
            statusEntries: { releaseUnissuedEntries: vi.fn() },
            ...overrides,
        },
    );
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("expected a rejection");
}

function protocolError(error: unknown) {
    expect(error).toBeInstanceOf(CredentialRequestException);
    return (error as HttpException).getResponse();
}

describe("Oid4vciService credential request error mapping", () => {
    const request: Oid4vciRequestContext = {
        method: "POST",
        url: "/issuers/tenant/vci/credential",
        headers: { authorization: "DPoP access-token" },
        contentType: "application/json",
        body: { credential_configuration_id: "pid", proofs: {} },
    };

    const encryptedRequestMetadata = {
        ...issuerMetadata,
        credentialIssuer: {
            ...issuerMetadata.credentialIssuer,
            credential_request_encryption: {
                jwks: { keys: [{ kty: "EC", kid: "enc", alg: "ECDH-ES" }] },
                enc_values_supported: ["A128GCM", "A256GCM"],
                encryption_required: false,
            },
        },
    };

    /**
     * A compact JWE to the advertised key; `header` overrides its protected
     * header. Decryption itself is stubbed.
     */
    function encryptedJwe(header: Record<string, unknown> = {}): string {
        const protectedHeader = Buffer.from(
            JSON.stringify({
                alg: "ECDH-ES",
                enc: "A128GCM",
                kid: "enc",
                ...header,
            }),
        ).toString("base64url");
        return `${protectedHeader}..iv.ciphertext.tag`;
    }

    function encryptedRequest(
        header: Record<string, unknown> = {},
    ): Oid4vciRequestContext {
        return {
            ...request,
            contentType: "application/jwt",
            body: encryptedJwe(header),
        };
    }

    function setup(overrides: {
        resolveSession?: () => Promise<unknown>;
        issue?: (command: never) => Promise<unknown>;
        statusEntries?: unknown;
        authorizationDetails?: unknown;
        updateForTenant?: ReturnType<typeof vi.fn>;
        logFlowError?: ReturnType<typeof vi.fn>;
        executeFrom?: ReturnType<typeof vi.fn>;
        keyAttestationsRequired?: Record<string, string[]>;
        keyProofRequired?: boolean;
        validateAndConsume?: ReturnType<typeof vi.fn>;
        parseCredentialRequest?: (options: never) => unknown;
        onIssuer?: (decryptJwe: unknown) => void;
        metadata?: unknown;
        decryptJweToJson?: ReturnType<typeof vi.fn>;
        issuancePolicy?: unknown;
        deferred?: () => Promise<unknown>;
        events?: unknown;
        configuration?: unknown;
        offered?: string[];
    }) {
        const session = {
            id: "session",
            tenantId: "tenant",
            notifications: [],
            ...(overrides.offered
                ? { credentialConfigurationIds: overrides.offered }
                : {}),
        };
        const issuerStub = () => ({
            getKnownCredentialConfigurationsSupported: () => ({ pid: {} }),
            parseCredentialRequest:
                overrides.parseCredentialRequest ??
                (() => ({
                    proofs: { jwt: ["proof-jwt"] },
                    credentialConfigurationId: "pid",
                })),
            createCredentialResponse: () => ({ credentialResponse: {} }),
        });
        return service({
            changeSessionState: {
                executeFrom:
                    overrides.executeFrom ?? vi.fn().mockResolvedValue(true),
            },
            ...(overrides.metadata !== undefined && {
                buildIssuerMetadata: {
                    execute: vi.fn().mockResolvedValue(overrides.metadata),
                },
            }),
            encryptionService: {
                decryptJweToJson: overrides.decryptJweToJson ?? vi.fn(),
            },
            sdk: {
                issuer: (
                    _tenantId: string,
                    _sessionId?: string,
                    decryptJwe?: unknown,
                ) => {
                    overrides.onIssuer?.(decryptJwe);
                    return issuerStub();
                },
            },
            issuanceService: {
                getIssuanceConfiguration: vi.fn().mockResolvedValue({}),
            },
            resolveCredentialProofs: new ResolveCredentialProofs(),
            accessTokens: {
                verify: vi.fn().mockResolvedValue({
                    iss: "https://issuer.example",
                    sub: "session",
                    authorization_details: overrides.authorizationDetails,
                }),
            },
            subjectKeyService: {
                deriveIssuanceSetId: vi.fn().mockResolvedValue("set"),
            },
            resolveAuthorizedCredentialConfiguration:
                new ResolveAuthorizedCredentialConfiguration(),
            credentialsService: {
                getCredentialConfig: vi
                    .fn()
                    .mockResolvedValue(
                        overrides.configuration ?? { id: "pid" },
                    ),
                approvalFor: vi.fn().mockResolvedValue(null),
                getProofRequirementsForCredentialConfig: vi
                    .fn()
                    .mockResolvedValue({
                        keyProofRequired: overrides.keyProofRequired ?? true,
                        proofTypes: ["jwt"],
                        keyAttestationsRequired:
                            overrides.keyAttestationsRequired,
                    }),
            },
            resolveCredentialSession: {
                execute:
                    overrides.resolveSession ??
                    vi.fn().mockResolvedValue({
                        session,
                        claimsResult: { claims: {} },
                        isExternalAsToken: false,
                        isChainedAsToken: false,
                    }),
            },
            auditLogger: {
                logFlowStart: vi.fn(),
                logFlowError: overrides.logFlowError ?? vi.fn(),
                logFlowComplete: vi.fn(),
                logCredentialIssuance: vi.fn(),
            },
            nonceService: {
                validateAndConsume: overrides.validateAndConsume ?? vi.fn(),
            },
            issueCredentialsFromProofs: {
                execute:
                    overrides.issue ??
                    vi.fn().mockResolvedValue([{ credential: "credential" }]),
            },
            sessionStore: {
                updateForTenant: overrides.updateForTenant ?? vi.fn(),
            },
            deferredCredentialService: {
                createDeferredTransaction: overrides.deferred ?? vi.fn(),
            },
            issuancePolicies: {
                forConfiguration: vi
                    .fn()
                    .mockResolvedValue(overrides.issuancePolicy),
            },
            ...(overrides.events !== undefined && { events: overrides.events }),
            ...(overrides.statusEntries !== undefined && {
                statusEntries: overrides.statusEntries,
            }),
        });
    }

    function recorder() {
        return {
            record: vi.fn(async () => undefined),
            recordQuietly: vi.fn(async () => undefined),
            keyedDigest: vi.fn(async () => ""),
        };
    }

    it("records the request and the delivered credentials", async () => {
        const events = recorder();
        await setup({ events }).getCredential(request, "tenant");
        expect(events.record).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "credential.requested",
                sessionId: "session",
                details: expect.objectContaining({
                    credentialConfigurationId: "pid",
                    proofType: "jwt",
                    proofCount: 1,
                }),
            }),
        );
        expect(events.recordQuietly).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "credential.delivered",
                details: expect.objectContaining({
                    credentialDigests: [expect.stringMatching(/^sha-256:/)],
                }),
            }),
        );
    });

    it("records a refused request with the error the wallet receives", async () => {
        const events = recorder();
        await rejection(
            setup({
                events,
                issue: vi
                    .fn()
                    .mockRejectedValue(
                        new InvalidCredentialProof("Proof signature invalid"),
                    ),
            }).getCredential(request, "tenant"),
        );
        expect(events.recordQuietly).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "issuance.rejected",
                outcome: "failure",
                reason: "The key proof was refused",
                diagnosis: "Proof signature invalid",
                details: {
                    endpoint: "credential",
                    credentialConfigurationId: "pid",
                    error: "invalid_proof",
                },
            }),
        );
    });

    it.each([
        ["a bad proof", new InvalidCredentialProof("Bad proof"), true],
        [
            "a failed signature",
            new CredentialSigningFailed(new Error("KMS down")),
            false,
        ],
        [
            "claims off their schema",
            new InvalidClaimsException("claims"),
            false,
        ],
        ["an unexpected error", new Error("database down"), false],
        [
            "a missing signing key",
            new NotFoundException("Key chain not found"),
            false,
        ],
        [
            "an unmet request",
            new CredentialRequestException("invalid_nonce"),
            true,
        ],
        ["an ended validity", new CredentialLifetimeExhausted("source"), true],
        ["an unknown wallet unit", new WalletUnitUnknown(), true],
    ])("logs %s by who is at fault", async (_name, error, refused) => {
        const logFlowError = vi.fn();
        await rejection(
            setup({
                events: recorder(),
                logFlowError,
                issue: vi.fn().mockRejectedValue(error),
            }).getCredential(request, "tenant"),
        );
        expect(logFlowError.mock.lastCall?.[3]).toEqual({ refused });
    });

    it("logs the description of a refusal, which the register leaves out", async () => {
        const logFlowError = vi.fn();
        await rejection(
            setup({
                events: recorder(),
                logFlowError,
                validateAndConsume: vi
                    .fn()
                    .mockRejectedValue(
                        new CredentialRequestException(
                            "invalid_nonce",
                            "The nonce has expired",
                        ),
                    ),
            }).getCredential(request, "tenant"),
        );
        expect(logFlowError.mock.lastCall?.[1].message).toBe(
            "The nonce has expired",
        );
    });

    it("logs a failed claim source as a failure, not a refusal", async () => {
        const logFlowError = vi.fn();
        const session = { id: "session", tenantId: "tenant" };
        await rejection(
            setup({
                events: recorder(),
                logFlowError,
                resolveSession: vi.fn(
                    async (_t, _c, _p, onSession: (s: unknown) => void) => {
                        onSession(session);
                        throw new CredentialClaimsSourceFailed("HTTP 503");
                    },
                ) as never,
            }).getCredential(request, "tenant"),
        );
        expect(logFlowError.mock.lastCall?.[3]).toEqual({ refused: false });
    });

    describe("the session's last issuance error", () => {
        const session = {
            id: "session",
            tenantId: "tenant",
            reference: "order-1",
            notifications: [],
        };
        /** Finds the session, then fails to get its claims. */
        const failingClaims = (error: Error) =>
            vi.fn(
                async (
                    _tenant: string,
                    _configuration: string,
                    _token: unknown,
                    onSession: (found: unknown) => void,
                ) => {
                    onSession(session);
                    throw error;
                },
            ) as never;
        const failed = {
            credentialConfigurationId: "pid",
            error: "invalid_credential_request",
            message: "the webhook answered with HTTP 500",
            occurredAt: "2026-01-01T00:00:00.000Z",
        };

        it("is recorded when the claims cannot be fetched", async () => {
            const events = recorder();
            const updateForTenant = vi.fn();
            const error = await rejection(
                setup({
                    events,
                    updateForTenant,
                    resolveSession: failingClaims(
                        new CredentialClaimsSourceFailed(failed.message),
                    ),
                }).getCredential(request, "tenant"),
            );
            expect(protocolError(error)).toEqual({
                error: failed.error,
                error_description: failed.message,
            });
            expect(updateForTenant).toHaveBeenCalledWith("tenant", "session", {
                lastIssuanceError: {
                    ...failed,
                    occurredAt: expect.any(String),
                },
            });
            expect(events.recordQuietly).toHaveBeenCalledWith(
                expect.objectContaining({
                    type: "issuance.rejected",
                    sessionId: "session",
                    reference: "order-1",
                    reason: "The credential request was refused",
                    diagnosis: failed.message,
                }),
            );
        });

        it("names the configuration outside the offer of an external token", async () => {
            const events = recorder();
            const updateForTenant = vi.fn();
            const message = "its credential offer does not name it";
            const error = await rejection(
                setup({
                    events,
                    updateForTenant,
                    resolveSession: failingClaims(
                        new CredentialAuthorizationError(
                            "invalid_credential_request",
                            message,
                        ),
                    ),
                }).getCredential(request, "tenant"),
            );
            expect(protocolError(error)).toEqual({
                error: "invalid_credential_request",
                error_description: message,
            });
            expect(updateForTenant).toHaveBeenCalledWith("tenant", "session", {
                lastIssuanceError: expect.objectContaining({ message }),
            });
            expect(events.recordQuietly).toHaveBeenCalledWith(
                expect.objectContaining({
                    type: "issuance.rejected",
                    reason: "The credential request was refused",
                    diagnosis: message,
                }),
            );
        });

        it("names an unexpected failure only as internal error", async () => {
            const updateForTenant = vi.fn();
            await rejection(
                setup({
                    updateForTenant,
                    resolveSession: failingClaims(
                        new Error("db password=secret"),
                    ),
                }).getCredential(request, "tenant"),
            );
            expect(updateForTenant).toHaveBeenCalledWith("tenant", "session", {
                lastIssuanceError: expect.objectContaining({
                    // As the credential endpoint answers the wallet.
                    error: "invalid_credential_request",
                    message: "Internal error",
                }),
            });
        });

        it("is recorded when issuing fails", async () => {
            const updateForTenant = vi.fn();
            await rejection(
                setup({
                    updateForTenant,
                    issue: vi
                        .fn()
                        .mockRejectedValue(new InvalidCredentialProof("bad")),
                }).getCredential(request, "tenant"),
            );
            expect(updateForTenant).toHaveBeenCalledWith("tenant", "session", {
                lastIssuanceError: expect.objectContaining({
                    error: "invalid_proof",
                    message: "bad",
                }),
            });
        });

        /** Finds the session with the given answer of the claim source. */
        const found = (claimsResult: unknown, more = {}) =>
            vi.fn(
                async (
                    _tenant: string,
                    _configuration: string,
                    _token: unknown,
                    onSession: (known: unknown) => void,
                ) => {
                    const known = { ...session, ...more };
                    onSession(known);
                    return { session: known, claimsResult };
                },
            ) as never;

        it.each([
            [
                "a disabled configuration",
                { configuration: { id: "pid", disabled: true } },
                { claims: {} },
                "unknown_credential_configuration",
            ],
            [
                "the issuance policy",
                { issuancePolicy: { id: "p", issuanceMode: "immediate" } },
                { deferred: true },
                "credential_request_denied",
            ],
        ])(
            "is recorded when %s refuses the request",
            async (_label, refusing, claimsResult, code) => {
                const events = recorder();
                const updateForTenant = vi.fn();
                await rejection(
                    setup({
                        ...refusing,
                        events,
                        updateForTenant,
                        resolveSession: found(claimsResult),
                    }).getCredential(request, "tenant"),
                );
                expect(updateForTenant).toHaveBeenCalledWith(
                    "tenant",
                    "session",
                    {
                        lastIssuanceError: expect.objectContaining({
                            error: code,
                        }),
                    },
                );
                expect(
                    events.recordQuietly.mock.calls.filter(
                        ([event]: unknown[]) =>
                            (event as { type: string }).type ===
                            "issuance.rejected",
                    ),
                ).toHaveLength(1);
            },
        );

        it("is recorded when the request cannot be deferred", async () => {
            const events = recorder();
            const updateForTenant = vi.fn();
            const refusal = new CredentialRequestException(
                "invalid_proof",
                "Proof signature invalid",
            );
            const error = await rejection(
                setup({
                    events,
                    updateForTenant,
                    resolveSession: found({ deferred: true, interval: 5 }),
                    deferred: vi.fn().mockRejectedValue(refusal),
                }).getCredential(request, "tenant"),
            );
            expect(error).toBe(refusal);
            expect(updateForTenant).toHaveBeenCalledWith("tenant", "session", {
                lastIssuanceError: expect.objectContaining({
                    error: "invalid_proof",
                    message: "Proof signature invalid",
                }),
            });
            expect(events.recordQuietly).toHaveBeenCalledWith(
                expect.objectContaining({ type: "issuance.rejected" }),
            );
        });

        it("is cleared once its credential is deferred", async () => {
            const updateForTenant = vi.fn();
            await setup({
                updateForTenant,
                resolveSession: found(
                    { deferred: true, interval: 5 },
                    { lastIssuanceError: failed },
                ),
                deferred: vi.fn().mockResolvedValue({ transactionId: "t" }),
            }).getCredential(request, "tenant");
            expect(updateForTenant).toHaveBeenCalledWith("tenant", "session", {
                lastIssuanceError: null,
            });
        });

        it("does not change the wallet's answer when it cannot be stored", async () => {
            const error = await rejection(
                setup({
                    updateForTenant: vi
                        .fn()
                        .mockRejectedValue(new Error("database down")),
                    resolveSession: failingClaims(
                        new CredentialClaimsSourceFailed(failed.message),
                    ),
                }).getCredential(request, "tenant"),
            );
            expect(protocolError(error)).toMatchObject({
                error_description: failed.message,
            });
        });

        it.each([
            ["cleared once its credential is issued", "pid", true],
            ["kept when another credential is issued", "mdl", false],
        ])("is %s", async (_label, credentialConfigurationId, cleared) => {
            const updateForTenant = vi.fn();
            await setup({
                updateForTenant,
                resolveSession: vi.fn().mockResolvedValue({
                    session: {
                        ...session,
                        lastIssuanceError: {
                            ...failed,
                            credentialConfigurationId,
                        },
                    },
                    claimsResult: { claims: {} },
                    isExternalAsToken: false,
                    isChainedAsToken: false,
                }),
            }).getCredential(request, "tenant");
            const updates = updateForTenant.mock.calls.map(([, , u]) => u);
            const clearing = { lastIssuanceError: null };
            if (cleared) expect(updates).toContainEqual(clearing);
            else expect(updates).not.toContainEqual(clearing);
        });
    });

    it("keeps the message of an internal error out of the register", async () => {
        const events = recorder();
        await rejection(
            setup({
                events,
                issue: vi
                    .fn()
                    .mockRejectedValue(
                        new (class QueryFailedError extends Error {})(
                            "db password=secret",
                        ),
                    ),
            }).getCredential(request, "tenant"),
        );
        const rejected = events.recordQuietly.mock.calls
            .map(([input]) => input as Record<string, unknown>)
            .find((input) => input.type === "issuance.rejected");
        expect(JSON.stringify(rejected)).not.toContain("secret");
        expect(rejected).toMatchObject({
            outcome: "failure",
            reason: "Internal error",
            details: { error: "credential_request_denied" },
        });
    });

    it("issues a credential when every step succeeds", async () => {
        await expect(
            setup({}).getCredential(request, "tenant"),
        ).resolves.toEqual({ credentialResponse: {} });
    });

    it("issues a disabled configuration to the session whose offer named it", async () => {
        await expect(
            setup({
                configuration: { id: "pid", disabled: true },
                offered: ["pid"],
            }).getCredential(request, "tenant"),
        ).resolves.toEqual({ credentialResponse: {} });
    });

    it("refuses a disabled configuration that the session's offer did not name", async () => {
        const issue = vi.fn();
        const error = await setup({
            configuration: { id: "pid", disabled: true },
            issue,
        })
            .getCredential(request, "tenant")
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(CredentialRequestException);
        expect(protocolError(error)).toMatchObject({
            error: "unknown_credential_configuration",
            error_description: "Credential configuration 'pid' is disabled",
        });
        expect(issue).not.toHaveBeenCalled();
    });

    it("records the issuance policy version that applies on the session", async () => {
        const updateForTenant = vi.fn();
        await setup({
            updateForTenant,
            issuancePolicy: { id: "qeaa", version: 2, oid: "1.2.3" },
        }).getCredential(request, "tenant");
        expect(updateForTenant).toHaveBeenCalledWith("tenant", "session", {
            issuancePolicies: [
                {
                    credentialConfigurationId: "pid",
                    policyId: "qeaa",
                    version: 2,
                    oid: "1.2.3",
                },
            ],
        });
    });

    it("refuses a deferred issuance under a policy that requires immediate issuance", async () => {
        const issue = vi.fn();
        const error = await rejection(
            setup({
                issue,
                issuancePolicy: {
                    id: "qeaa",
                    version: 1,
                    oid: "1.2.3",
                    issuanceMode: "immediate",
                },
                resolveSession: vi.fn().mockResolvedValue({
                    session: {
                        id: "session",
                        tenantId: "tenant",
                        notifications: [],
                    },
                    claimsResult: { deferred: true },
                    isExternalAsToken: false,
                    isChainedAsToken: false,
                }),
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(error)).toEqual({
            error: "credential_request_denied",
            error_description:
                "The issuance policy of this credential requires immediate issuance",
        });
        expect(issue).not.toHaveBeenCalled();
    });

    it("keeps invalid_encryption_parameters from the request parser", async () => {
        const error = await rejection(
            setup({
                parseCredentialRequest: () => {
                    throw new Oauth2ServerErrorResponseError({
                        error: "invalid_encryption_parameters",
                        error_description: "encryption required",
                    });
                },
            }).getCredential(request, "tenant"),
        );

        expect(protocolError(error)).toEqual({
            error: "invalid_encryption_parameters",
            error_description: "encryption required",
        });
    });

    it("decrypts an encrypted request with the advertised enc values only", async () => {
        const decryptJweToJson = vi.fn().mockResolvedValue({
            credential_configuration_id: "pid",
            proofs: {},
        });

        await setup({
            metadata: encryptedRequestMetadata,
            decryptJweToJson,
        }).getCredential(encryptedRequest(), "tenant");

        expect(decryptJweToJson).toHaveBeenCalledWith(
            encryptedJwe(),
            "tenant",
            { contentEncryptionAlgorithms: ["A128GCM", "A256GCM"] },
        );
    });

    it("refuses an encrypted request without decrypting it when the issuer advertises no credential_request_encryption", async () => {
        const decryptJweToJson = vi.fn();

        const error = await rejection(
            setup({ decryptJweToJson }).getCredential(
                encryptedRequest(),
                "tenant",
            ),
        );

        expect(protocolError(error)).toEqual({
            error: "invalid_encryption_parameters",
            error_description: "Credential request encryption is not supported",
        });
        expect(decryptJweToJson).not.toHaveBeenCalled();
    });

    // That the refusal comes before the credential_configuration_id check is
    // shown end to end in credential-request-encryption.e2e-spec.ts. Every
    // rule is covered in domain/credential-request-encryption.spec.ts.
    it.each<[string, Record<string, unknown>, string]>([
        [
            "without kid",
            { kid: undefined },
            "Credential request is not encrypted to a key advertised by the issuer",
        ],
        [
            "with an unknown kid",
            { kid: "unknown" },
            "Credential request is not encrypted to a key advertised by the issuer",
        ],
        [
            "with another alg",
            { alg: "ECDH-ES+A128KW" },
            "Credential request JWE 'alg' must match the advertised key algorithm 'ECDH-ES'",
        ],
        [
            "with another enc",
            { enc: "A128CBC-HS256" },
            "Credential request JWE 'enc' must be one of 'A128GCM', 'A256GCM'",
        ],
        [
            "with zip",
            { zip: "DEF" },
            "Compressed credential requests are not supported",
        ],
        [
            "with crit",
            { crit: ["x-ext"], "x-ext": true },
            "Credential request JWE must not contain a critical ('crit') header parameter",
        ],
    ])(
        "refuses a JWE %s with invalid_encryption_parameters before decrypting it",
        async (_case, header, description) => {
            const decryptJweToJson = vi.fn();

            const error = await rejection(
                setup({
                    metadata: encryptedRequestMetadata,
                    decryptJweToJson,
                }).getCredential(encryptedRequest(header), "tenant"),
            );

            expect(protocolError(error)).toEqual({
                error: "invalid_encryption_parameters",
                error_description: description,
            });
            expect(decryptJweToJson).not.toHaveBeenCalled();
        },
    );

    it.each([
        new joseErrors.JWEDecryptionFailed(),
        new joseErrors.JWEInvalid("invalid"),
        new joseErrors.JOSEAlgNotAllowed("not allowed"),
        new joseErrors.JOSENotSupported("not supported"),
    ])(
        "answers a JWE that does not decrypt ($name) with invalid_encryption_parameters",
        async (failure) => {
            const error = await rejection(
                setup({
                    metadata: encryptedRequestMetadata,
                    decryptJweToJson: vi.fn().mockRejectedValue(failure),
                }).getCredential(encryptedRequest(), "tenant"),
            );

            expect(protocolError(error)).toEqual({
                error: "invalid_encryption_parameters",
                error_description:
                    "Failed to decrypt encrypted credential request",
            });
        },
    );

    it("answers plaintext that is not JSON with invalid_credential_request", async () => {
        const error = await rejection(
            setup({
                metadata: encryptedRequestMetadata,
                decryptJweToJson: vi
                    .fn()
                    .mockRejectedValue(new SyntaxError("Unexpected token")),
            }).getCredential(encryptedRequest(), "tenant"),
        );

        expect(protocolError(error)).toEqual({
            error: "invalid_credential_request",
            error_description: "Decrypted credential request is not valid JSON",
        });
    });

    it("rethrows a decryption failure that is not the wallet's as a server error", async () => {
        const failure = new Error("KMS unavailable");

        const error = await rejection(
            setup({
                metadata: encryptedRequestMetadata,
                decryptJweToJson: vi.fn().mockRejectedValue(failure),
            }).getCredential(encryptedRequest(), "tenant"),
        );

        expect(error).toBeInstanceOf(Oauth2ServerErrorResponseError);
        expect(error).toMatchObject({
            status: 500,
            cause: failure,
            errorResponse: {
                error: "server_error",
                error_description: "Unable to decrypt credential request",
            },
        });
    });

    it("maps other request parser errors to invalid_credential_request", async () => {
        const error = await rejection(
            setup({
                parseCredentialRequest: () => {
                    throw new Error("malformed");
                },
            }).getCredential(request, "tenant"),
        );

        expect(protocolError(error)).toEqual({
            error: "invalid_credential_request",
            error_description: "malformed",
        });
    });

    it("answers a refused request whose key proof is not a signed compact JWT with invalid_proof", async () => {
        const unsecured = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from("{}").toString("base64url")}.`;
        const error = await rejection(
            setup({
                parseCredentialRequest: () => {
                    throw new Oauth2ServerErrorResponseError({
                        error: "invalid_credential_request",
                        error_description: "Not a valid compact JWT",
                    });
                },
            }).getCredential(
                {
                    ...request,
                    body: {
                        credential_configuration_id: "pid",
                        proofs: { jwt: [unsecured] },
                    },
                },
                "tenant",
            ),
        );

        expect(protocolError(error)).toEqual({
            error: "invalid_proof",
            error_description:
                "A key proof of type 'jwt' is not a signed compact JWT",
        });
    });

    it.each([
        ["a plain error", new Error("x")],
        [
            "another OAuth error code",
            new Oauth2ServerErrorResponseError({
                error: "invalid_request",
                error_description: "x",
            }),
        ],
    ])(
        "does not turn %s next to a malformed key proof into invalid_proof",
        async (_name, failure) => {
            const error = await rejection(
                setup({
                    parseCredentialRequest: () => {
                        throw failure;
                    },
                }).getCredential(
                    {
                        ...request,
                        body: {
                            credential_configuration_id: "pid",
                            proofs: { jwt: ["a.b."] },
                        },
                    },
                    "tenant",
                ),
            );

            expect(protocolError(error)).toMatchObject({
                error: "invalid_credential_request",
            });
        },
    );

    it("keeps invalid_credential_request for a refused request whose key proofs are well-formed", async () => {
        const error = await rejection(
            setup({
                parseCredentialRequest: () => {
                    throw new Oauth2ServerErrorResponseError({
                        error: "invalid_credential_request",
                        error_description: "Unknown format",
                    });
                },
            }).getCredential(
                {
                    ...request,
                    body: {
                        credential_configuration_id: "pid",
                        proofs: { jwt: ["aGVhZA.Ym9keQ.c2ln"] },
                    },
                },
                "tenant",
            ),
        );

        // The description alone, not the JSON the library's message adds.
        expect(protocolError(error)).toEqual({
            error: "invalid_credential_request",
            error_description: "Unknown format",
        });
    });

    it("hands a plain request to the parser as application/json", async () => {
        let options: Record<string, unknown> | undefined;
        await setup({
            parseCredentialRequest: (received: never) => {
                options = received;
                return {
                    proofs: { jwt: ["proof-jwt"] },
                    credentialConfigurationId: "pid",
                };
            },
        }).getCredential(request, "tenant");

        expect(options).toMatchObject({
            contentType: "application/json",
            credentialRequest: request.body,
        });
    });

    it("hands an encrypted request to the parser as sent and returns the rewritten request from its decrypt callback", async () => {
        const jwe = encryptedJwe();
        const responseJwk = { kty: "EC", crv: "P-256", alg: "ECDH-ES" };
        let decryptJwe:
            | ((
                  jwe: string,
                  options?: { jwk?: Record<string, unknown> },
              ) => unknown)
            | undefined;
        let options: Record<string, unknown> | undefined;

        await setup({
            metadata: {
                ...encryptedRequestMetadata,
                credentialIssuer: {
                    ...encryptedRequestMetadata.credentialIssuer,
                    credential_response_encryption: {
                        alg_values_supported: ["ECDH-ES"],
                        enc_values_supported: ["A128GCM"],
                    },
                },
            },
            decryptJweToJson: vi.fn().mockResolvedValue({
                credential_configuration_id: "pid",
                proofs: {},
                credential_response_encryption: {
                    jwk: responseJwk,
                    enc: "A128GCM",
                    zip: "DEF",
                },
            }),
            onIssuer: (callback) => {
                if (callback) decryptJwe = callback as typeof decryptJwe;
            },
            parseCredentialRequest: (received: never) => {
                options = received;
                return {
                    proofs: { jwt: ["proof-jwt"] },
                    credentialConfigurationId: "pid",
                };
            },
        }).getCredential(
            { ...request, contentType: "application/jwt", body: jwe },
            "tenant",
        );

        expect(options).toMatchObject({
            contentType: "application/jwt",
            credentialRequest: jwe,
        });
        const advertisedJwk = { kty: "EC", kid: "enc", alg: "ECDH-ES" };
        const decrypted = (await decryptJwe?.(jwe, {
            jwk: advertisedJwk,
        })) as { decrypted: boolean; decryptionJwk: unknown; payload: string };
        expect(decrypted.decrypted).toBe(true);
        expect(decrypted.decryptionJwk).toBe(advertisedJwk);
        // zip is not advertised, so it is dropped; nothing else changes.
        expect(JSON.parse(decrypted.payload)).toEqual({
            credential_configuration_id: "pid",
            proofs: {},
            credential_response_encryption: {
                jwk: responseJwk,
                enc: "A128GCM",
            },
        });
    });

    it("stores the notification and marks only an active session as fetched", async () => {
        const order: string[] = [];
        const updateForTenant = vi.fn(async () => {
            order.push("notification");
        });
        const executeFrom = vi.fn(async () => {
            order.push("fetched");
            return true;
        });
        await setup({ updateForTenant, executeFrom }).getCredential(
            request,
            "tenant",
        );
        expect(updateForTenant).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            "session",
            {
                notifications: [
                    {
                        id: expect.any(String),
                        credentialConfigurationId: "pid",
                    },
                ],
            },
        );
        expect(executeFrom).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ id: "session", tenantId: "tenant" }),
            ["active"],
            "fetched",
        );
        expect(order).toEqual(["notification", "fetched"]);
    });

    it("passes the key attestation requirements of the credential configuration to proof verification", async () => {
        const issue = vi.fn().mockResolvedValue([{ credential: "credential" }]);
        await setup({
            issue,
            keyAttestationsRequired: { key_storage: ["iso_18045_high"] },
        }).getCredential(request, "tenant");
        expect(issue).toHaveBeenCalledWith(
            expect.objectContaining({
                keyAttestationsRequired: { key_storage: ["iso_18045_high"] },
            }),
        );
    });

    describe("configuration that needs no key proof", () => {
        it.each([
            ["without proofs", undefined],
            ["with proofs, which are ignored", { jwt: ["proof-jwt"] }],
            [
                "with a batch of proofs, which add no credentials",
                { jwt: ["proof-1", "proof-2", "proof-3"] },
            ],
        ])(
            "issues one unbound credential %s and consumes no nonce",
            async (_label, proofs) => {
                const issue = vi
                    .fn()
                    .mockResolvedValue([{ credential: "credential" }]);
                const validateAndConsume = vi.fn();

                await expect(
                    setup({
                        issue,
                        validateAndConsume,
                        keyProofRequired: false,
                        parseCredentialRequest: () => ({
                            proofs,
                            credentialConfigurationId: "pid",
                        }),
                    }).getCredential(request, "tenant"),
                ).resolves.toEqual({ credentialResponse: {} });

                expect(validateAndConsume).not.toHaveBeenCalled();
                expect(issue).toHaveBeenCalledWith(
                    expect.objectContaining({
                        proofs: undefined,
                        keyAttestationsRequired: undefined,
                    }),
                );
            },
        );

        it("still answers invalid_proof without proofs when a proof is required", async () => {
            const error = await rejection(
                setup({
                    parseCredentialRequest: () => ({
                        credentialConfigurationId: "pid",
                    }),
                }).getCredential(request, "tenant"),
            );
            expect(protocolError(error)).toEqual({
                error: "invalid_proof",
                error_description:
                    "The proofs parameter is missing or does not contain supported proof types (jwt, attestation)",
            });
        });
    });

    it("maps InvalidCredentialProof to invalid_proof", async () => {
        const error = await rejection(
            setup({
                issue: () =>
                    Promise.reject(
                        new InvalidCredentialProof("holder key rejected"),
                    ),
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(error)).toEqual({
            error: "invalid_proof",
            error_description: "holder key rejected",
        });
    });

    it("maps WalletUnitUnknown to credential_request_denied", async () => {
        const error = await rejection(
            setup({
                issue: () => Promise.reject(new WalletUnitUnknown()),
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(error)).toEqual({
            error: "credential_request_denied",
            error_description: new WalletUnitUnknown().message,
        });
    });

    it("maps UnsupportedClaimPattern to credential_request_denied, whatever the configuration id", async () => {
        const message =
            "Credential configuration with id pid-sd-jwt has a claim pattern that cannot be used";
        const error = await rejection(
            setup({
                issue: () =>
                    Promise.reject(new UnsupportedClaimPattern(message)),
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(error)).toEqual({
            error: "credential_request_denied",
            error_description: message,
        });
    });

    it("maps CredentialOutlivesSigningCertificate to credential_request_denied without naming the key chain or a date", async () => {
        const error = await rejection(
            setup({
                issue: () =>
                    Promise.reject(
                        new CredentialOutlivesSigningCertificate(
                            "attestation-key",
                            1_800_003_600,
                            new Date(1_800_000_000_000),
                        ),
                    ),
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(error)).toEqual({
            error: "credential_request_denied",
            error_description:
                "The issuer cannot issue this credential at the moment.",
        });
    });

    it("maps CredentialSigningFailed to a retryable server_error without the signing service's error", async () => {
        const events = recorder();
        const error = await rejection(
            setup({
                events,
                issue: () =>
                    Promise.reject(
                        new CredentialSigningFailed(
                            new Error("HSM slot 3 is not reachable"),
                        ),
                    ),
            }).getCredential(request, "tenant"),
        );
        expect(error).toBeInstanceOf(CredentialIssuerServerError);
        expect((error as HttpException).getStatus()).toBe(500);
        expect((error as HttpException).getResponse()).toEqual({
            error: "server_error",
            error_description:
                "The credential could not be signed. Request a new nonce and send the request again.",
        });
        expect(events.recordQuietly).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "issuance.rejected",
                reason: "The issuer could not process the request",
                diagnosis:
                    "The credential could not be signed. Request a new nonce and send the request again.",
            }),
        );
        expect(JSON.stringify(events.recordQuietly.mock.calls)).not.toContain(
            "HSM",
        );
    });

    it("logs the signing service's error for the operator", async () => {
        const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const issuance = setup({
            issue: () =>
                Promise.reject(
                    new CredentialSigningFailed(
                        new Error("HSM slot 3 is not reachable"),
                    ),
                ),
        });
        Object.assign(issuance, { logger });
        await rejection(issuance.getCredential(request, "tenant"));
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining("HSM slot 3 is not reachable"),
        );
    });

    it("releases the status entries of signed credentials when the request fails before delivery", async () => {
        const entry = { uri: "https://issuer/status-management/l1", idx: 2 };
        const statusEntries = { releaseUnissuedEntries: vi.fn() };
        const error = await rejection(
            setup({
                statusEntries,
                issue: async (command: {
                    issuedStatusEntries: (typeof entry)[];
                }) => {
                    command.issuedStatusEntries.push(entry);
                    return [{ credential: "credential" }];
                },
                updateForTenant: vi
                    .fn()
                    .mockRejectedValue(new Error("database down")),
            } as never).getCredential(request, "tenant"),
        );
        expect(error).toBeInstanceOf(CredentialRequestException);
        expect(statusEntries.releaseUnissuedEntries).toHaveBeenCalledWith(
            expect.objectContaining({ id: "session" }),
            [entry],
        );
    });

    it("maps MissingIssuancePolicy to credential_request_denied without naming the policy", async () => {
        const error = await rejection(
            setup({
                issue: () =>
                    Promise.reject(
                        new MissingIssuancePolicy("internal-policy"),
                    ),
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(error)).toEqual({
            error: "credential_request_denied",
            error_description:
                "The issuer cannot issue this credential at the moment.",
        });
    });

    it("refuses a credential request whose session did not complete the presentation the policy requires", async () => {
        const issue = vi.fn();
        const error = await rejection(
            setup({
                issue,
                issuancePolicy: {
                    id: "qeaa",
                    version: 1,
                    oid: "1.2.3",
                    requiredPresentationConfigId: "pid-presentation",
                },
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(error)).toEqual({
            error: "credential_request_denied",
            error_description:
                "The issuance policy of this credential requires a presentation the wallet did not complete",
        });
        expect(issue).not.toHaveBeenCalled();
    });

    it("maps CredentialAuthorizationError to its own error code", async () => {
        const error = await rejection(
            setup({
                authorizationDetails: [
                    {
                        type: "openid_credential",
                        credential_configuration_id: "other",
                    },
                ],
            }).getCredential(request, "tenant"),
        );
        const expected = new CredentialAuthorizationError(
            "invalid_credential_request",
            "Access token is not authorized for credential_configuration_id 'pid'",
        );
        expect(protocolError(error)).toEqual({
            error: expected.code,
            error_description: expected.message,
        });
    });

    it("maps CredentialSessionAuthorizationDenied to credential_request_denied", async () => {
        const error = await rejection(
            setup({
                resolveSession: () =>
                    Promise.reject(
                        new CredentialSessionAuthorizationDenied(
                            "The access token is not associated with a valid session",
                        ),
                    ),
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(error)).toEqual({
            error: "credential_request_denied",
            error_description:
                "The access token is not associated with a valid session",
        });
    });

    it("maps an external token bound to no offer to credential_request_denied and logs the reason", async () => {
        const service = setup({
            resolveSession: () =>
                Promise.reject(
                    new ExternalSessionBindingError("Session s is cancelled"),
                ),
        });
        const warn = vi.fn();
        Object.assign(service, { logger: { debug: vi.fn(), warn } });
        const error = await rejection(service.getCredential(request, "tenant"));
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("Session s is cancelled"),
        );
        expect(protocolError(error)).toEqual({
            error: "credential_request_denied",
            error_description:
                "The access token is not associated with a valid session",
        });
    });

    it("maps a claim source without claims to credential_request_denied", async () => {
        const message =
            "The claim source returned no claims for credential configuration 'pid'";
        const error = await rejection(
            setup({
                resolveSession: () =>
                    Promise.reject(
                        new CredentialClaimsResolutionError(
                            "claims_missing",
                            message,
                        ),
                    ),
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(error)).toEqual({
            error: "credential_request_denied",
            error_description: message,
        });

        // Faults of the configuration are not the request's.
        const providerRequired = await rejection(
            setup({
                resolveSession: () =>
                    Promise.reject(
                        new CredentialClaimsResolutionError(
                            "provider_required",
                            "provider required",
                        ),
                    ),
            }).getCredential(request, "tenant"),
        );
        expect(protocolError(providerRequired)).toMatchObject({
            error: "invalid_credential_request",
        });
    });

    it("propagates SessionNotFound unchanged for the controller to wrap", async () => {
        const notFound = new SessionNotFound();
        const error = await rejection(
            setup({
                resolveSession: () => Promise.reject(notFound),
            }).getCredential(request, "tenant"),
        );
        expect(error).toBe(notFound);
    });
});

describe("Oid4vciService authorization server errors", () => {
    it("maps offer errors to 409 and 400", async () => {
        const offer = (error: Error) =>
            rejection(
                service({
                    createCredentialOffer: {
                        execute: vi.fn().mockRejectedValue(error),
                    },
                }).createOffer("tenant", {} as never, {
                    manages: [],
                    actor: { type: "client", id: "offers" },
                }),
            );

        // An offer may not take an endpoint of the presentation side.
        expect(
            await offer(new WebhookEndpointOfOtherSide("hook", "presentation")),
        ).toMatchObject({
            status: 403,
            message:
                'Webhook endpoint "hook" is used for presentations, so this also needs the role presentation:manage.',
            response: { errorCode: "REFERENCED_BY_OTHER_SIDE" },
        });

        expect(await offer(new InvalidCredentialOffer())).toBeInstanceOf(
            ConflictException,
        );
        const notConfigured = await offer(
            new AuthorizationServerNotConfigured(
                "No enabled authorization server configured",
            ),
        );
        expect(notConfigured).toBeInstanceOf(BadRequestException);
        expect((notConfigured as Error).message).toBe(
            "No enabled authorization server configured",
        );
    });

    it("maps metadata resolution errors on the notification endpoint to 400", async () => {
        const error = await rejection(
            service({
                issuanceService: {
                    getIssuanceConfiguration: vi.fn().mockResolvedValue({}),
                },
                buildIssuerMetadata: {
                    execute: vi
                        .fn()
                        .mockRejectedValue(
                            new AuthorizationServerMetadataUnavailable(),
                        ),
                },
            }).handleNotification(
                {
                    method: "POST",
                    url: "/notification",
                    headers: {},
                    contentType: "application/json",
                    body: {},
                },
                { notification_id: "n", event: "credential_accepted" },
                "tenant",
            ),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as Error).message).toBe(
            "Failed to fetch authorization server metadata",
        );
    });
});

describe("OID4VCI notification endpoint lookup", () => {
    function setup(lookupError?: Error | null, publishError?: Error) {
        const session = {
            id: "session",
            tenantId: "tenant",
            webhookEndpointId: "endpoint",
        };
        const endpoint = {
            tenantId: "tenant",
            url: "https://webhook.example",
            auth: { type: "none" },
        };
        const notification = {
            id: "notification",
            event: "credential_accepted",
            credentialConfigurationId: "pid",
        };
        const order: string[] = [];
        const publish = vi.fn(async () => {
            order.push("publish");
            if (publishError) throw publishError;
        });
        const changeState = vi.fn(async (..._args: unknown[]) => {
            order.push("state");
            return true;
        });
        const logError = vi.fn();
        const warn = vi.fn();
        const lookup = vi.fn(async () => {
            order.push("lookup");
            if (lookupError) throw lookupError;
            return lookupError === null ? null : endpoint;
        });
        const oid4vci = service({
            logger: { debug: vi.fn(), warn },
            issuanceService: {
                getIssuanceConfiguration: vi.fn().mockResolvedValue({}),
            },
            accessTokens: {
                verify: vi.fn().mockResolvedValue({ sub: "session" }),
            },
            tokenSessions: {
                resolveSession: vi.fn().mockResolvedValue(session),
            },
            handleCredentialNotification: new HandleCredentialNotification(
                {
                    execute: vi.fn(async () => {
                        order.push("record");
                        return notification;
                    }),
                },
                { findForTenant: lookup },
                { publish },
                { executeFrom: changeState },
            ),
            auditLogger: { logError },
        });
        const execute = () =>
            oid4vci.handleNotification(
                {
                    method: "POST",
                    url: "/notification",
                    headers: {},
                    contentType: "application/json",
                    body: {},
                },
                {
                    notification_id: "notification",
                    event: "credential_accepted",
                },
                "tenant",
            );
        return {
            execute,
            publish,
            changeState,
            logError,
            warn,
            lookup,
            order,
            session,
            endpoint,
            notification,
        };
    }

    it("propagates storage failures without completing the session", async () => {
        const failure = new Error("database unavailable");
        const test = setup(failure);
        await expect(test.execute()).rejects.toBe(failure);
        expect(test.publish).not.toHaveBeenCalled();
        expect(test.changeState).not.toHaveBeenCalled();
        expect(test.logError).toHaveBeenCalledOnce();
        expect(test.logError.mock.lastCall?.[4]).toEqual({ refused: false });
    });

    it("still completes when the configured endpoint no longer exists", async () => {
        const test = setup(null);
        await expect(test.execute()).resolves.toBeUndefined();
        expect(test.lookup).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            "endpoint",
        );
        expect(test.publish).not.toHaveBeenCalled();
        expect(test.changeState).toHaveBeenCalledWith(
            test.session,
            ["fetched"],
            "completed",
            expect.anything(),
        );
        expect(test.order).toEqual(["record", "lookup", "state"]);
    });

    it("persists and changes state before publishing", async () => {
        const test = setup();
        await test.execute();
        expect(test.publish).toHaveBeenCalledWith(
            {
                url: test.endpoint.url,
                auth: test.endpoint.auth,
                storedAs: { kind: "WebhookEndpoint", tenantId: "tenant" },
            },
            test.session,
            test.notification,
        );
        expect(test.order).toEqual(["record", "lookup", "state", "publish"]);
    });

    it("completes the session and logs a failed delivery without failing the request", async () => {
        const failure = new Error(
            "Error sending webhook: connect ECONNREFUSED",
        );
        const test = setup(undefined, failure);

        await expect(test.execute()).resolves.toBeUndefined();
        expect(test.changeState).toHaveBeenCalledWith(
            test.session,
            ["fetched"],
            "completed",
            expect.anything(),
        );
        expect(test.logError).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                sessionId: "session",
                stage: "notification",
            }),
            failure,
            "Failed to deliver the notification webhook",
            { notificationId: "notification" },
        );
        expect(test.warn).toHaveBeenCalledWith(
            expect.stringContaining(failure.message),
        );
    });
});

describe("OID4VCI notification endpoint session resolution", () => {
    function setup(token: Record<string, unknown>) {
        const session = {
            id: "session",
            tenantId: "tenant",
            walletNonce: "wallet-ref",
            notifications: [
                { id: "notification", credentialConfigurationId: "pid" },
            ],
            authorizationServerId: "external-as",
            externalIssuer: "external",
            externalSubject: "user",
        };
        const sessions = {
            getForTenant: vi
                .fn()
                .mockImplementation(async (_tenantId: string, id?: string) => {
                    if (id !== session.id) throw new SessionNotFound();
                    return session;
                }),
            getIssuanceForWalletReference: vi
                .fn()
                .mockImplementation(async (_tenantId: string, ref?: string) => {
                    if (ref !== session.walletNonce)
                        throw new SessionNotFound();
                    return session;
                }),
        };
        const tokenSessions = new CorrelateCredentialTokenSession(
            {
                tokenIssuers: vi.fn().mockResolvedValue({
                    localIssuer: "local",
                    chainedIssuer: "chained",
                    hasChainedAuthorizationServer: true,
                    managedAuthorizationServerIssuers: new Set(["managed"]),
                }),
                externalServer: vi.fn().mockResolvedValue({
                    advertised: true,
                    configuration: {
                        id: "external-as",
                        bindingClaim: "binding",
                    },
                }),
                authorizationServerId: vi.fn().mockResolvedValue(undefined),
                chainedAuthorizationServerId: vi
                    .fn()
                    .mockResolvedValue(undefined),
            },
            sessions,
            { boundAmong: vi.fn().mockResolvedValue([]) },
        );
        const changeState = vi.fn().mockResolvedValue(true);
        const logError = vi.fn();
        const oid4vci = service({
            issuanceService: {
                getIssuanceConfiguration: vi.fn().mockResolvedValue({}),
            },
            accessTokens: { verify: vi.fn().mockResolvedValue(token) },
            tokenSessions,
            handleCredentialNotification: new HandleCredentialNotification(
                new RecordCredentialNotification({ updateForTenant: vi.fn() }),
                { findForTenant: vi.fn() },
                { publish: vi.fn() },
                { executeFrom: changeState },
            ),
            auditLogger: { logError },
        });
        const notify = (
            notificationId = "notification",
            eventDescription?: string,
        ) =>
            oid4vci.handleNotification(
                {
                    method: "POST",
                    url: "/notification",
                    headers: {},
                    contentType: "application/json",
                    body: {},
                },
                {
                    notification_id: notificationId,
                    event: "credential_accepted",
                    event_description: eventDescription,
                },
                "tenant",
            );
        return { notify, changeState, session, logError };
    }

    it("records the wallet's event_description with the event", async () => {
        const test = setup({ iss: "local", sub: "session" });
        await test.notify("notification", "Stored after user consent");
        expect(test.session.notifications[0]).toEqual({
            id: "notification",
            credentialConfigurationId: "pid",
            event: "credential_accepted",
            eventDescription: "Stored after user consent",
        });
    });

    function invalidNotificationId(error: unknown, notificationId: string) {
        expect(error).toBeInstanceOf(CredentialNotificationNotFound);
        expect((error as CredentialNotificationNotFound).notificationId).toBe(
            notificationId,
        );
    }

    it.each([
        ["local", { iss: "local", sub: "session" }],
        [
            "chained",
            { iss: "chained", sub: "upstream-user", issuer_state: "session" },
        ],
        [
            "managed (OID4VP)",
            { iss: "managed", sub: "wallet", issuer_state: "session" },
        ],
        ["external", { iss: "external", sub: "user", binding: "wallet-ref" }],
    ])("completes the session of a %s token", async (_kind, token) => {
        const test = setup(token);
        await test.notify();
        expect(test.session.notifications[0]).toMatchObject({
            event: "credential_accepted",
        });
        expect(test.changeState).toHaveBeenCalledWith(
            test.session,
            ["fetched"],
            "completed",
            expect.anything(),
        );
    });

    it.each([
        ["of an unknown session", { iss: "local", sub: "other" }],
        ["without issuer_state", { iss: "chained", sub: "session" }],
        [
            "bound to another identity",
            { iss: "external", sub: "someone-else", binding: "wallet-ref" },
        ],
        [
            "binding the session ID instead of its wallet reference",
            { iss: "external", sub: "user", binding: "session" },
        ],
        [
            "without the binding claim",
            { iss: "external", sub: "user", issuer_state: "session" },
        ],
    ])("rejects a token %s", async (_case, token) => {
        const test = setup(token);
        invalidNotificationId(await rejection(test.notify()), "notification");
        expect(test.changeState).not.toHaveBeenCalled();
    });

    it("rejects a notification_id not issued in the session", async () => {
        const test = setup({ iss: "local", sub: "session" });
        invalidNotificationId(await rejection(test.notify("other")), "other");
        expect(test.session.notifications).toEqual([
            { id: "notification", credentialConfigurationId: "pid" },
        ]);
        expect(test.changeState).not.toHaveBeenCalled();
        expect(test.logError.mock.lastCall?.[4]).toEqual({ refused: true });
    });
});

describe("Oid4vciService.getDeferredCredential", () => {
    const plain: Oid4vciRequestContext = {
        method: "POST",
        url: "/issuers/tenant/vci/deferred_credential",
        headers: { authorization: "DPoP access-token" },
        contentType: "application/json",
        body: { transaction_id: "tx" },
    };

    function setup(overrides: {
        parse?: (options: Record<string, unknown>) => unknown;
        decryptJweToJson?: ReturnType<typeof vi.fn>;
        metadata?: unknown;
        content?: DeferredResponseContent;
    }) {
        let decryptJwe:
            | ((
                  jwe: string,
                  options?: { jwk?: Record<string, unknown> },
              ) => Promise<{
                  decrypted: boolean;
                  decryptionJwk?: unknown;
                  payload?: string;
              }>)
            | undefined;
        const parseOptions: Record<string, unknown>[] = [];
        const createDeferredCredentialResponse = vi.fn(
            async (options: {
                credentials?: unknown;
                transactionId?: string;
                interval?: number;
            }) => ({
                deferredCredentialResponse: options.credentials
                    ? { credentials: options.credentials }
                    : {
                          transaction_id: options.transactionId,
                          interval: options.interval,
                      },
            }),
        );
        const getDeferredCredential = vi.fn(
            async (
                _req: unknown,
                _transactionId: string,
                _tenantId: string,
                _metadata: unknown,
                buildResponse: (
                    content: DeferredResponseContent,
                ) => Promise<unknown>,
            ) =>
                buildResponse(
                    overrides.content ?? {
                        kind: "ready",
                        credential: "credential-jwt",
                    },
                ),
        );
        const instance = service({
            ...(overrides.metadata !== undefined && {
                buildIssuerMetadata: {
                    execute: vi.fn().mockResolvedValue(overrides.metadata),
                },
            }),
            encryptionService: {
                decryptJweToJson: overrides.decryptJweToJson ?? vi.fn(),
            },
            sdk: {
                issuer: (
                    _tenantId: string,
                    _sessionId?: string,
                    callback?: typeof decryptJwe,
                ) => {
                    if (callback) decryptJwe = callback;
                    return {
                        parseDeferredCredentialRequest: async (
                            options: Record<string, unknown>,
                        ) => {
                            parseOptions.push(options);
                            return overrides.parse
                                ? overrides.parse(options)
                                : {
                                      deferredCredentialRequest: {
                                          transaction_id: "tx",
                                      },
                                  };
                        },
                        createDeferredCredentialResponse,
                    };
                },
            },
            deferredCredentialService: { getDeferredCredential },
        });
        return {
            instance,
            parseOptions,
            createDeferredCredentialResponse,
            getDeferredCredential,
            decryptJwe: () => decryptJwe,
        };
    }

    it("hands a plain request to the parser as application/json and retrieves its transaction", async () => {
        const { instance, parseOptions, getDeferredCredential } = setup({});
        await expect(
            instance.getDeferredCredential(plain, "tenant"),
        ).resolves.toEqual({
            deferredCredentialResponse: {
                credentials: [{ credential: "credential-jwt" }],
            },
            pending: false,
        });
        expect(parseOptions[0]).toMatchObject({
            contentType: "application/json",
            deferredCredentialRequest: plain.body,
        });
        expect(getDeferredCredential).toHaveBeenCalledWith(
            plain,
            "tx",
            "tenant",
            issuerMetadata,
            expect.any(Function),
        );
    });

    it("encrypts the response with the requested parameters", async () => {
        const credentialResponseEncryption = {
            jwk: { kty: "EC", alg: "ECDH-ES" },
            enc: "A128GCM",
        };
        const { instance, createDeferredCredentialResponse } = setup({
            parse: () => ({
                deferredCredentialRequest: {
                    transaction_id: "tx",
                    credential_response_encryption:
                        credentialResponseEncryption,
                },
            }),
        });
        await instance.getDeferredCredential(
            { ...plain, contentType: "application/jwt", body: "a.b.c.d.e" },
            "tenant",
        );
        expect(createDeferredCredentialResponse).toHaveBeenCalledWith({
            credentials: [{ credential: "credential-jwt" }],
            credentialResponseEncryption,
        });
    });

    it("builds the pending response from its transaction_id and interval with the requested encryption parameters", async () => {
        const credentialResponseEncryption = {
            jwk: { kty: "EC", alg: "ECDH-ES" },
            enc: "A128GCM",
        };
        const { instance, createDeferredCredentialResponse } = setup({
            content: { kind: "pending", transactionId: "tx", interval: 30 },
            parse: () => ({
                deferredCredentialRequest: {
                    transaction_id: "tx",
                    credential_response_encryption:
                        credentialResponseEncryption,
                },
            }),
        });
        await expect(
            instance.getDeferredCredential(
                { ...plain, contentType: "application/jwt", body: "a.b.c.d.e" },
                "tenant",
            ),
        ).resolves.toEqual({
            deferredCredentialResponse: { transaction_id: "tx", interval: 30 },
            pending: true,
        });
        expect(createDeferredCredentialResponse).toHaveBeenCalledWith({
            transactionId: "tx",
            interval: 30,
            credentialResponseEncryption,
        });
    });

    it("hands an encrypted request to the parser as sent and decrypts it in the callback", async () => {
        const jwe = "header.key.iv.ciphertext.tag";
        const decryptJweToJson = vi.fn().mockResolvedValue({
            transaction_id: "tx",
            credential_response_encryption: {
                jwk: { kty: "EC", alg: "ECDH-ES" },
                enc: "A128GCM",
                zip: "DEF",
            },
        });
        const { instance, parseOptions, decryptJwe } = setup({
            decryptJweToJson,
            metadata: {
                ...issuerMetadata,
                credentialIssuer: {
                    ...issuerMetadata.credentialIssuer,
                    credential_request_encryption: {
                        jwks: { keys: [] },
                        enc_values_supported: ["A128GCM", "A256GCM"],
                    },
                },
            },
        });
        await instance.getDeferredCredential(
            { ...plain, contentType: "application/jwt", body: jwe },
            "tenant",
        );
        expect(parseOptions[0]).toMatchObject({
            contentType: "application/jwt",
            deferredCredentialRequest: jwe,
        });

        const advertisedJwk = { kty: "EC", kid: "enc", alg: "ECDH-ES" };
        const decrypted = await decryptJwe()?.(jwe, { jwk: advertisedJwk });
        // Only the advertised enc values are decrypted.
        expect(decryptJweToJson).toHaveBeenCalledWith(jwe, "tenant", {
            contentEncryptionAlgorithms: ["A128GCM", "A256GCM"],
        });
        expect(decrypted?.decrypted).toBe(true);
        expect(decrypted?.decryptionJwk).toBe(advertisedJwk);
        // zip is not advertised, so it is dropped.
        expect(JSON.parse(decrypted?.payload ?? "")).toEqual({
            transaction_id: "tx",
            credential_response_encryption: {
                jwk: { kty: "EC", alg: "ECDH-ES" },
                enc: "A128GCM",
            },
        });
    });

    it("keeps a zip the issuer advertises", async () => {
        const encryption = {
            jwk: { kty: "EC", alg: "ECDH-ES" },
            enc: "A128GCM",
            zip: "DEF",
        };
        const { instance, decryptJwe } = setup({
            metadata: {
                ...issuerMetadata,
                credentialIssuer: {
                    ...issuerMetadata.credentialIssuer,
                    credential_response_encryption: {
                        alg_values_supported: ["ECDH-ES"],
                        enc_values_supported: ["A128GCM"],
                        zip_values_supported: ["DEF"],
                    },
                },
            },
            decryptJweToJson: vi.fn().mockResolvedValue({
                transaction_id: "tx",
                credential_response_encryption: encryption,
            }),
        });
        await instance.getDeferredCredential(plain, "tenant");
        const decrypted = await decryptJwe()?.("jwe", {
            jwk: { kty: "EC", kid: "enc" },
        });
        expect(
            JSON.parse(decrypted?.payload ?? "").credential_response_encryption,
        ).toEqual(encryption);
    });

    it("hands non-JSON plaintext to the library as an invalid payload", async () => {
        const { instance, decryptJwe } = setup({
            decryptJweToJson: vi
                .fn()
                .mockRejectedValue(new SyntaxError("Unexpected token")),
        });
        await instance.getDeferredCredential(plain, "tenant");
        const jwk = { kty: "EC", kid: "enc" };
        await expect(decryptJwe()?.("jwe", { jwk })).resolves.toEqual({
            decrypted: true,
            decryptionJwk: jwk,
            payload: "",
        });
    });

    it("rethrows a decryption failure that is not the wallet's", async () => {
        const failure = new Error("KMS unavailable");
        const { instance, decryptJwe } = setup({
            decryptJweToJson: vi.fn().mockRejectedValue(failure),
        });
        await instance.getDeferredCredential(plain, "tenant");
        await expect(
            decryptJwe()?.("jwe", { jwk: { kty: "EC", kid: "enc" } }),
        ).rejects.toBe(failure);
    });

    it("answers a wallet key the response cannot be encrypted to with invalid_encryption_parameters", async () => {
        const { instance, createDeferredCredentialResponse } = setup({
            parse: () => ({
                deferredCredentialRequest: {
                    transaction_id: "tx",
                    credential_response_encryption: {
                        jwk: { kty: "EC", alg: "ECDH-ES" },
                        enc: "A128GCM",
                    },
                },
            }),
        });
        createDeferredCredentialResponse.mockRejectedValue(
            new TypeError("Invalid key"),
        );
        expect(
            protocolError(
                await rejection(
                    instance.getDeferredCredential(plain, "tenant"),
                ),
            ),
        ).toMatchObject({ error: "invalid_encryption_parameters" });
    });

    it("passes a response failure without encryption through", async () => {
        const failure = new Error("validation");
        const { instance, createDeferredCredentialResponse } = setup({});
        createDeferredCredentialResponse.mockRejectedValue(failure);
        expect(
            await rejection(instance.getDeferredCredential(plain, "tenant")),
        ).toBe(failure);
    });

    it.each([
        ["JWEInvalid", new joseErrors.JWEInvalid()],
        ["JOSENotSupported", new joseErrors.JOSENotSupported()],
        // An alg or enc that is not advertised.
        ["JOSEAlgNotAllowed", new joseErrors.JOSEAlgNotAllowed()],
    ])("reports %s as not decrypted", async (_name, error) => {
        const { instance, decryptJwe } = setup({
            decryptJweToJson: vi.fn().mockRejectedValue(error),
        });
        await instance.getDeferredCredential(plain, "tenant");
        await expect(
            decryptJwe()?.("jwe", { jwk: { kty: "EC", kid: "enc" } }),
        ).resolves.toEqual({ decrypted: false });
    });

    it("reports a JWE that does not decrypt or names no advertised key as not decrypted", async () => {
        const { instance, decryptJwe } = setup({
            decryptJweToJson: vi
                .fn()
                .mockRejectedValue(new joseErrors.JWEDecryptionFailed()),
        });
        await instance.getDeferredCredential(plain, "tenant");
        await expect(
            decryptJwe()?.("jwe", { jwk: { kty: "EC", kid: "enc" } }),
        ).resolves.toEqual({ decrypted: false });
        await expect(decryptJwe()?.("jwe", {})).resolves.toEqual({
            decrypted: false,
        });
    });

    it.each(["invalid_encryption_parameters", "invalid_credential_request"])(
        "answers a %s parser error in OAuth format",
        async (code) => {
            const { instance, getDeferredCredential } = setup({
                parse: () => {
                    throw new Oauth2ServerErrorResponseError({
                        error: code,
                        error_description: "refused",
                    });
                },
            });
            expect(
                protocolError(
                    await rejection(
                        instance.getDeferredCredential(plain, "tenant"),
                    ),
                ),
            ).toEqual({ error: code, error_description: "refused" });
            expect(getDeferredCredential).not.toHaveBeenCalled();
        },
    );

    it("passes a server error of the parser through", async () => {
        const failure = new Oauth2ServerErrorResponseError(
            { error: "server_error" },
            { status: 500 },
        );
        const { instance } = setup({
            parse: () => {
                throw failure;
            },
        });
        expect(
            await rejection(instance.getDeferredCredential(plain, "tenant")),
        ).toBe(failure);
    });
});
