import { BadRequestException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RecordPresentationEvidence } from "../presentations/application/record-presentation-evidence.js";
import { InvalidTrustedAuthoritiesError } from "../presentations/ports/trust-list-ref-resolver.js";

// Isolate createOffer's config→session logic from the real CBOR/crypto builders.
vi.mock("./cbor-request", () => ({
    buildEncryptionInfo: vi.fn(() => Buffer.from("ei")),
    buildItemsRequest: vi.fn(() => ({})),
    buildDeviceRequestCbor: vi.fn(() => Buffer.from("dr")),
    buildIsoMdocDcApiTranscript: vi.fn(),
    parseEncryptedResponse: vi.fn(),
    buildReaderAuth: vi.fn(),
}));
vi.mock("./hpke", () => ({ hpkeOpen: vi.fn() }));

import {
    buildIsoMdocDcApiTranscript,
    parseEncryptedResponse,
} from "./cbor-request.js";
import { ISO18013_RESPONSE_DATA_MAX_LENGTH } from "./dto/iso18013-response.dto.js";
import { hpkeOpen } from "./hpke.js";
import { Iso18013Service } from "./iso18013.service.js";

const OVERRIDE_WEBHOOK = {
    url: "https://override.example/hook",
    auth: {
        type: "apiKey",
        config: { headerName: "X-Callback-Secret", value: "s3cret" },
    },
} as any;

const requester = { type: "client", clientId: "shop" } as const;

describe("Iso18013Service.createOffer per-request webhook override", () => {
    let sessionCreate: ReturnType<typeof vi.fn>;
    let record: ReturnType<typeof vi.fn>;
    let service: Iso18013Service;

    beforeEach(() => {
        record = vi.fn().mockResolvedValue(undefined);
        sessionCreate = vi.fn().mockResolvedValue(undefined);
        const presentationConfigService = {
            getPresentationConfig: vi.fn().mockResolvedValue({
                dcql_query: {
                    credentials: [
                        {
                            id: "age",
                            format: "mso_mdoc",
                            meta: { doctype_value: "eu.europa.ec.av.1" },
                            claims: [],
                        },
                    ],
                },
                webhookEndpointId: "endpoint-1",
                readerAuth: false,
                lifeTime: 300,
                allowedOrigins: ["https://origin.example"],
            }),
        };
        const encryptionService = {
            getEncryptionPublicKey: vi
                .fn()
                .mockResolvedValue({ x: "x", y: "y" }),
        };
        const createSession = { execute: sessionCreate };
        const sessionStore = { updateForTenant: vi.fn() };
        const webhookEndpointRepo = {
            findOneBy: vi.fn().mockResolvedValue({
                url: "https://config.example/hook",
            }),
        };

        service = new Iso18013Service(
            presentationConfigService as any,
            createSession as any,
            sessionStore as any,
            encryptionService as any,
            {} as any, // credentialVerifierFormats
            {} as any, // webhookService
            {} as any, // auditLogService
            { getOrThrow: () => "https://eudiplo.example" } as any,
            {} as any, // certService
            {} as any, // keyChainService
            webhookEndpointRepo as any,
            {} as any, // logger
            {} as any, // trustedAuthoritiesService
            {} as any, // changeSessionState
            new RecordPresentationEvidence({
                record,
                recordQuietly: vi.fn(),
                keyedDigest: async () => "hmac-sha-256:config",
            }),
        );
    });

    it("records the one query it sends before it returns the offer", async () => {
        const query = (id: string, element: string) => ({
            id,
            format: "mso_mdoc",
            meta: { doctype_value: "eu.europa.ec.av.1" },
            claims: [
                { path: ["eu.europa.ec.av.1", element], values: ["secret"] },
            ],
        });
        (
            service as any
        ).presentationConfigService.getPresentationConfig.mockResolvedValue({
            id: "req",
            dcql_query: {
                credentials: [
                    query("age", "age_over_18"),
                    query("name", "family_name"),
                ],
            },
            allowedOrigins: ["https://origin.example"],
        });
        const offer = () =>
            service.createOffer(
                "req",
                "tenant",
                "https://origin.example",
                { type: "user", clientId: "web" },
                undefined,
                undefined,
                "case-42",
            );

        const { session } = await offer();

        expect(sessionCreate).toHaveBeenCalledWith(
            expect.objectContaining({ createdBy: "user_via:web" }),
        );
        expect(record).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant",
            type: "presentation.requested",
            sessionId: session,
            details: {
                presentationConfigId: "req",
                configurationDigest: "hmac-sha-256:config",
                protocol: "iso-18013-7",
                requestedBy: { type: "user", clientId: "web" },
                requestedClaims: [
                    {
                        id: "age",
                        format: "mso_mdoc",
                        types: ["eu.europa.ec.av.1"],
                        claims: ["eu.europa.ec.av.1.age_over_18"],
                    },
                ],
            },
        });

        record.mockRejectedValue(new Error("register down"));
        await expect(offer()).rejects.toThrow("register down");
    });

    describe("transaction data", () => {
        const entry = {
            type: "urn:eudi:sca:account_access:1",
            credential_ids: ["mdl"],
            payload: { transaction_id: "t-1" },
        };
        const withConfiguredEntry = () =>
            (
                service as unknown as {
                    presentationConfigService: {
                        getPresentationConfig: ReturnType<typeof vi.fn>;
                    };
                }
            ).presentationConfigService.getPresentationConfig.mockResolvedValue(
                {
                    dcql_query: {
                        credentials: [
                            {
                                id: "age",
                                format: "mso_mdoc",
                                meta: { doctype_value: "eu.europa.ec.av.1" },
                                claims: [],
                            },
                        ],
                    },
                    transaction_data: [entry],
                    allowedOrigins: ["https://origin.example"],
                },
            );

        it("refuses request transaction data, which the request cannot carry", async () => {
            const error = await service
                .createOffer(
                    "req",
                    "tenant",
                    "https://origin.example",
                    requester,
                    undefined,
                    undefined,
                    undefined,
                    [entry],
                )
                .catch((error) => error);

            expect(error.getStatus()).toBe(400);
            expect(error.message).toContain(
                "ISO 18013-7 requests cannot carry transaction data",
            );
            expect(sessionCreate).not.toHaveBeenCalled();
        });

        it("refuses a configuration with transaction data", async () => {
            withConfiguredEntry();

            await expect(
                service.createOffer(
                    "req",
                    "tenant",
                    "https://origin.example",
                    requester,
                ),
            ).rejects.toThrow(
                "ISO 18013-7 requests cannot carry transaction data",
            );
            expect(sessionCreate).not.toHaveBeenCalled();
        });

        it("accepts such a configuration when the request sends an empty list", async () => {
            withConfiguredEntry();

            await service.createOffer(
                "req",
                "tenant",
                "https://origin.example",
                requester,
                undefined,
                undefined,
                undefined,
                [],
            );

            expect(sessionCreate).toHaveBeenCalled();
        });
    });

    it("persists the per-request webhook override on the session", async () => {
        await service.createOffer(
            "req",
            "tenant",
            "https://origin.example",
            requester,
            undefined,
            OVERRIDE_WEBHOOK,
        );

        expect(sessionCreate).toHaveBeenCalledWith(
            expect.objectContaining({ parsedWebhook: OVERRIDE_WEBHOOK }),
        );
    });

    it("names the session to the page with a random wallet nonce, not its ID", async () => {
        const offer = await service.createOffer(
            "req",
            "tenant",
            "https://origin.example",
            requester,
        );

        const { id, walletNonce } = sessionCreate.mock.calls[0][0];
        expect(offer.session).toBe(id);
        expect(walletNonce).toEqual(expect.any(String));
        expect(walletNonce).not.toBe(id);
        expect(offer.org_iso_mdoc.response_uri).toBe(
            `https://eudiplo.example/presentations/${walletNonce}/iso-18013-7`,
        );
    });

    it("keeps only the endpoint ID of a configured webhook with the session", async () => {
        await service.createOffer(
            "req",
            "tenant",
            "https://origin.example",
            requester,
        );

        const [values] = sessionCreate.mock.calls[0];
        expect(values.parsedWebhook).toBeUndefined();
        expect(values.webhookEndpointId).toBe("endpoint-1");
    });

    it("binds the session transcript to the allowed origin", async () => {
        await service.createOffer(
            "req",
            "tenant",
            "https://origin.example/checkout",
            requester,
        );

        expect(sessionCreate).toHaveBeenCalledWith(
            expect.objectContaining({
                browserOrigin: "https://origin.example",
            }),
        );
    });

    it("uses the only allowed origin when none is requested", async () => {
        await service.createOffer("req", "tenant", undefined, requester);

        expect(sessionCreate).toHaveBeenCalledWith(
            expect.objectContaining({
                browserOrigin: "https://origin.example",
            }),
        );
    });

    it("needs an origin when the configuration lists none", async () => {
        (
            service as unknown as {
                presentationConfigService: {
                    getPresentationConfig: ReturnType<typeof vi.fn>;
                };
            }
        ).presentationConfigService.getPresentationConfig.mockResolvedValueOnce(
            {
                dcql_query: { credentials: [] },
                allowedOrigins: null,
            },
        );

        await expect(
            service.createOffer("req", "tenant", undefined, requester),
        ).rejects.toThrow('Presentation config "req" needs expected_origin');
        expect(sessionCreate).not.toHaveBeenCalled();
    });

    it("refuses an origin the configuration does not allow", async () => {
        await expect(
            service.createOffer(
                "req",
                "tenant",
                "https://evil.example",
                requester,
            ),
        ).rejects.toThrow(
            'Presentation config "req" does not allow the origin https://evil.example',
        );
        expect(sessionCreate).not.toHaveBeenCalled();
    });
});

describe("Iso18013Service.processResponse presentation webhook", () => {
    const webhook = {
        url: "https://webhook.example/result",
        auth: { type: "none" },
    } as any;
    let session: Record<string, unknown>;
    let sessionStore: Record<string, ReturnType<typeof vi.fn>>;
    let announce: ReturnType<typeof vi.fn>;
    let publish: ReturnType<typeof vi.fn>;
    let verify: ReturnType<typeof vi.fn>;
    let mdlQuery: Record<string, unknown>;
    let resolveRefs: ReturnType<typeof vi.fn>;
    let logFlowError: ReturnType<typeof vi.fn>;
    let logFlowComplete: ReturnType<typeof vi.fn>;
    let logRefusedRequest: ReturnType<typeof vi.fn>;
    let recordQuietly: ReturnType<typeof vi.fn>;
    let service: Iso18013Service;

    beforeEach(() => {
        vi.mocked(buildIsoMdocDcApiTranscript).mockResolvedValue({
            sessionTranscript: {},
            hpkeInfo: Buffer.from("info"),
        } as any);
        vi.mocked(parseEncryptedResponse).mockReturnValue({
            enc: Buffer.from("enc"),
            cipherText: Buffer.from("ct"),
        } as any);
        vi.mocked(hpkeOpen).mockReturnValue(Buffer.from("device-response"));

        recordQuietly = vi.fn().mockResolvedValue(undefined);
        session = {
            id: "session",
            tenantId: "tenant",
            requestId: "req",
            consumed: false,
            vp_nonce: "00",
            browserOrigin: "https://origin.example",
            parsedWebhook: webhook,
            transaction_data: undefined,
        };
        sessionStore = {
            getIso18013: vi.fn().mockResolvedValue(session),
            updateForTenant: vi.fn().mockResolvedValue(1),
            updateIfUnconsumed: vi.fn().mockResolvedValue(true),
        };
        announce = vi.fn();
        publish = vi.fn().mockResolvedValue({});
        verify = vi.fn();
        resolveRefs = vi.fn().mockResolvedValue([]);
        logFlowError = vi.fn();
        logFlowComplete = vi.fn();
        logRefusedRequest = vi.fn();
        mdlQuery = {
            id: "mdl",
            format: "mso_mdoc",
            claims: [],
            trusted_authorities: [
                { type: "etsi_tl", values: [{ trustListId: "mdl-issuers" }] },
            ],
        };

        service = new Iso18013Service(
            {
                getPresentationConfig: vi.fn().mockResolvedValue({
                    dcql_query: { credentials: [mdlQuery] },
                }),
            } as any,
            {} as any, // createSession
            sessionStore as any,
            {
                getEncryptionPrivateJwk: vi
                    .fn()
                    .mockResolvedValue({ x: "x", y: "y", d: "d" }),
            } as any,
            { resolve: () => ({ verify }) } as any,
            { publish } as any,
            {
                logFlowStart: vi.fn(),
                logFlowError,
                logFlowComplete,
                logRefusedRequest,
                logCredentialVerification: vi.fn(),
            } as any,
            {
                getOrThrow: () => "https://eudiplo.example",
                get: () => undefined,
            } as any,
            {} as any, // certService
            {} as any, // keyChainService
            { findOneBy: vi.fn() } as any,
            { warn: vi.fn() } as any,
            { resolveTrustListRefsForTenant: resolveRefs } as any,
            { announce } as any,
            new RecordPresentationEvidence({
                record: vi.fn(),
                recordQuietly,
                keyedDigest: async () => "hmac-sha-256:config",
            }),
        );
    });

    describe("event register", () => {
        beforeEach(() => {
            session.createdBy = "client:shop";
        });

        it("records an accepted presentation before its result is sent, without claim values", async () => {
            verify.mockResolvedValue({
                verified: true,
                docType: "org.iso.18013.5.1.mDL",
                claims: { family_name: "Mustermann" },
                missingClaims: [],
                mismatchedClaims: [],
            });
            publish.mockImplementation(async () => {
                expect(recordQuietly).toHaveBeenCalledOnce();
                return {};
            });

            await service.processResponse("wallet-nonce", "encrypted");

            expect(publish).toHaveBeenCalledOnce();
            expect(recordQuietly).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    type: "presentation.accepted",
                    sessionId: "session",
                    details: expect.objectContaining({
                        protocol: "iso-18013-7",
                        requestedBy: { type: "client", clientId: "shop" },
                    }),
                }),
            );
            expect(JSON.stringify(recordQuietly.mock.calls)).not.toContain(
                "Mustermann",
            );
        });

        it("records a refused presentation once, with a code instead of the error", async () => {
            vi.mocked(hpkeOpen).mockImplementation(() => {
                throw new Error("bad tag");
            });

            await service
                .processResponse("wallet-nonce", "encrypted")
                .catch(() => undefined);

            expect(recordQuietly).toHaveBeenCalledExactlyOnceWith({
                tenantId: "tenant",
                type: "presentation.rejected",
                outcome: "failure",
                sessionId: "session",
                reason: "The presentation could not be verified",
                details: {
                    presentationConfigId: "req",
                    source: "verifier",
                    error: "verification_error",
                },
            });
        });

        it("records the code of a failed verification", async () => {
            verify.mockResolvedValue({
                verified: false,
                failure: { type: "signature_invalid", message: "failed" },
            });

            await service
                .processResponse("wallet-nonce", "encrypted")
                .catch(() => undefined);

            expect(recordQuietly).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    type: "presentation.rejected",
                    details: {
                        presentationConfigId: "req",
                        source: "verifier",
                        error: "signature_invalid",
                    },
                }),
            );
        });

        it("records nothing when another response ended the session", async () => {
            sessionStore.updateIfUnconsumed.mockResolvedValue(false);
            verify.mockResolvedValue({
                verified: false,
                failure: { type: "signature_invalid", message: "failed" },
            });

            await service
                .processResponse("wallet-nonce", "encrypted")
                .catch(() => undefined);

            expect(recordQuietly).not.toHaveBeenCalled();
        });
    });

    it("reads the configured endpoint of a session without a request webhook as a stored webhook", async () => {
        const repo = (
            service as unknown as {
                webhookEndpointRepo: { findOneBy: ReturnType<typeof vi.fn> };
            }
        ).webhookEndpointRepo;
        repo.findOneBy.mockResolvedValue({
            tenantId: "tenant",
            url: "https://endpoint.example/result",
            auth: { type: "none" },
        });

        const resolved = await (
            service as unknown as {
                resolveSessionWebhook(session: unknown): Promise<unknown>;
            }
        ).resolveSessionWebhook({
            ...session,
            parsedWebhook: undefined,
            webhookEndpointId: "endpoint-1",
        });

        expect(repo.findOneBy).toHaveBeenCalledWith({
            id: "endpoint-1",
            tenantId: "tenant",
        });
        expect(resolved).toEqual({
            url: "https://endpoint.example/result",
            auth: { type: "none" },
            storedAs: { kind: "WebhookEndpoint", tenantId: "tenant" },
        });
    });

    it("verifies against the trust lists of the session's tenant", async () => {
        verify.mockResolvedValue({
            verified: false,
            docType: "org.iso.18013.5.1.mDL",
            failure: {
                type: "trust_chain_not_trusted",
                reason: "verbose",
                message: "failed",
            },
        });

        await service
            .processResponse("wallet-nonce", "encrypted")
            .catch(() => undefined);

        expect(verify).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({
                options: expect.objectContaining({
                    trustListSource: expect.objectContaining({
                        tenantId: "tenant",
                    }),
                }),
            }),
        );
    });

    describe("with several etsi_tl entries", () => {
        const first = [{ trustListId: "playground-eaa" }];
        const second = [{ trustListId: "mdl-provider" }];
        const notTrusted = (reason: string) => ({
            verified: false,
            docType: "org.iso.18013.5.1.mDL",
            failure: {
                type: "trust_chain_not_trusted",
                reason,
                message: "failed",
            },
        });

        beforeEach(() => {
            mdlQuery.trusted_authorities = [
                { type: "etsi_tl", values: first },
                { type: "etsi_tl", values: second },
            ];
            resolveRefs.mockImplementation(async (refs) => refs);
        });

        it("accepts an mDOC trusted by a later entry", async () => {
            verify.mockImplementation(async (_, input) =>
                input.options.trustListSource.lotes === second
                    ? {
                          verified: true,
                          docType: "org.iso.18013.5.1.mDL",
                          claims: {},
                          missingClaims: [],
                          mismatchedClaims: [],
                      }
                    : notTrusted("first"),
            );

            await service.processResponse("wallet-nonce", "encrypted");

            expect(resolveRefs).toHaveBeenNthCalledWith(
                1,
                first,
                "tenant",
                "https://eudiplo.example/issuers/tenant",
            );
            expect(resolveRefs).toHaveBeenNthCalledWith(
                2,
                second,
                "tenant",
                "https://eudiplo.example/issuers/tenant",
            );
            expect(sessionStore.updateIfUnconsumed).not.toHaveBeenCalledWith(
                "tenant",
                "session",
                expect.objectContaining({ status: "failed" }),
            );
        });

        it("answers 400 when the first entry's reference cannot be resolved and no entry verifies", async () => {
            resolveRefs.mockRejectedValueOnce(
                new InvalidTrustedAuthoritiesError("bad reference"),
            );
            verify.mockResolvedValue(notTrusted("second"));

            const error = await service
                .processResponse("wallet-nonce", "encrypted")
                .catch((e) => e);

            expect(error).toBeInstanceOf(BadRequestException);
            expect(error.message).toBe("bad reference");
        });

        it("fails with the first entry's reason when no entry trusts the issuer", async () => {
            verify
                .mockResolvedValueOnce(notTrusted("first"))
                .mockResolvedValueOnce({
                    ...notTrusted("second"),
                    failure: {
                        type: "trust_list_unavailable",
                        reason: "second",
                        message: "failed",
                    },
                });

            const error = await service
                .processResponse("wallet-nonce", "encrypted")
                .catch((e) => e);

            expect(error.getStatus()).toBe(400);
            expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledWith(
                "tenant",
                "session",
                expect.objectContaining({
                    status: "failed",
                    failureCode: "trust_chain_not_trusted",
                }),
            );
        });
    });

    it.each([
        ["trust_chain_not_trusted", true],
        ["trust_list_unavailable", false],
    ])("logs %s by who is at fault", async (type, refused) => {
        verify.mockResolvedValue({
            verified: false,
            docType: "org.iso.18013.5.1.mDL",
            failure: { type, reason: "verbose", message: "failed" },
        });
        await service
            .processResponse("wallet-nonce", "encrypted")
            .catch(() => undefined);
        expect(logFlowError.mock.lastCall?.[3]).toEqual({ refused });
    });

    it("reports a failed mDOC verification with status, outcome and no credentials", async () => {
        verify.mockResolvedValue({
            verified: false,
            docType: "org.iso.18013.5.1.mDL",
            failure: {
                type: "trust_chain_not_trusted",
                reason: "verbose",
                message: "failed",
            },
        });

        const error = await service
            .processResponse("wallet-nonce", "encrypted")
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
        expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant",
            "session",
            expect.objectContaining({
                status: "failed",
                failureCode: "trust_chain_not_trusted",
                outcome,
            }),
        );
        expect(announce).toHaveBeenCalledWith(
            session,
            "failed",
            "trust_chain_not_trusted",
        );
        expect(publish).toHaveBeenCalledExactlyOnceWith({
            webhook,
            session,
            status: "failed",
            outcome,
        });
    });

    it("rejects an mso_mdoc query without trusted_authorities before verifying", async () => {
        delete mdlQuery.trusted_authorities;

        const error = await service
            .processResponse("wallet-nonce", "encrypted")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.message).toContain(
            "Credential queries without trusted_authorities: mdl.",
        );
        expect(logRefusedRequest).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ sessionId: session.id }),
            error,
        );
        expect(verify).not.toHaveBeenCalled();
    });

    it("verifies an mso_mdoc query without trusted_authorities when the config sets allowUntrustedIssuers", async () => {
        delete mdlQuery.trusted_authorities;
        (
            service as unknown as {
                presentationConfigService: {
                    getPresentationConfig: ReturnType<typeof vi.fn>;
                };
            }
        ).presentationConfigService.getPresentationConfig.mockResolvedValue({
            allowUntrustedIssuers: true,
            dcql_query: { credentials: [mdlQuery] },
        });

        const error = await service
            .processResponse("wallet-nonce", "encrypted")
            .catch((error) => error);

        expect(String(error?.message)).not.toContain(
            "Credential queries without trusted_authorities",
        );
        expect(verify).toHaveBeenCalled();
    });

    it.each([
        [undefined, false],
        [true, true],
    ])(
        "passes dropUnrequestedClaims %s to the verifier as %s",
        async (dropUnrequestedClaims, expected) => {
            (
                service as unknown as {
                    presentationConfigService: {
                        getPresentationConfig: ReturnType<typeof vi.fn>;
                    };
                }
            ).presentationConfigService.getPresentationConfig.mockResolvedValue(
                {
                    dropUnrequestedClaims,
                    dcql_query: { credentials: [mdlQuery] },
                },
            );

            await service
                .processResponse("wallet-nonce", "encrypted")
                .catch(() => undefined);

            expect(verify).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ dropUnrequestedClaims: expected }),
            );
        },
    );

    it.each([
        ["an array-like object", { length: 1_500_000_000 }],
        ["an array", ["AAAA"]],
        ["a number", 42],
        [
            "a string over the limit",
            "A".repeat(ISO18013_RESPONSE_DATA_MAX_LENGTH + 1),
        ],
    ])("refuses %s as data before decoding it", async (_name, data) => {
        const error = await service
            .processResponse("wallet-nonce", data as any)
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        // Refused before the session lookup, so before anything decodes the
        // value, and the session stays open for the wallet's answer.
        expect(sessionStore.getIso18013).not.toHaveBeenCalled();
        expect(sessionStore.updateIfUnconsumed).not.toHaveBeenCalled();
    });

    it.each([
        ["sent", async () => ({}), true],
        ["not sent", () => Promise.reject(new Error("HTTP 500")), false],
    ])("logs a result that was %s", async (_case, deliver, webhookSent) => {
        verify.mockResolvedValue({
            verified: true,
            docType: "org.iso.18013.5.1.mDL",
            claims: {},
            missingClaims: [],
            mismatchedClaims: [],
        });
        publish.mockImplementation(deliver);

        await service.processResponse("wallet-nonce", "encrypted");

        expect(logFlowComplete).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ sessionId: "session" }),
            { credentialCount: 1, webhookSent },
        );
        expect(
            logFlowError.mock.calls.map(([, error, data]) => [
                error.message,
                data,
            ]),
        ).toEqual(
            webhookSent ? [] : [["HTTP 500", { action: "webhook_callback" }]],
        );
    });

    it("logs a response that cannot be parsed", async () => {
        vi.mocked(parseEncryptedResponse).mockImplementation(() => {
            throw new Error("no CBOR");
        });

        await expect(
            service.processResponse("wallet-nonce", "encrypted"),
        ).rejects.toThrow("Invalid EncryptedResponse: no CBOR");
        expect(logRefusedRequest).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ sessionId: "session" }),
            expect.objectContaining({
                message: "Invalid EncryptedResponse: no CBOR",
            }),
        );
    });

    it("lets a string of the maximum length through to the session", async () => {
        verify.mockResolvedValue({ verified: true, claims: {} });

        await service
            .processResponse(
                "wallet-nonce",
                "A".repeat(ISO18013_RESPONSE_DATA_MAX_LENGTH),
            )
            .catch(() => undefined);

        expect(sessionStore.getIso18013).toHaveBeenCalledWith("wallet-nonce");
    });

    it("reports an undecryptable response as failed", async () => {
        vi.mocked(hpkeOpen).mockImplementation(() => {
            throw new Error("bad tag");
        });

        const error = await service
            .processResponse("wallet-nonce", "encrypted")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        // The exception text stays in the log, out of the stored session.
        expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant",
            "session",
            expect.objectContaining({ errorReason: "HPKE decryption failed" }),
        );
        expect(
            JSON.stringify(
                vi.mocked(sessionStore.updateIfUnconsumed).mock.calls,
            ),
        ).not.toContain("bad tag");
        expect(publish).toHaveBeenCalledExactlyOnceWith({
            webhook,
            session,
            status: "failed",
            outcome: {
                result: "failed",
                source: "verifier",
                message: "HPKE decryption failed",
            },
        });
        expect(logFlowError.mock.lastCall?.[3]).toEqual({ refused: true });
    });

    it("keeps the failure response when the webhook cannot be delivered", async () => {
        verify.mockResolvedValue({
            verified: false,
            failure: { type: "signature_invalid", message: "failed" },
        });
        publish.mockRejectedValue(new Error("webhook down"));

        const error = await service
            .processResponse("wallet-nonce", "encrypted")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        expect(error.getResponse()).toEqual({
            error: "signature_invalid",
            message: "The credential signature is invalid.",
        });
        expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledOnce();
    });

    it("rejects an mDOC whose docType is not the query's doctype_value", async () => {
        mdlQuery.meta = { doctype_value: "org.iso.18013.5.1.mDL" };
        verify.mockResolvedValue({
            verified: true,
            docType: "eu.europa.ec.eudi.pid.1",
            credentialType: "eu.europa.ec.eudi.pid.1",
            claims: { family_name: "Mustermann" },
            missingClaims: [],
            mismatchedClaims: [],
        });

        const error = await service
            .processResponse("wallet-nonce", "encrypted")
            .catch((error) => error);

        expect(error.getStatus()).toBe(400);
        const message =
            "Credential 'mdl' is not of a requested type: doctype_value accepts org.iso.18013.5.1.mDL";
        expect(error.getResponse()).toEqual({
            error: "credential_type_mismatch",
            message,
        });
        const outcome = {
            result: "failed",
            source: "verifier",
            error: "credential_type_mismatch",
            message,
        };
        expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            "session",
            expect.objectContaining({
                status: "failed",
                failureCode: "credential_type_mismatch",
                errorReason: message,
                outcome,
            }),
        );
        expect(publish).toHaveBeenCalledExactlyOnceWith({
            webhook,
            session,
            status: "failed",
            outcome,
        });
        expect(logFlowError).toHaveBeenCalledExactlyOnceWith(
            expect.anything(),
            expect.any(Error),
            expect.objectContaining({ errorCode: "credential_type_mismatch" }),
            { refused: true },
        );
    });

    it("completes an mDOC whose docType is the query's doctype_value", async () => {
        mdlQuery.meta = { doctype_value: "org.iso.18013.5.1.mDL" };
        verify.mockResolvedValue({
            verified: true,
            docType: "org.iso.18013.5.1.mDL",
            credentialType: "org.iso.18013.5.1.mDL",
            claims: {},
            missingClaims: [],
            mismatchedClaims: [],
        });

        await expect(
            service.processResponse("wallet-nonce", "encrypted"),
        ).resolves.toEqual({});
        expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant",
            "session",
            expect.objectContaining({ status: "completed" }),
        );
    });

    it("reports a completed presentation with status, outcome and credentials", async () => {
        verify.mockResolvedValue({
            verified: true,
            docType: "org.iso.18013.5.1.mDL",
            claims: { family_name: "Mustermann" },
            missingClaims: [],
            mismatchedClaims: [],
        });

        await expect(
            service.processResponse("wallet-nonce", "encrypted"),
        ).resolves.toEqual({});

        expect(sessionStore.getIso18013).toHaveBeenCalledExactlyOnceWith(
            "wallet-nonce",
        );
        // The session is changed by its ID, never by the wallet nonce.
        expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant",
            "session",
            expect.objectContaining({ status: "completed" }),
        );
        expect(publish).toHaveBeenCalledExactlyOnceWith({
            webhook,
            session,
            status: "completed",
            outcome: {
                result: "success",
                source: "verifier",
                credentials: [
                    {
                        id: "mdl",
                        format: "mso_mdoc",
                        docType: "org.iso.18013.5.1.mDL",
                        verified: true,
                        trust: undefined,
                    },
                ],
            },
            credentials: [
                {
                    id: "mdl",
                    format: "mso_mdoc",
                    docType: "org.iso.18013.5.1.mDL",
                    claims: { family_name: "Mustermann" },
                },
            ],
        });
        expect(sessionStore.updateForTenant).not.toHaveBeenCalled();
    });

    describe("redirect after an accepted presentation", () => {
        beforeEach(() => {
            verify.mockResolvedValue({
                verified: true,
                docType: "org.iso.18013.5.1.mDL",
                claims: {},
                missingClaims: [],
                mismatchedClaims: [],
            });
            session.redirectUri = "https://shop.example/{sessionId}?a=%26#step";
        });

        it("adds the response code to the configured redirect", async () => {
            await expect(
                service.processResponse("wallet-nonce", "encrypted"),
            ).resolves.toEqual({
                redirect_uri: expect.stringMatching(
                    /^https:\/\/shop\.example\/session\?a=%26&response_code=[0-9a-f-]{36}#step$/,
                ),
            });
        });

        it("leaves out an unusable redirect of the webhook and completes", async () => {
            publish.mockResolvedValue({ redirectUri: "javascript:alert(1)" });

            await expect(
                service.processResponse("wallet-nonce", "encrypted"),
            ).resolves.toEqual({});
            expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledWith(
                "tenant",
                "session",
                expect.objectContaining({ status: "completed" }),
            );
            expect(logFlowComplete).toHaveBeenCalledOnce();
        });
    });
});
