import { ConfigService } from "@nestjs/config";
import { EncryptJWT, errors as joseErrors } from "jose";
import { describe, expect, it, vi } from "vitest";
import { EncryptedResponseRejectedError } from "../../crypto/encryption/encrypted-response-rejected.error.js";
import { EncryptionService } from "../../crypto/encryption/encryption.service.js";
import { CryptoImplementationService } from "../../crypto/key/crypto-implementation/crypto-implementation.service.js";
import { KeyChainService } from "../../crypto/key/key-chain.service.js";
import { SessionStatus } from "../../session/domain/session-state.js";
import { SessionNotUsable } from "../../session/domain/session-usability.js";
import { RecordPresentationEvidence } from "../presentations/application/record-presentation-evidence.js";
import {
    CredentialVerificationFailedError,
    IncompletePresentationError,
    UnknownPresentedCredentialError,
} from "../presentations/application/verify-presentation-response.js";
import {
    claimValueMismatchViolation,
    missingClaimsViolation,
} from "../presentations/domain/dcql-claim-policy.js";
import { InvalidTrustedAuthoritiesError } from "../presentations/ports/trust-list-ref-resolver.js";
import { CompletePresentationResponse } from "./application/complete-presentation-response.js";
import { FailPresentationResponse } from "./application/fail-presentation-response.js";
import { ParseAuthorizationResponse } from "./application/parse-authorization-response.js";
import { ProcessVerifiedPresentation } from "./application/process-verified-presentation.js";
import { Oid4vpService } from "./oid4vp.service.js";
import {
    ENCRYPTED_RESPONSE_ENC_VALUES_SUPPORTED,
    VerifierMetadataService,
} from "./verifier-metadata.service.js";

const SESSION_CREATED_AT = new Date("2026-12-01T10:00:00Z");

describe("OID4VP state mismatch handling", () => {
    it.each([undefined, "https://client.example/complete/{sessionId}"])(
        "records failure and clears the response key with redirect %s",
        async (redirectUri) => {
            const session = {
                id: "session",
                tenantId: "tenant",
                walletNonce: "expected",
                requestId: "presentation",
                createdAt: SESSION_CREATED_AT,
                consumed: false,
                redirectUri,
                responseEncryptionPrivateJwk: { kty: "oct", k: "secret" },
            };
            const update = vi.fn().mockResolvedValue(1);
            const announce = vi.fn();
            const logFlowError = vi.fn();
            const complete = vi.fn();
            const publish = vi.fn();
            const service = Object.assign(
                Object.create(Oid4vpService.prototype) as Oid4vpService,
                {
                    resolveSessionByNonce: vi.fn().mockResolvedValue(session),
                    logger: { debug: vi.fn(), warn: vi.fn() },
                    traceService: { getSpan: () => undefined },
                    encryptionService: {
                        decryptJweWithPrivateJwk: vi.fn().mockResolvedValue({
                            vp_token: { credential: ["vp"] },
                            state: "wrong",
                        }),
                    },
                    parseAuthorizationResponse:
                        new ParseAuthorizationResponse(),
                    settings: { logDecryptedResponse: false },
                    presentationConfigService: {
                        getPresentationConfig: vi.fn().mockResolvedValue({}),
                    },
                    verifyPresentation: vi.fn().mockResolvedValue([]),
                    resolveWebhookFromEndpoint: vi
                        .fn()
                        .mockResolvedValue(undefined),
                    auditLogger: {
                        logFlowStart: vi.fn(),
                        logCredentialVerification: vi.fn(),
                        logFlowError,
                    },
                    sessionStore: { updateForTenant: update },
                    processVerifiedPresentation:
                        new ProcessVerifiedPresentation(
                            new ParseAuthorizationResponse(),
                            { execute: complete },
                            { publish },
                        ),
                    failPresentationResponse: new FailPresentationResponse(
                        { updateIfUnconsumed: update },
                        { announce },
                        { publish },
                    ),
                },
            );
            const error = await service
                .getResponse({ response: "encrypted" }, "expected")
                .catch((error) => error);
            expect(error.getStatus()).toBe(400);
            const reason =
                "Presentation validation failed: State mismatch: response state does not match expected value";
            expect(update).toHaveBeenCalledExactlyOnceWith(
                "tenant",
                "session",
                {
                    status: "failed",
                    errorReason: reason,
                    responseEncryptionPrivateJwk: null,
                    outcome: {
                        result: "failed",
                        source: "verifier",
                        message: reason,
                    },
                },
            );
            expect(announce).toHaveBeenCalledExactlyOnceWith(
                {
                    id: "session",
                    tenantId: "tenant",
                    requestId: "presentation",
                    createdAt: SESSION_CREATED_AT,
                },
                "failed",
                undefined,
            );
            expect(logFlowError).toHaveBeenCalledOnce();
            expect(logFlowError.mock.lastCall?.[3]).toEqual({ refused: true });
            expect(complete).not.toHaveBeenCalled();
            expect(publish).not.toHaveBeenCalled();
            expect(error.getResponse()).toEqual(
                redirectUri
                    ? {
                          redirect_uri:
                              "https://client.example/complete/session?error=invalid_request&error_description=" +
                              encodeURIComponent(reason),
                      }
                    : {},
            );
        },
    );
});

describe("OID4VP concurrent response handling", () => {
    it("rejects the losing response without marking the completed session failed", async () => {
        const session = {
            id: "session",
            tenantId: "tenant",
            walletNonce: "expected",
            requestId: "presentation",
            consumed: false,
            responseEncryptionPrivateJwk: { kty: "oct", k: "secret" },
        };
        const update = vi.fn().mockResolvedValue(1);
        const announce = vi.fn();
        const publish = vi.fn();
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                resolveSessionByNonce: vi.fn().mockResolvedValue(session),
                logger: { debug: vi.fn(), warn: vi.fn() },
                traceService: { getSpan: () => undefined },
                encryptionService: {
                    decryptJweWithPrivateJwk: vi.fn().mockResolvedValue({
                        vp_token: { credential: ["vp"] },
                        state: "expected",
                    }),
                },
                parseAuthorizationResponse: new ParseAuthorizationResponse(),
                settings: { logDecryptedResponse: false },
                presentationConfigService: {
                    getPresentationConfig: vi.fn().mockResolvedValue({}),
                },
                verifyPresentation: vi.fn().mockResolvedValue([]),
                resolveWebhookFromEndpoint: vi
                    .fn()
                    .mockResolvedValue(undefined),
                auditLogger: {
                    logFlowStart: vi.fn(),
                    logCredentialVerification: vi.fn(),
                    logFlowError: vi.fn(),
                },
                processVerifiedPresentation: new ProcessVerifiedPresentation(
                    new ParseAuthorizationResponse(),
                    new CompletePresentationResponse(
                        {
                            updateIfUnconsumed: vi
                                .fn()
                                .mockResolvedValue(false),
                        },
                        { announce },
                    ),
                    { publish },
                ),
                failPresentationResponse: new FailPresentationResponse(
                    { updateIfUnconsumed: update },
                    { announce },
                    { publish },
                ),
            },
        );

        const error = await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.message).toBe(
            "The presentation offer has already been used",
        );
        expect(update).not.toHaveBeenCalled();
        expect(announce).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });
});

describe("OID4VP redirect after an accepted presentation", () => {
    const webhook = {
        url: "https://webhook.example/result",
        auth: { type: "none" as const },
    };

    function createService(redirectUri: string | undefined, answer?: unknown) {
        const session = {
            id: "session",
            tenantId: "tenant",
            walletNonce: "expected",
            requestId: "presentation",
            consumed: false,
            redirectUri,
            parsedWebhook: answer === undefined ? undefined : webhook,
            responseEncryptionPrivateJwk: { kty: "oct", k: "secret" },
        };
        const warn = vi.fn();
        const fail = vi.fn();
        const complete = vi.fn().mockResolvedValue({ result: "success" });
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                resolveSessionByNonce: vi.fn().mockResolvedValue(session),
                logger: { debug: vi.fn(), warn },
                traceService: { getSpan: () => undefined },
                encryptionService: {
                    decryptJweWithPrivateJwk: vi.fn().mockResolvedValue({
                        vp_token: { credential: ["vp"] },
                        state: "expected",
                    }),
                },
                parseAuthorizationResponse: new ParseAuthorizationResponse(),
                settings: { logDecryptedResponse: false },
                presentationConfigService: {
                    getPresentationConfig: vi.fn().mockResolvedValue({}),
                },
                verifyPresentation: vi.fn().mockResolvedValue([]),
                resolveWebhookFromEndpoint: vi
                    .fn()
                    .mockResolvedValue(undefined),
                auditLogger: {
                    logFlowStart: vi.fn(),
                    logCredentialVerification: vi.fn(),
                    logFlowComplete: vi.fn(),
                    logFlowError: vi.fn(),
                },
                processVerifiedPresentation: new ProcessVerifiedPresentation(
                    new ParseAuthorizationResponse(),
                    { execute: complete },
                    { publish: vi.fn().mockResolvedValue(answer) },
                ),
                failPresentationResponse: { execute: fail },
            },
        );
        return { service, warn, fail, complete };
    }

    it("adds the response code before the fragment and keeps the query encoded", async () => {
        const { service, warn } = createService(
            "https://client.example/{sessionId}?next=%2Fcart%3Fa%3D1#step",
        );

        await expect(
            service.getResponse({ response: "encrypted" }, "expected"),
        ).resolves.toEqual({
            redirect_uri: expect.stringMatching(
                /^https:\/\/client\.example\/session\?next=%2Fcart%3Fa%3D1&response_code=[0-9a-f-]{36}#step$/,
            ),
        });
        expect(warn).not.toHaveBeenCalled();
    });

    it.each([
        ["a stored URI", "/done", undefined],
        [
            "a webhook answer",
            "https://client.example/done",
            { redirectUri: "javascript:alert(1)" },
        ],
        [
            "a webhook answer that is no string",
            "https://client.example/done",
            { redirectUri: 42 },
        ],
    ])(
        "accepts the presentation without a redirect when %s is unusable",
        async (_name, redirectUri, answer) => {
            const { service, warn, fail, complete } = createService(
                redirectUri,
                answer,
            );

            await expect(
                service.getResponse({ response: "encrypted" }, "expected"),
            ).resolves.toEqual({});
            expect(complete).toHaveBeenCalledOnce();
            expect(fail).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledExactlyOnceWith(
                { sessionId: "session", tenantId: "tenant" },
                expect.stringMatching(
                    /^The redirect is left out: redirectUri must /,
                ),
            );
        },
    );

    it("does not answer with the credentials when the redirect is unusable and sendResponse is set", async () => {
        const { service, complete } = createService("/done");
        vi.mocked(service["verifyPresentation"]).mockResolvedValue([
            { id: "pid", values: [{ given_name: "Erika" }] },
        ] as never);

        await expect(
            service.getResponse(
                { response: "encrypted", sendResponse: true },
                "expected",
            ),
        ).resolves.toEqual({});
        expect(complete).toHaveBeenCalledOnce();
    });
});

describe("OID4VP decrypted response log", () => {
    it.each([
        ["is written with LOG_OID4VP_DECRYPTED_RESPONSE", true],
        ["is left out by default", false],
    ])("%s", async (_, logDecryptedResponse) => {
        const decrypted = {
            vp_token: { credential: ["presented-credential"] },
            state: "expected",
        };
        const trace = vi.fn();
        const otherLevels = vi.fn();
        const configRead = new Error("stop after the log");
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                resolveSessionByNonce: vi.fn().mockResolvedValue({
                    id: "session",
                    tenantId: "tenant",
                    walletNonce: "expected",
                    requestId: "presentation",
                    consumed: false,
                    responseEncryptionPrivateJwk: { kty: "oct", k: "secret" },
                }),
                logger: { trace, debug: otherLevels, warn: otherLevels },
                traceService: { getSpan: () => undefined },
                encryptionService: {
                    decryptJweWithPrivateJwk: vi
                        .fn()
                        .mockResolvedValue(decrypted),
                },
                parseAuthorizationResponse: new ParseAuthorizationResponse(),
                settings: { logDecryptedResponse },
                presentationConfigService: {
                    getPresentationConfig: vi
                        .fn()
                        .mockRejectedValue(configRead),
                },
            },
        );

        await expect(
            service.getResponse({ response: "encrypted" }, "expected"),
        ).rejects.toBe(configRead);

        const logged = (level: typeof trace) =>
            JSON.stringify(level.mock.calls).includes("presented-credential");
        expect(logged(trace)).toBe(logDecryptedResponse);
        expect(logged(otherLevels)).toBe(false);
    });
});

describe("OID4VP wallet error response handling", () => {
    const webhook = {
        url: "https://webhook.example/result",
        auth: { type: "none" as const },
    };

    function createService(
        options: {
            redirectUri?: string;
            parsedWebhook?: typeof webhook;
            webhookEndpointId?: string;
        } = {},
    ) {
        const session = {
            id: "session",
            tenantId: "tenant",
            walletNonce: "expected",
            requestId: "presentation",
            createdAt: SESSION_CREATED_AT,
            consumed: false,
            redirectUri: options.redirectUri,
            parsedWebhook: options.parsedWebhook,
            webhookEndpointId: options.webhookEndpointId,
            responseEncryptionPrivateJwk: { kty: "oct", k: "secret" },
        };
        const update = vi.fn().mockResolvedValue(true);
        const updateForTenant = vi.fn();
        const announce = vi.fn();
        const publish = vi.fn().mockResolvedValue({});
        const logFlowError = vi.fn();
        const resolveWebhookFromEndpoint = vi.fn().mockResolvedValue(undefined);
        const getPresentationConfig = vi
            .fn()
            .mockResolvedValue({ webhookEndpointId: "config-endpoint" });
        const decrypt = vi.fn().mockResolvedValue({
            error: "access_denied",
            error_description: "User declined",
            state: "expected",
        });
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                resolveSessionByNonce: vi.fn().mockResolvedValue(session),
                logger: { debug: vi.fn(), warn: vi.fn() },
                traceService: { getSpan: () => undefined },
                encryptionService: { decryptJweWithPrivateJwk: decrypt },
                parseAuthorizationResponse: new ParseAuthorizationResponse(),
                auditLogger: { logFlowError, logRefusedRequest: vi.fn() },
                presentationConfigService: { getPresentationConfig },
                resolveWebhookFromEndpoint,
                failPresentationResponse: new FailPresentationResponse(
                    { updateForTenant, updateIfUnconsumed: update },
                    { announce },
                    { publish },
                ),
            },
        );
        return {
            service,
            session,
            update,
            updateForTenant,
            announce,
            publish,
            logFlowError,
            resolveWebhookFromEndpoint,
            getPresentationConfig,
            decrypt,
        };
    }

    const walletOutcome = {
        result: "failed",
        source: "wallet",
        error: "access_denied",
        message: "Wallet error: access_denied: User declined",
        description: "User declined",
    };

    it.each([
        [
            "plain",
            { error: "access_denied", error_description: "User declined" },
        ],
        ["encrypted", { response: "encrypted" }],
    ])(
        "marks the session failed and returns without an exception for a %s error response",
        async (_kind, body) => {
            const { service, update, updateForTenant, announce, publish } =
                createService();

            await expect(
                service.getResponse(body, "expected"),
            ).resolves.toEqual({});
            expect(update).toHaveBeenCalledExactlyOnceWith(
                "tenant",
                "session",
                {
                    status: "failed",
                    errorReason: "Wallet error: access_denied: User declined",
                    failureCode: "access_denied",
                    outcome: walletOutcome,
                    responseEncryptionPrivateJwk: null,
                },
            );
            expect(updateForTenant).not.toHaveBeenCalled();
            expect(announce).toHaveBeenCalledExactlyOnceWith(
                {
                    id: "session",
                    tenantId: "tenant",
                    requestId: "presentation",
                    createdAt: SESSION_CREATED_AT,
                },
                "failed",
                "access_denied",
            );
            // No webhook configured on the session or the presentation config.
            expect(publish).not.toHaveBeenCalled();
        },
    );

    it("returns the redirect_uri with the wallet error for an encrypted error response", async () => {
        const { service } = createService({
            redirectUri: "https://client.example/complete/{sessionId}",
        });

        await expect(
            service.getResponse({ response: "encrypted" }, "expected"),
        ).resolves.toEqual({
            redirect_uri:
                "https://client.example/complete/session?error=access_denied&error_description=User%20declined",
        });
    });

    it("rejects an error response that also carries a vp_token and leaves the session open", async () => {
        const { service, decrypt, update, updateForTenant, publish } =
            createService();
        decrypt.mockResolvedValue({
            error: "access_denied",
            vp_token: { credential: ["vp"] },
            state: "expected",
        });

        const error = await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.message).toMatch(/^Invalid authorization response: /);
        expect(update).not.toHaveBeenCalled();
        expect(updateForTenant).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });

    it("does not overwrite a session a concurrent presentation already completed", async () => {
        const { service, update, announce, publish } = createService({
            parsedWebhook: webhook,
        });
        update.mockResolvedValue(false);

        const error = await service
            .getResponse({ error: "access_denied" }, "expected")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(announce).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });

    it("reports the declined presentation to the webhook without credentials", async () => {
        const { service, session, publish } = createService({
            parsedWebhook: webhook,
        });

        await expect(
            service.getResponse({ response: "encrypted" }, "expected"),
        ).resolves.toEqual({});
        expect(publish).toHaveBeenCalledExactlyOnceWith({
            webhook,
            session,
            status: "failed",
            outcome: walletOutcome,
        });
    });

    it("resolves the webhook endpoint of the presentation config like the success path", async () => {
        const {
            service,
            publish,
            resolveWebhookFromEndpoint,
            getPresentationConfig,
        } = createService();
        resolveWebhookFromEndpoint.mockResolvedValue(webhook);

        await service.getResponse({ error: "access_denied" }, "expected");

        expect(getPresentationConfig).toHaveBeenCalledWith(
            "presentation",
            "tenant",
        );
        expect(resolveWebhookFromEndpoint).toHaveBeenCalledWith(
            "config-endpoint",
            "tenant",
        );
        expect(publish).toHaveBeenCalledOnce();
    });

    it("uses a redirectUri returned by the webhook for the error redirect", async () => {
        const { service, publish } = createService({
            redirectUri: "https://client.example/complete/{sessionId}",
            parsedWebhook: webhook,
        });
        publish.mockResolvedValue({
            redirectUri: "https://override.example/declined/{sessionId}?a=1",
        });

        await expect(
            service.getResponse({ error: "access_denied" }, "expected"),
        ).resolves.toEqual({
            redirect_uri:
                "https://override.example/declined/session?a=1&error=access_denied",
        });
    });

    it("answers a declined presentation without an unusable redirect", async () => {
        const { service, update } = createService({
            redirectUri: "file:///done",
        });

        await expect(
            service.getResponse({ error: "access_denied" }, "expected"),
        ).resolves.toEqual({});
        expect(update).toHaveBeenCalledOnce();
    });

    it("keeps the failed session and the 200 answer when webhook delivery fails", async () => {
        const { service, update, publish, logFlowError } = createService({
            parsedWebhook: webhook,
        });
        publish.mockRejectedValue(new Error("webhook down"));

        await expect(
            service.getResponse({ error: "access_denied" }, "expected"),
        ).resolves.toEqual({});
        expect(update).toHaveBeenCalledOnce();
        expect(logFlowError.mock.calls[0][3]).toEqual({ refused: true });
        expect(logFlowError).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ message: "webhook down" }),
            { action: "webhook_callback" },
        );
    });

    it("still records the failure when the webhook cannot be resolved", async () => {
        const { service, update, publish, getPresentationConfig } =
            createService();
        getPresentationConfig.mockRejectedValue(new Error("config deleted"));

        await expect(
            service.getResponse({ error: "access_denied" }, "expected"),
        ).resolves.toEqual({});
        expect(update).toHaveBeenCalledOnce();
        expect(publish).not.toHaveBeenCalled();
    });
});

describe("OID4VP verification failure reporting", () => {
    const webhook = {
        url: "https://webhook.example/result",
        auth: { type: "none" as const },
    };

    function createService(failure: unknown, redirectUri?: string) {
        const session = {
            id: "session",
            tenantId: "tenant",
            walletNonce: "expected",
            requestId: "presentation",
            consumed: false,
            redirectUri,
            parsedWebhook: webhook,
            responseEncryptionPrivateJwk: { kty: "oct", k: "secret" },
        };
        const update = vi.fn().mockResolvedValue(true);
        const publish = vi.fn().mockResolvedValue({});
        const logFlowError = vi.fn();
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                resolveSessionByNonce: vi.fn().mockResolvedValue(session),
                logger: { debug: vi.fn(), warn: vi.fn(), assign: vi.fn() },
                traceService: { getSpan: () => undefined },
                encryptionService: {
                    decryptJweWithPrivateJwk: vi.fn().mockResolvedValue({
                        vp_token: { mdl: ["device-response"] },
                        state: "expected",
                    }),
                },
                parseAuthorizationResponse: new ParseAuthorizationResponse(),
                settings: { logDecryptedResponse: false },
                presentationConfigService: {
                    getPresentationConfig: vi.fn().mockResolvedValue({}),
                },
                // The real verifyPresentation maps the use case error.
                verifyPresentationResponse: {
                    execute: vi.fn().mockRejectedValue(failure),
                },
                auditLogger: {
                    logFlowStart: vi.fn(),
                    logCredentialVerification: vi.fn(),
                    logFlowError,
                },
                failPresentationResponse: new FailPresentationResponse(
                    { updateIfUnconsumed: update },
                    { announce: vi.fn() },
                    { publish },
                ),
            },
        );
        return { service, session, update, publish, logFlowError };
    }

    it("classifies mDOC verification failures into failureCode and the per-credential outcome", async () => {
        const { service, session, update, publish, logFlowError } =
            createService(
                new CredentialVerificationFailedError(
                    "mdl",
                    {
                        type: "trust_chain_not_trusted",
                        reason: "CN=Issuer is not in the configured list",
                        message:
                            'mDOC verification failed for credential "mdl": certificate chain does not match any trusted entity',
                    },
                    { format: "mso_mdoc", docType: "org.iso.18013.5.1.mDL" },
                ),
            );

        const error = await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        const message = "The credential issuer is not in the trusted list.";
        const outcome = {
            result: "failed",
            source: "verifier",
            error: "trust_chain_not_trusted",
            message,
            credentials: [
                {
                    id: "mdl",
                    format: "mso_mdoc",
                    docType: "org.iso.18013.5.1.mDL",
                    verified: false,
                    error: "trust_chain_not_trusted",
                    message,
                },
            ],
        };
        expect(update).toHaveBeenCalledExactlyOnceWith("tenant", "session", {
            status: "failed",
            errorReason: message,
            failureCode: "trust_chain_not_trusted",
            responseEncryptionPrivateJwk: null,
            outcome,
        });
        // The verbose reason stays in the audit log.
        expect(logFlowError).toHaveBeenCalledWith(
            expect.anything(),
            new Error("CN=Issuer is not in the configured list"),
            {
                action: "process_presentation_response",
                errorCode: "trust_chain_not_trusted",
            },
            { refused: true },
        );
        expect(publish).toHaveBeenCalledExactlyOnceWith({
            webhook,
            session,
            status: "failed",
            outcome,
        });
    });

    it("falls back to verification_error for an unclassified credential failure", async () => {
        const { service, update } = createService(
            new CredentialVerificationFailedError(
                "mdl",
                { message: "mDOC verification failed" },
                { format: "mso_mdoc" },
            ),
        );

        await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch(() => undefined);

        expect(update.mock.calls[0][2]).toMatchObject({
            failureCode: "verification_error",
            outcome: {
                error: "verification_error",
                credentials: [
                    { id: "mdl", verified: false, error: "verification_error" },
                ],
            },
        });
    });

    it("reports claim value mismatches with the claim_value_mismatch code", async () => {
        const { service, session, update, publish, logFlowError } =
            createService(
                new IncompletePresentationError(
                    claimValueMismatchViolation("pid", [
                        "age_equal_or_over.18",
                    ]),
                ),
            );

        const error = await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        // Names the claim path, never the disclosed value.
        const message =
            "Disclosed claim values do not match the requested values for credential 'pid': age_equal_or_over.18";
        const outcome = {
            result: "failed",
            source: "verifier",
            error: "claim_value_mismatch",
            message,
        };
        expect(update).toHaveBeenCalledExactlyOnceWith("tenant", "session", {
            status: "failed",
            errorReason: message,
            failureCode: "claim_value_mismatch",
            responseEncryptionPrivateJwk: null,
            outcome,
        });
        expect(logFlowError).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            {
                action: "process_presentation_response",
                errorCode: "claim_value_mismatch",
            },
            { refused: true },
        );
        expect(publish).toHaveBeenCalledExactlyOnceWith({
            webhook,
            session,
            status: "failed",
            outcome,
        });
    });

    it("keeps missing claims without a failure code", async () => {
        const { service, update } = createService(
            new IncompletePresentationError(
                missingClaimsViolation("pid", ["given_name"]),
            ),
        );

        await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch(() => undefined);

        const message =
            "Missing required claims for credential 'pid': given_name";
        expect(update.mock.calls[0][2]).toEqual({
            status: "failed",
            errorReason: message,
            responseEncryptionPrivateJwk: null,
            outcome: { result: "failed", source: "verifier", message },
        });
    });

    it.each([
        [
            "an unavailable trust list",
            new CredentialVerificationFailedError(
                "mdl",
                { type: "trust_list_unavailable", reason: "x", message: "x" },
                { format: "mso_mdoc" },
            ),
            false,
        ],
        [
            "an invalid presentation configuration",
            new InvalidTrustedAuthoritiesError("x"),
            false,
        ],
        [
            "a credential nobody asked for",
            new UnknownPresentedCredentialError("x"),
            true,
        ],
    ])("logs %s by who is at fault", async (_name, failure, refused) => {
        const { service, logFlowError } = createService(failure);
        await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch(() => undefined);
        expect(logFlowError.mock.lastCall?.[3]).toEqual({ refused });
    });

    it("keeps unclassified errors without a failure code", async () => {
        const { service, update, logFlowError } = createService(
            new Error("boom"),
        );

        await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch(() => undefined);

        expect(update.mock.calls[0][2]).toEqual({
            status: "failed",
            errorReason: "Presentation validation failed: boom",
            responseEncryptionPrivateJwk: null,
            outcome: {
                result: "failed",
                source: "verifier",
                message: "Presentation validation failed: boom",
            },
        });
        expect(logFlowError.mock.lastCall?.[3]).toEqual({ refused: false });
    });

    it("uses a redirectUri returned by the failure webhook and keeps HTTP 400", async () => {
        const { service, publish } = createService(
            new Error("boom"),
            "https://client.example/complete/{sessionId}",
        );
        publish.mockResolvedValue({
            redirectUri: "https://override.example/failed",
        });

        const error = await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.getResponse()).toEqual({
            redirect_uri: `https://override.example/failed?error=invalid_request&error_description=${encodeURIComponent("Presentation validation failed: boom")}`,
        });
    });

    it("answers a failed verification with 400 and without an unusable redirect", async () => {
        const { service, publish } = createService(
            new Error("boom"),
            "https://client.example/done",
        );
        publish.mockResolvedValue({ redirectUri: "/failed" });

        const error = await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.getResponse()).toEqual({});
    });

    it("keeps the failed session when the failure webhook cannot be delivered", async () => {
        const { service, update, publish, logFlowError } = createService(
            new Error("boom"),
        );
        publish.mockRejectedValue(new Error("webhook down"));

        const error = await service
            .getResponse({ response: "encrypted" }, "expected")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.getResponse()).toEqual({});
        expect(update).toHaveBeenCalledOnce();
        expect(logFlowError).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ message: "webhook down" }),
            { action: "webhook_callback" },
        );
    });
});

describe("OID4VP expired or finished requests", () => {
    function createService(session: Record<string, unknown>) {
        const decrypt = vi.fn();
        const fail = vi.fn();
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                resolveSessionByNonce: vi.fn().mockResolvedValue({
                    id: "session",
                    tenantId: "tenant",
                    requestId: "presentation",
                    consumed: false,
                    status: SessionStatus.Active,
                    ...session,
                }),
                logger: { debug: vi.fn() },
                traceService: { getSpan: () => undefined },
                encryptionService: { decryptJweWithPrivateJwk: decrypt },
                failPresentationResponse: { execute: fail },
            },
        );
        return { service, decrypt, fail };
    }

    it.each([
        [
            "past its expiry",
            { expiresAt: new Date(Date.now() - 1000) },
            "The session has expired",
        ],
        [
            "already expired",
            { status: SessionStatus.Expired },
            "The session has expired",
        ],
        [
            "already failed",
            { status: SessionStatus.Failed },
            "The session is already failed",
        ],
    ])(
        "rejects a response to a request %s without touching the session",
        async (_case, session, message) => {
            const { service, decrypt, fail } = createService(session);

            const error = await service
                .getResponse({ response: "encrypted" }, "nonce")
                .catch((error) => error);

            expect(error.getStatus()).toBe(400);
            expect(error.message).toBe(message);
            expect(decrypt).not.toHaveBeenCalled();
            expect(fail).not.toHaveBeenCalled();
        },
    );

    it("maps an expired request object fetch to HTTP 400", async () => {
        const { service } = createService({});
        Object.assign(service, {
            retrievePresentationRequest: {
                execute: vi
                    .fn()
                    .mockRejectedValue(
                        new SessionNotUsable(SessionStatus.Expired),
                    ),
            },
        });

        const error = await service
            .getAuthorizationRequest("nonce")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.message).toBe("The session has expired");
    });
});

describe("OID4VP result of a verified presentation in the session log", () => {
    it.each([
        ["sent", {}, true],
        [
            "not sent",
            {
                publicationFailed: true,
                publicationError: new Error("webhook down"),
            },
            false,
        ],
    ])("shows that it was %s", async (_case, processed, webhookSent) => {
        const auditLogger = {
            logFlowStart: vi.fn(),
            logFlowComplete: vi.fn(),
            logFlowError: vi.fn(),
            logCredentialVerification: vi.fn(),
        };
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                resolveSessionByNonce: vi.fn().mockResolvedValue({
                    id: "session",
                    tenantId: "tenant",
                    requestId: "presentation",
                    consumed: false,
                    status: SessionStatus.Active,
                    parsedWebhook: { url: "https://rp.example/result" },
                }),
                logger: { debug: vi.fn(), warn: vi.fn() },
                settings: {},
                traceService: { getSpan: () => undefined },
                encryptionService: {
                    decryptJweWithPrivateJwk: vi
                        .fn()
                        .mockResolvedValue({ vp_token: {} }),
                },
                parseAuthorizationResponse: { execute: () => ({}) },
                presentationConfigService: {
                    getPresentationConfig: vi.fn().mockResolvedValue({}),
                },
                verifyPresentation: vi
                    .fn()
                    .mockResolvedValue([{ id: "pid", values: [] }]),
                processVerifiedPresentation: {
                    execute: vi.fn().mockResolvedValue(processed),
                },
                auditLogger,
            },
        );

        await service.getResponse({ response: "encrypted" }, "nonce");

        expect(auditLogger.logFlowComplete).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ sessionId: "session" }),
            { credentialCount: 1, webhookSent },
        );
        expect(auditLogger.logFlowError).toHaveBeenCalledTimes(
            webhookSent ? 0 : 1,
        );
    });
});

describe("OID4VP encrypted response rejection", () => {
    function createService(decryptError: unknown) {
        const logRefusedRequest = vi.fn();
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                resolveSessionByNonce: vi.fn().mockResolvedValue({
                    id: "session",
                    tenantId: "tenant",
                    requestId: "presentation",
                    consumed: false,
                    status: SessionStatus.Active,
                }),
                logger: { debug: vi.fn() },
                traceService: { getSpan: () => undefined },
                encryptionService: {
                    decryptJweWithPrivateJwk: vi
                        .fn()
                        .mockRejectedValue(decryptError),
                },
                auditLogger: { logRefusedRequest },
            },
        );
        return { service, logRefusedRequest };
    }

    it("answers a rejected JWE with HTTP 400", async () => {
        const rejected = new EncryptedResponseRejectedError(
            new joseErrors.JWTClaimValidationFailed(
                '"nbf" claim timestamp check failed',
                {},
                "nbf",
                "check_failed",
            ),
        );
        const { service, logRefusedRequest } = createService(rejected);

        const error = await service
            .getResponse({ response: "encrypted" }, "nonce")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.message).toBe(
            'Could not decrypt the authorization response: "nbf" claim timestamp check failed',
        );
        // The session stays open, so only its log shows the refusal.
        expect(logRefusedRequest).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ sessionId: "session" }),
            error,
        );
    });

    it.each([
        [
            "without response",
            {},
            undefined,
            "Missing response field in authorization response",
        ],
        ["that is malformed", { response: "encrypted" }, {}, undefined],
    ])("logs a response %s", async (_case, body, decrypted, message) => {
        const { service, logRefusedRequest } = createService(undefined);
        Object.assign(service as any, {
            encryptionService: {
                decryptJweWithPrivateJwk: vi.fn().mockResolvedValue(decrypted),
            },
            parseAuthorizationResponse: new ParseAuthorizationResponse(),
        });

        const error = await service
            .getResponse(body as any, "nonce")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        if (message) expect(error.message).toBe(message);
        expect(logRefusedRequest).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ sessionId: "session" }),
            error,
        );
    });

    it("keeps other decryption failures as server errors", async () => {
        const keyLookupFailure = new Error("database unavailable");
        const { service } = createService(keyLookupFailure);

        await expect(
            service.getResponse({ response: "encrypted" }, "nonce"),
        ).rejects.toBe(keyLookupFailure);
    });

    // direct_post.jwt and dc_api.jwt responses reach the same getResponse,
    // so one response mode covers both.
    describe("with the encryption the request advertised", () => {
        const encryptionService = new EncryptionService(
            {} as KeyChainService,
            { getOrThrow: () => 5 } as unknown as ConfigService,
        );
        const decrypted = new Error("decrypted and parsed");

        async function respond(header: { alg: string; enc: string }) {
            const { publicJwk, privateJwk } =
                await encryptionService.generateEphemeralEncryptionKeyPair();
            const service = Object.assign(
                Object.create(Oid4vpService.prototype) as Oid4vpService,
                {
                    resolveSessionByNonce: vi.fn().mockResolvedValue({
                        id: "session",
                        tenantId: "tenant",
                        requestId: "presentation",
                        consumed: false,
                        status: SessionStatus.Active,
                        responseEncryptionPrivateJwk: privateJwk,
                    }),
                    logger: { debug: vi.fn() },
                    traceService: { getSpan: () => undefined },
                    encryptionService,
                    auditLogger: { logRefusedRequest: vi.fn() },
                    parseAuthorizationResponse: {
                        execute: vi.fn().mockReturnValue({
                            vp_token: {},
                        }),
                    },
                    settings: {},
                    presentationConfigService: {
                        // Stops the flow once the response is decrypted
                        // and parsed.
                        getPresentationConfig: vi
                            .fn()
                            .mockRejectedValue(decrypted),
                    },
                },
            );
            // jose refuses a JWK whose alg differs from the header.
            const response = await new EncryptJWT({ vp_token: {} })
                .setProtectedHeader(header)
                .encrypt({ ...publicJwk, alg: header.alg });
            return service.getResponse({ response }, "nonce");
        }

        it.each(ENCRYPTED_RESPONSE_ENC_VALUES_SUPPORTED)(
            "decrypts a response with alg ECDH-ES and enc %s",
            async (enc) => {
                await expect(respond({ alg: "ECDH-ES", enc })).rejects.toBe(
                    decrypted,
                );
            },
        );

        it.each([
            ["alg ECDH-ES+A128KW", { alg: "ECDH-ES+A128KW", enc: "A128GCM" }],
            ["alg ECDH-ES+A256KW", { alg: "ECDH-ES+A256KW", enc: "A256GCM" }],
            ["enc A128CBC-HS256", { alg: "ECDH-ES", enc: "A128CBC-HS256" }],
        ])(
            "answers a response with %s, which the request did not advertise, with HTTP 400",
            async (_case, header) => {
                const error = await respond(header).catch((error) => error);

                expect(error.getStatus()).toBe(400);
                expect(error.message).toMatch(
                    /^Could not decrypt the authorization response: "(alg|enc)" .* not allowed$/,
                );
            },
        );
    });
});

describe("OID4VP request creation", () => {
    const requester = { type: "client", clientId: "shop" } as const;
    let events: Record<
        "record" | "recordQuietly" | "keyedDigest",
        ReturnType<typeof vi.fn>
    >;

    function createService(
        updateForTenant: ReturnType<typeof vi.fn>,
        presentationConfig: Record<string, unknown> = {
            allowedOrigins: ["https://rp"],
        },
    ) {
        events = {
            record: vi.fn().mockResolvedValue(undefined),
            recordQuietly: vi.fn(),
            keyedDigest: vi.fn().mockResolvedValue("hmac-sha-256:config"),
        };
        return Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                presentationConfigService: {
                    getPresentationConfig: vi.fn().mockResolvedValue({
                        dcql_query: { credentials: [] },
                        ...presentationConfig,
                    }),
                },
                certService: {
                    find: vi.fn().mockResolvedValue({ keyId: "access-a" }),
                    getCertHash: vi.fn().mockReturnValue("hash"),
                },
                settings: { publicUrl: "https://verifier.example" },
                resolveWebhookFromEndpoint: vi
                    .fn()
                    .mockResolvedValue(undefined),
                createSession: {
                    execute: vi.fn(async (data: { id: string }) => data),
                },
                createAuthorizationRequest: vi
                    .fn()
                    .mockResolvedValue("signed.request.object"),
                sessionStore: { updateForTenant },
                federationIdentity: {
                    forTenant: vi.fn().mockResolvedValue({
                        entityId: "https://verifier.example/issuers/tenant",
                        includeTrustChain: false,
                    }),
                },
                evidence: new RecordPresentationEvidence(events),
            },
        );
    }

    it("records the request once its request object is stored, before the offer is returned", async () => {
        const writes: string[] = [];
        const service = createService(
            vi.fn(async () => {
                writes.push("stored");
            }),
        );
        events.record.mockImplementation(async () => {
            writes.push("recorded");
        });
        const request = () =>
            service.createRequest(
                "presentation",
                { reference: "case-42" },
                "tenant",
                false,
                undefined,
                requester,
            );

        const offer = await request();

        expect(writes).toEqual(["stored", "recorded"]);
        expect(
            (service as any).createSession.execute.mock.calls[0][0].createdBy,
        ).toBe("client:shop");
        const [event] = events.record.mock.calls[0];
        expect(event).toMatchObject({
            type: "presentation.requested",
            sessionId: offer.session,
            details: {
                protocol: "openid4vp",
                requestedBy: { type: "client", clientId: "shop" },
            },
        });
        // No evidence, no request.
        events.record.mockRejectedValue(new Error("register down"));
        await expect(request()).rejects.toThrow("register down");
    });

    it("leaves the evidence of an existing session to the authorization that created it", async () => {
        const service = createService(vi.fn().mockResolvedValue(undefined));

        await service.createRequest(
            "presentation",
            { session: "existing" },
            "tenant",
            false,
        );

        expect(events.record).not.toHaveBeenCalled();
    });

    it("creates no session without its requester, which would leave no evidence", async () => {
        const service = createService(vi.fn());

        await expect(
            service.createRequest("presentation", {}, "tenant", false),
        ).rejects.toThrow("needs its requester");
        expect((service as any).createSession.execute).not.toHaveBeenCalled();
    });

    it("reads a configured endpoint as a stored webhook of its tenant", async () => {
        const findOneBy = vi.fn().mockResolvedValue({
            tenantId: "tenant",
            url: "https://results.example",
            auth: { type: "none" },
        });
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            { webhookEndpointRepo: { findOneBy } },
        );

        const webhook = await (
            service as unknown as {
                resolveWebhookFromEndpoint(
                    id: string,
                    tenantId: string,
                ): Promise<unknown>;
            }
        ).resolveWebhookFromEndpoint("results", "tenant");

        expect(findOneBy).toHaveBeenCalledWith({
            id: "results",
            tenantId: "tenant",
        });
        // Its API key may be a secret reference of the tenant.
        expect(webhook).toEqual({
            url: "https://results.example",
            auth: { type: "none" },
            storedAs: { kind: "WebhookEndpoint", tenantId: "tenant" },
        });
    });

    it("keeps only the endpoint ID of a configured webhook with the session", async () => {
        const service = createService(vi.fn().mockResolvedValue(undefined), {
            allowedOrigins: ["https://rp"],
            webhookEndpointId: "results",
        });

        await service.createRequest(
            "presentation",
            {},
            "tenant",
            false,
            undefined,
            requester,
        );

        const execute = (
            service as unknown as {
                createSession: { execute: ReturnType<typeof vi.fn> };
            }
        ).createSession.execute;
        const [values] = execute.mock.calls[0];
        expect(values.webhookEndpointId).toBe("results");
        expect(values.parsedWebhook).toBeUndefined();
    });

    it("uses the tenant's federation entity id for clientIdScheme openid_federation", async () => {
        const service = createService(vi.fn().mockResolvedValue(undefined));

        const offer = await service.createRequest(
            "presentation",
            { clientIdScheme: "openid_federation" },
            "tenant",
            false,
            undefined,
            requester,
        );

        expect(new URLSearchParams(offer.uri).get("client_id")).toBe(
            "openid_federation:https://verifier.example/issuers/tenant",
        );
    });

    it("refuses clientIdScheme openid_federation for a stored entity id that is no Entity Identifier", async () => {
        const service = createService(vi.fn().mockResolvedValue(undefined));
        (
            service as unknown as {
                federationIdentity: { forTenant: ReturnType<typeof vi.fn> };
            }
        ).federationIdentity.forTenant.mockResolvedValue({
            entityId: "verifier",
            includeTrustChain: false,
            entityIdProblem: "federation.entityId 'verifier' is not a URL",
        });

        const error = await service
            .createRequest(
                "presentation",
                { clientIdScheme: "openid_federation" },
                "tenant",
                false,
                undefined,
                requester,
            )
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.message).toContain(
            "federation.entityId 'verifier' is not a URL",
        );
    });

    it("refuses clientIdScheme openid_federation without a federation verifier entity", async () => {
        const service = createService(vi.fn().mockResolvedValue(undefined));
        (
            service as unknown as {
                federationIdentity: { forTenant: ReturnType<typeof vi.fn> };
            }
        ).federationIdentity.forTenant.mockResolvedValue(undefined);

        const error = await service
            .createRequest(
                "presentation",
                { clientIdScheme: "openid_federation" },
                "tenant",
                false,
                undefined,
                requester,
            )
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.message).toContain("openid_credential_verifier");
    });

    describe("transaction data references", () => {
        const dcql_query = {
            credentials: [
                { id: "pid", format: "dc+sd-jwt" },
                { id: "mdl", format: "mso_mdoc" },
            ],
        };
        const entry = (credential_ids: string[]) => ({
            type: "urn:eudi:sca:account_access:1",
            credential_ids,
            payload: { transaction_id: "t-1" },
        });

        it("refuses request transaction data naming an id outside the DCQL query", async () => {
            const service = createService(vi.fn(), { dcql_query });

            const error = await service
                .createRequest(
                    "presentation",
                    { transaction_data: [entry(["pid", "card"])] },
                    "tenant",
                    false,
                    undefined,
                    requester,
                )
                .catch((error) => error);

            expect(error.getStatus()).toBe(400);
            expect(error.message).toBe(
                "transaction_data[0].credential_ids names ids that are not in the DCQL query: card",
            );
        });

        it("refuses configured transaction data that references an mdoc query", async () => {
            const service = createService(vi.fn(), {
                dcql_query,
                transaction_data: [entry(["mdl"])],
            });

            const error = await service
                .createRequest(
                    "presentation",
                    {},
                    "tenant",
                    false,
                    undefined,
                    requester,
                )
                .catch((error) => error);

            expect(error.getStatus()).toBe(400);
            expect(error.message).toContain(
                "transaction_data[0].credential_ids names credential queries that are not dc+sd-jwt: mdl",
            );
        });

        it("checks request transaction data instead of the configured list it replaces", async () => {
            const service = createService(
                vi.fn().mockResolvedValue(undefined),
                {
                    dcql_query,
                    transaction_data: [entry(["mdl"])],
                },
            );
            const createSession = (
                service as unknown as {
                    createSession: { execute: ReturnType<typeof vi.fn> };
                }
            ).createSession.execute;

            await service.createRequest(
                "presentation",
                { transaction_data: [entry(["pid"])] },
                "tenant",
                false,
                undefined,
                requester,
            );

            expect(createSession).toHaveBeenCalledWith(
                expect.objectContaining({
                    transaction_data: [entry(["pid"])],
                }),
            );
        });
    });

    it("returns the offer only after the request object is stored", async () => {
        let storeRequestObject!: () => void;
        const updateForTenant = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    storeRequestObject = resolve;
                }),
        );
        const service = createService(updateForTenant);

        let settled = false;
        const offer = service
            .createRequest(
                "presentation",
                {},
                "tenant",
                true,
                "https://rp",
                requester,
            )
            .finally(() => {
                settled = true;
            });

        await vi.waitFor(() => expect(updateForTenant).toHaveBeenCalled());
        const [, sessionId] = updateForTenant.mock.calls[0] as unknown[];
        expect(updateForTenant).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            sessionId,
            { requestObject: "signed.request.object" },
        );
        await new Promise((resolve) => setImmediate(resolve));
        expect(settled).toBe(false);

        storeRequestObject();
        await expect(offer).resolves.toMatchObject({ session: sessionId });
    });

    it("rejects the offer when the request object cannot be stored", async () => {
        const updateForTenant = vi
            .fn()
            .mockRejectedValue(new Error("database unavailable"));
        const service = createService(updateForTenant);

        await expect(
            service.createRequest(
                "presentation",
                {},
                "tenant",
                true,
                "https://rp",
                requester,
            ),
        ).rejects.toThrow("database unavailable");
        expect(updateForTenant).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            expect.any(String),
            { requestObject: "signed.request.object" },
        );
    });

    it("binds a DC API session to the requested allowed origin", async () => {
        const service = createService(vi.fn().mockResolvedValue(undefined), {
            allowedOrigins: ["https://shop.example", "https://rp"],
        });

        await service.createRequest(
            "presentation",
            {},
            "tenant",
            true,
            "https://rp/checkout",
            requester,
        );

        expect(
            (service as unknown as { createSession: { execute: unknown } })
                .createSession.execute,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                useDcApi: true,
                browserOrigin: "https://rp",
            }),
        );
    });

    it.each([
        [
            "without expected_origin and allowedOrigins",
            {},
            undefined,
            'Presentation config "presentation" needs expected_origin',
        ],
        [
            "for an origin it does not list",
            { allowedOrigins: ["https://rp"] },
            "https://evil.example",
            'Presentation config "presentation" does not allow the origin https://evil.example',
        ],
        [
            "without an origin while several are allowed",
            { allowedOrigins: ["https://rp", "https://shop.example"] },
            undefined,
            "set expected_origin",
        ],
    ])(
        "refuses a DC API request %s",
        async (_case, presentationConfig, origin, message) => {
            const updateForTenant = vi.fn();
            const service = createService(updateForTenant, presentationConfig);

            const error = await service
                .createRequest(
                    "presentation",
                    {},
                    "tenant",
                    true,
                    origin,
                    requester,
                )
                .catch((error) => error);

            expect(error.getStatus()).toBe(400);
            expect(error.message).toContain(message);
            expect(
                (service as unknown as { createSession: { execute: unknown } })
                    .createSession.execute,
            ).not.toHaveBeenCalled();
        },
    );

    it("binds an existing session to the allowed origin of a DC API request", async () => {
        const updateForTenant = vi.fn().mockResolvedValue(undefined);
        const service = createService(updateForTenant);

        await service.createRequest(
            "presentation",
            { session: "existing" },
            "tenant",
            true,
            "https://rp",
        );

        expect(updateForTenant).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            "existing",
            expect.objectContaining({
                useDcApi: true,
                browserOrigin: "https://rp",
            }),
        );
    });

    it("binds a DC API session to any origin without allowedOrigins", async () => {
        const service = createService(vi.fn().mockResolvedValue(undefined), {});

        await service.createRequest(
            "presentation",
            {},
            "tenant",
            true,
            "https://shop.example",
            requester,
        );

        expect(
            (service as unknown as { createSession: { execute: unknown } })
                .createSession.execute,
        ).toHaveBeenCalledWith(
            expect.objectContaining({ browserOrigin: "https://shop.example" }),
        );
    });

    it("ignores the origin of uri requests", async () => {
        const service = createService(vi.fn().mockResolvedValue(undefined), {});

        await service.createRequest(
            "presentation",
            {},
            "tenant",
            false,
            "https://evil.example",
            requester,
        );

        expect(
            (service as unknown as { createSession: { execute: unknown } })
                .createSession.execute,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                useDcApi: false,
                browserOrigin: undefined,
            }),
        );
    });

    it("stores the access key chain of the client_id on a new session", async () => {
        const service = createService(vi.fn().mockResolvedValue(undefined));

        await service.createRequest(
            "presentation",
            {},
            "tenant",
            false,
            undefined,
            requester,
        );

        expect(
            (service as unknown as { createSession: { execute: unknown } })
                .createSession.execute,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                clientId: "x509_hash:hash",
                accessKeyChainId: "access-a",
            }),
        );
    });

    it("stores the access key chain of the client_id on an existing session", async () => {
        const updateForTenant = vi.fn().mockResolvedValue(undefined);
        const service = createService(updateForTenant);

        await service.createRequest(
            "presentation",
            { session: "existing" },
            "tenant",
            false,
        );

        expect(updateForTenant).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            "existing",
            expect.objectContaining({
                clientId: "x509_hash:hash",
                accessKeyChainId: "access-a",
            }),
        );
    });
});

describe("OID4VP request object signing key", () => {
    function createService(
        session: Record<string, unknown>,
        presentationConfig: Record<string, unknown> = {},
    ) {
        const find = vi.fn(async ({ keyId }: { keyId?: string }) => ({
            keyId: keyId ?? "current-default",
            crt: [`leaf-of-${keyId ?? "current-default"}`],
        }));
        const getCertChain = vi.fn(({ keyId }: { keyId: string }) => [
            `cert-of-${keyId}`,
        ]);
        const signJWT = vi.fn().mockResolvedValue("signed.request.object");
        const forRequest = vi.fn(
            (config: { registration_cert?: { jwt?: string } | null }) =>
                config.registration_cert?.jwt,
        );
        const federationIdentity = {
            forTenant: vi.fn().mockResolvedValue({
                entityId: "https://verifier.example/issuers/tenant",
                includeTrustChain: false,
            }),
            trustChain: vi.fn().mockResolvedValue(["ec", "statement", "ta"]),
        };
        const service = Object.assign(
            Object.create(Oid4vpService.prototype) as Oid4vpService,
            {
                sessionStore: {
                    getForInternalFlow: vi.fn().mockResolvedValue({
                        id: "session",
                        tenantId: "tenant",
                        requestId: "presentation",
                        walletNonce: "nonce",
                        ...session,
                    }),
                    updateForTenant: vi.fn().mockResolvedValue(undefined),
                },
                traceService: { getSpan: () => undefined },
                auditLogger: {
                    logFlowStart: vi.fn(),
                    logFlowError: vi.fn(),
                },
                settings: {
                    publicUrl: "https://verifier.example",
                    removeTrustedAuthorities: false,
                },
                presentationConfigService: {
                    getPresentationConfig: vi.fn().mockResolvedValue({
                        dcql_query: { credentials: [] },
                        ...presentationConfig,
                    }),
                },
                trustedAuthoritiesService: {
                    transformDcqlTrustedAuthoritiesToAki: vi.fn(
                        async (query: unknown) => query,
                    ),
                },
                encryptionService: {
                    generateEphemeralEncryptionKeyPair: vi
                        .fn()
                        .mockResolvedValue({ publicJwk: {}, privateJwk: {} }),
                    getEncryptionPublicKey: vi.fn().mockResolvedValue({
                        kid: "tenant-encryption",
                        use: "enc",
                    }),
                },
                verifierMetadata: new VerifierMetadataService(
                    new CryptoImplementationService(),
                    {} as never,
                    {} as never,
                ),
                federationIdentity,
                certService: {
                    find,
                    getCertChain,
                    getCertHash: vi.fn(
                        ({ keyId }: { keyId: string }) => `hash-of-${keyId}`,
                    ),
                },
                keyChainService: { signJWT },
                registrationCertificateService: { forRequest },
            },
        );
        return {
            service,
            find,
            signJWT,
            forRequest,
            federationIdentity,
        };
    }

    const federationClientId =
        "openid_federation:https://verifier.example/issuers/tenant";

    it("sends and stores a fresh 256-bit base64url nonce per request", async () => {
        const { service, signJWT } = createService({});
        const update = (
            service as unknown as {
                sessionStore: { updateForTenant: ReturnType<typeof vi.fn> };
            }
        ).sessionStore.updateForTenant;

        await service.createAuthorizationRequest("session");
        await service.createAuthorizationRequest("session");

        const [first, second] = signJWT.mock.calls.map(
            ([payload]) => payload.nonce as string,
        );
        expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(Buffer.from(first, "base64url")).toHaveLength(32);
        expect(second).not.toBe(first);
        expect(update).toHaveBeenCalledWith("tenant", "session", {
            vp_nonce: first,
        });
        expect(update).toHaveBeenCalledWith("tenant", "session", {
            vp_nonce: second,
        });
    });

    it("does not match the registration certificate of a federation request with an access certificate", async () => {
        const { service, forRequest } = createService(
            { clientId: federationClientId, accessKeyChainId: "access-a" },
            { registration_cert: { jwt: "registration.cert.jwt" } },
        );

        await service.createAuthorizationRequest("session");

        expect(forRequest).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            undefined,
            "presentation",
        );
    });

    it.each(["x509_san_dns:verifier.example", "x509_hash:abc"])(
        "signs a request of client %s with the static audience",
        async (clientId) => {
            const { service, signJWT } = createService({ clientId });

            await service.createAuthorizationRequest("session");

            // OpenID4VP 1.0 Section 5.8: never the verifier's own URL.
            expect(signJWT.mock.calls[0][0].aud).toBe(
                "https://self-issued.me/v2",
            );
        },
    );

    it("signs a federation request without x5c and encrypts to the published tenant key", async () => {
        const { service, signJWT } = createService({
            clientId: federationClientId,
            accessKeyChainId: "access-a",
        });

        await service.createAuthorizationRequest("session");

        const [payload, header, , keyId] = signJWT.mock.calls[0];
        expect(payload.client_id).toBe(federationClientId);
        expect(payload.aud).toBe("https://self-issued.me/v2");
        expect(header.x5c).toBeUndefined();
        expect(header.trust_chain).toBeUndefined();
        expect(keyId).toBe("access-a");
        expect(payload.client_metadata.jwks.keys).toEqual([
            { kid: "tenant-encryption", use: "enc" },
        ]);
        const store = (
            service as unknown as {
                sessionStore: { updateForTenant: ReturnType<typeof vi.fn> };
            }
        ).sessionStore.updateForTenant;
        expect(store).not.toHaveBeenCalledWith(
            "tenant",
            "session",
            expect.objectContaining({
                responseEncryptionPrivateJwk: expect.anything(),
            }),
        );
    });

    it("adds the trust chain of the entity when configured", async () => {
        const { service, signJWT, federationIdentity } = createService({
            clientId: federationClientId,
            accessKeyChainId: "access-a",
        });
        federationIdentity.forTenant.mockResolvedValue({
            entityId: "https://verifier.example/issuers/tenant",
            includeTrustChain: true,
        });

        await service.createAuthorizationRequest("session");

        expect(signJWT.mock.calls[0][1].trust_chain).toEqual([
            "ec",
            "statement",
            "ta",
        ]);
        // Only in the JWS header: @openid4vc/openid4vp 0.7 wallets reject the
        // request parameter with an openid_federation: client_id.
        expect(signJWT.mock.calls[0][0].trust_chain).toBeUndefined();
    });

    it("refuses a federation request whose entity is no longer configured", async () => {
        const { service, signJWT, federationIdentity } = createService({
            clientId: federationClientId,
            accessKeyChainId: "access-a",
        });
        federationIdentity.forTenant.mockResolvedValue({
            entityId: "https://other.example",
            includeTrustChain: false,
        });

        await expect(
            service.createAuthorizationRequest("session"),
        ).rejects.toThrow("no longer configured");
        expect(signJWT).not.toHaveBeenCalled();
    });

    it.each([
        [
            "an empty request list replaces the configured one",
            [],
            [{ type: "x" }],
        ],
        ["the configured list is empty", undefined, []],
    ])(
        "sends no transaction_data when %s",
        async (_, sessionTransactionData, configuredTransactionData) => {
            const { service, signJWT } = createService(
                {
                    clientId: "x509_hash:hash-of-access-a",
                    accessKeyChainId: "access-a",
                    transaction_data: sessionTransactionData,
                },
                { transaction_data: configuredTransactionData },
            );

            await service.createAuthorizationRequest("session");

            const [payload] = signJWT.mock.calls[0];
            expect(payload.transaction_data).toBeUndefined();
        },
    );

    it("signs with the access key chain stored with the client_id, not the current default", async () => {
        const { service, find, signJWT } = createService({
            clientId: "x509_hash:hash-of-access-a",
            accessKeyChainId: "access-a",
        });

        await service.createAuthorizationRequest("session");

        expect(find).toHaveBeenCalledWith(
            expect.objectContaining({ keyId: "access-a" }),
        );
        const [payload, header, tenantId, keyId] = signJWT.mock.calls[0];
        expect(payload.client_id).toBe("x509_hash:hash-of-access-a");
        expect(header.x5c).toEqual(["cert-of-access-a"]);
        expect(tenantId).toBe("tenant");
        expect(keyId).toBe("access-a");
    });

    it("hands the configured registration certificate, the request's DCQL query and the signing access certificate to the check and attaches the result", async () => {
        const { service, signJWT, forRequest } = createService(
            {
                clientId: "x509_hash:hash-of-access-a",
                accessKeyChainId: "access-a",
            },
            { registration_cert: { jwt: "registration.cert.jwt" } },
        );

        await service.createAuthorizationRequest("session");

        expect(forRequest).toHaveBeenCalledWith(
            expect.objectContaining({
                registration_cert: { jwt: "registration.cert.jwt" },
            }),
            { credentials: [] },
            "leaf-of-access-a",
            "presentation",
        );
        expect(signJWT.mock.calls[0][0].verifier_info).toEqual([
            expect.objectContaining({ data: "registration.cert.jwt" }),
        ]);
    });

    it("falls back to the presentation configuration's key chain for sessions without a stored one", async () => {
        const { service, signJWT } = createService(
            { clientId: "x509_hash:hash-of-configured" },
            { accessKeyChainId: "configured" },
        );

        await service.createAuthorizationRequest("session");

        expect(signJWT.mock.calls[0][3]).toBe("configured");
    });

    it("signs the origin stored on a DC API session as expected_origins", async () => {
        const { service, signJWT } = createService({
            clientId: "x509_hash:hash-of-access-a",
            accessKeyChainId: "access-a",
            useDcApi: true,
            browserOrigin: "https://shop.example",
        });

        await service.createAuthorizationRequest("session");

        const [payload] = signJWT.mock.calls[0];
        expect(payload.expected_origins).toEqual(["https://shop.example"]);
        expect(payload.response_mode).toBe("dc_api.jwt");
    });

    it("refuses to sign a DC API session without an allowed origin", async () => {
        const { service, signJWT } = createService({
            clientId: "x509_hash:hash-of-access-a",
            accessKeyChainId: "access-a",
            useDcApi: true,
        });

        await expect(
            service.createAuthorizationRequest("session"),
        ).rejects.toThrow("DC API session has no allowed origin");
        expect(signJWT).not.toHaveBeenCalled();
    });

    it("signs no expected_origins for uri sessions", async () => {
        const { service, signJWT } = createService({
            clientId: "x509_hash:hash-of-access-a",
            accessKeyChainId: "access-a",
            useDcApi: false,
            browserOrigin: "https://shop.example",
        });

        await service.createAuthorizationRequest("session");

        expect(signJWT.mock.calls[0][0].expected_origins).toBeUndefined();
    });

    it("announces the mdoc algorithms with the OID4VP 1.0 Appendix B.2.2 parameters", async () => {
        const { service, signJWT } = createService({
            clientId: "x509_hash:hash-of-access-a",
            accessKeyChainId: "access-a",
        });

        await service.createAuthorizationRequest("session");

        expect(
            signJWT.mock.calls[0][0].client_metadata.vp_formats_supported
                .mso_mdoc,
        ).toEqual({
            issuerauth_alg_values: [-7, -35, -36],
            deviceauth_alg_values: [-7, -35, -36, -9, -51, -52],
        });
    });

    it("fails instead of signing with another key chain when the stored one is gone", async () => {
        const { service, find, signJWT } = createService({
            clientId: "x509_hash:hash-of-access-a",
            accessKeyChainId: "access-a",
        });
        find.mockRejectedValueOnce(new Error("Key chain not found"));

        await expect(
            service.createAuthorizationRequest("session"),
        ).rejects.toThrow("Key chain not found");
        expect(find).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ keyId: "access-a" }),
        );
        expect(signJWT).not.toHaveBeenCalled();
    });
});
