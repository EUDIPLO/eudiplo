import { cborDecode, cborEncode, DateOnly } from "@owf/cose";
import { DeviceResponse, VerificationError, Verifier } from "@owf/mdoc";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notesOf } from "../../../../../test/shared/session-notes.js";
import { MalformedBase64UrlError } from "../../../../shared/utils/base64url.util.js";
import { CertificatePathLimitExceeded } from "../../../../shared/utils/certificate-path.util.js";
import { RevocationListUnavailableError } from "../../../../trust/revocation-policy.util.js";
import {
    shortVerificationMessage,
    type VerificationFailureType,
} from "../verification-failure.js";
import { MdocverifierService } from "./mdocverifier.service.js";

// These tests replace DeviceResponse.decode with partial documents, which
// have no bytes to check; cbor-map-keys.spec.ts covers the check itself.
vi.mock("./cbor-map-keys.js", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./cbor-map-keys.js")>()),
    assertUniqueDeviceResponseMapKeys: vi.fn(),
}));

describe("MdocverifierService failure classification", () => {
    let service: MdocverifierService;
    let logger: Record<
        "setContext" | "warn" | "error" | "debug",
        ReturnType<typeof vi.fn>
    >;
    let chainValidation: {
        getTrustedCertificateEntries: ReturnType<typeof vi.fn>;
        discardedTrustListsDetail: ReturnType<typeof vi.fn>;
    };

    beforeEach(() => {
        chainValidation = {
            getTrustedCertificateEntries: vi.fn().mockResolvedValue([]),
            discardedTrustListsDetail: vi.fn().mockResolvedValue(undefined),
        };
        logger = {
            setContext: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
        };

        service = new MdocverifierService(
            chainValidation as any,
            { mdocFetch: vi.fn() } as any,
            logger as any,
        );
    });

    const failedCheck = (check: string, reason: string) =>
        new VerificationError(reason, {
            status: "FAILED",
            category: "ISSUER_AUTH",
            check,
            reason,
        });

    it.each([
        [
            "warn",
            failedCheck(
                "The MSO must be valid at the time of verification",
                "Expired",
            ),
        ],
        ["warn", new MalformedBase64UrlError("not base64url")],
        [
            "error",
            failedCheck(
                "Status information must be valid",
                "The signature of the status list is not valid",
            ),
        ],
        ["error", new TypeError("Cannot read properties of undefined")],
    ] as const)("logs a failure as %s: %s", async (level, error) => {
        await (service as any).handleVerificationError("AA", error, {
            trustListSource: { lotes: [] },
            policy: {},
        });

        expect(logger[level]).toHaveBeenCalledWith(
            expect.stringContaining(
                `mDOC verification failed: Error: ${error.message}`,
            ),
        );
        expect(logger[level === "warn" ? "error" : "warn"]).not.toBeCalled();
    });

    it.each([
        ["no CBOR", new Uint8Array([0xff])],
        ["another structure", cborEncode(["text"])],
        [
            "no document",
            cborEncode(
                new Map([
                    ["version", "1.0"],
                    ["status", 0],
                ] as [string, unknown][]),
            ),
        ],
    ])("logs a wallet response with %s as a warning", async (_, bytes) => {
        const result = await service.verify(
            Buffer.from(bytes).toString("base64url"),
            { protocol: "iso-18013-7", sessionTranscript: new Uint8Array() },
            { trustListSource: { lotes: [] }, policy: {} } as never,
        );

        expect(result).toMatchObject({
            verified: false,
            failureType: "verification_error",
        });
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("mDOC verification failed"),
        );
        expect(logger.error).not.toHaveBeenCalled();
    });

    it("writes no configured namespace, element or docType to an object prototype", () => {
        const build = (docType: string, paths: string[][]) =>
            (
                service as unknown as {
                    buildDeviceRequest(
                        docType: string,
                        paths: string[][],
                        claimsByNamespace: Record<string, unknown>,
                    ): unknown;
                }
            ).buildDeviceRequest(docType, paths, {});

        build("org.iso.18013.5.1.mDL", [["__proto__", "pollutedByNamespace"]]);
        build("__proto__", [["pollutedByDocType"]]);

        const fresh = {} as Record<string, unknown>;
        expect(fresh.pollutedByNamespace).toBeUndefined();
        expect(fresh.pollutedByDocType).toBeUndefined();
    });

    it("rejects an mDOC whose only trusted authority is an OpenID Federation", async () => {
        const result = await (service as any).validateIssuerCertificateChain(
            {
                issuerSigned: {
                    issuerAuth: { x5chain: [new Uint8Array([1])] },
                },
            },
            {
                federationTrustSource: {
                    mode: "federation-only",
                    trustAnchors: [
                        {
                            entityId: "https://ta.example.org",
                            entityConfigurationUri:
                                "https://ta.example.org/.well-known/openid-federation",
                        },
                    ],
                },
                policy: { requireX5c: false },
            },
        );

        expect(result).toMatchObject({
            verified: false,
            error: "federation_not_supported",
        });
    });

    it("maps chain error codes to stable failure types", () => {
        const map = (code?: string) =>
            (service as any).mapChainErrorToFailureType(code);

        expect(map("x5c_required")).toBe("x5c_missing");
        expect(map("chain_build_failed")).toBe("no_trust_chain_to_root");
        expect(map("certificate_path_invalid")).toBe("no_trust_chain_to_root");
        expect(map("no_trusted_entity_match")).toBe("trust_chain_not_trusted");
        expect(map("trust_list_unavailable")).toBe("trust_list_unavailable");
        expect(map("certificate_expired")).toBe("certificate_expired");
        expect(map("something_unexpected")).toBe("verification_error");
        expect(map(undefined)).toBe("verification_error");
    });

    it("keeps signature_invalid when chain probe does not fail", async () => {
        vi.spyOn(DeviceResponse, "decode").mockReturnValue({
            documents: [{}],
        } as any);

        vi.spyOn(service as any, "extractErrorDetails").mockResolvedValue({
            docType: "org.iso.18013.5.1.mDL",
            issuerCertInfo: "issuer",
            issuerThumbprint: "thumb",
            issuerValidity: "validity",
            trustedCertsSummary: "none",
        });

        vi.spyOn(
            service as any,
            "validateIssuerCertificateChain",
        ).mockResolvedValue({
            verified: true,
            matchedEntity: null,
        });

        const result = await (service as any).handleVerificationError(
            "AA",
            new Error(
                "Unable to verify deviceAuth signature (ECDSA/EdDSA): Device signature must be valid",
            ),
            {
                trustListSource: { lotes: [] },
                policy: { requireX5c: true },
            },
        );

        expect(result.failureType).toBe("signature_invalid");
    });

    it("names lists discarded as outdated when the issuer is not trusted", async () => {
        vi.spyOn(service as any, "extractErrorDetails").mockResolvedValue({
            docType: "org.iso.18013.5.1.mDL",
            issuerCertInfo: "issuer",
            issuerThumbprint: "thumb",
            issuerValidity: "validity",
            trustedCertsSummary: "none",
        });
        chainValidation.discardedTrustListsDetail.mockResolvedValue(
            'Discarded outdated trust lists (their issuers are not trusted): https://trust.example/old (NextUpdate "2026-01-01T00:00:00Z")',
        );

        const result = await (service as any).handleVerificationError(
            "AA",
            new Error(
                "No trusted certificate was found while validating the X.509 chain",
            ),
            { trustListSource: { lotes: [] } },
        );

        expect(result.failureType).toBe("trust_chain_not_trusted");
        expect(result.failureReason).toContain(
            "Discarded outdated trust lists (their issuers are not trusted): https://trust.example/old",
        );
    });

    it("overrides signature_invalid with trust-chain failure when probe fails", async () => {
        vi.spyOn(DeviceResponse, "decode").mockReturnValue({
            documents: [{}],
        } as any);

        vi.spyOn(service as any, "extractErrorDetails").mockResolvedValue({
            docType: "org.iso.18013.5.1.mDL",
            issuerCertInfo: "issuer",
            issuerThumbprint: "thumb",
            issuerValidity: "validity",
            trustedCertsSummary: "none",
        });

        vi.spyOn(
            service as any,
            "validateIssuerCertificateChain",
        ).mockResolvedValue({
            verified: false,
            matchedEntity: null,
            error: "chain_build_failed",
            errorDetails: "No issuer chain to trusted root",
        });

        const result = await (service as any).handleVerificationError(
            "AA",
            new Error(
                "Unable to verify deviceAuth signature (ECDSA/EdDSA): Device signature must be valid",
            ),
            {
                trustListSource: { lotes: [] },
                policy: { requireX5c: true },
            },
        );

        expect(result.failureType).toBe("no_trust_chain_to_root");
        expect(result.failureReason).toBe("No issuer chain to trusted root");
    });

    it.each([
        ["no_trusted_entity_match", "trust_chain_not_trusted"],
        ["certificate_expired", "certificate_expired"],
        ["x5c_required", "x5c_missing"],
        ["certificate_path_invalid", "no_trust_chain_to_root"],
    ])(
        "overrides signature_invalid when the chain probe fails with %s",
        async (error, failureType) => {
            vi.spyOn(DeviceResponse, "decode").mockReturnValue({
                documents: [{}],
            } as any);
            vi.spyOn(service as any, "extractErrorDetails").mockResolvedValue({
                docType: "org.iso.18013.5.1.mDL",
                issuerCertInfo: "issuer",
                issuerThumbprint: "thumb",
                issuerValidity: "validity",
                trustedCertsSummary: "none",
            });
            vi.spyOn(
                service as any,
                "validateIssuerCertificateChain",
            ).mockResolvedValue({
                verified: false,
                matchedEntity: null,
                error,
                errorDetails: `Chain failed with ${error}`,
            });

            const result = await (service as any).handleVerificationError(
                "AA",
                new Error("Issuer auth signature is invalid"),
                { trustListSource: { lotes: [] }, policy: {} },
            );

            expect(result).toMatchObject({
                failureType,
                failureReason: `Chain failed with ${error}`,
            });
        },
    );

    it("probes the chain without checking its CRLs", async () => {
        vi.spyOn(DeviceResponse, "decode").mockReturnValue({
            documents: [
                {
                    issuerSigned: {
                        issuerAuth: { x5chain: [new Uint8Array([1])] },
                    },
                },
            ],
        } as any);
        vi.spyOn(service as any, "extractErrorDetails").mockResolvedValue({
            docType: "org.iso.18013.5.1.mDL",
            issuerCertInfo: "issuer",
            issuerThumbprint: "thumb",
            issuerValidity: "validity",
            trustedCertsSummary: "none",
        });
        const validateChain = vi
            .fn()
            .mockResolvedValue({ verified: true, matchedEntity: null });
        (chainValidation as any).validateChain = validateChain;

        const result = await (service as any).handleVerificationError(
            "AA",
            new Error("Issuer auth signature is invalid"),
            {
                trustListSource: { lotes: [] },
                policy: { revocation: { enabled: true, failClosed: true } },
            },
        );

        expect(result.failureType).toBe("signature_invalid");
        expect(validateChain).toHaveBeenCalledTimes(1);
        expect(validateChain.mock.calls[0][2].revocation).toBeUndefined();
    });

    it.each([
        "certificate_revoked",
        "certificate_revocation_unavailable",
        "trust_list_unavailable",
        "federation_not_supported",
        // An x5chain the chain validator cannot read.
        "invalid_x5c",
        // A code mapChainErrorToFailureType does not know.
        "unknown_chain_error",
    ])(
        "keeps signature_invalid when the chain probe fails with %s",
        async (error) => {
            vi.spyOn(DeviceResponse, "decode").mockReturnValue({
                documents: [{}],
            } as any);
            vi.spyOn(service as any, "extractErrorDetails").mockResolvedValue({
                docType: "org.iso.18013.5.1.mDL",
                issuerCertInfo: "issuer",
                issuerThumbprint: "thumb",
                issuerValidity: "validity",
                trustedCertsSummary: "none",
            });
            vi.spyOn(
                service as any,
                "validateIssuerCertificateChain",
            ).mockResolvedValue({
                verified: false,
                matchedEntity: null,
                error,
                errorDetails: `Chain failed with ${error}`,
            });

            const result = await (service as any).handleVerificationError(
                "AA",
                new Error("Issuer auth signature is invalid"),
                { trustListSource: { lotes: [] }, policy: {} },
            );

            expect(result).toMatchObject({
                failureType: "signature_invalid",
                failureReason: "Issuer auth signature is invalid",
            });
        },
    );

    it("keeps signature_invalid when the chain probe throws", async () => {
        vi.spyOn(DeviceResponse, "decode").mockReturnValue({
            documents: [{}],
        } as any);
        vi.spyOn(service as any, "extractErrorDetails").mockResolvedValue({
            docType: "org.iso.18013.5.1.mDL",
            issuerCertInfo: "issuer",
            issuerThumbprint: "thumb",
            issuerValidity: "validity",
            trustedCertsSummary: "none",
        });
        vi.spyOn(
            service as any,
            "validateIssuerCertificateChain",
        ).mockRejectedValue(new Error("boom"));

        const result = await (service as any).handleVerificationError(
            "AA",
            new Error("Issuer auth signature is invalid"),
            { trustListSource: { lotes: [] }, policy: {} },
        );

        expect(result).toMatchObject({
            failureType: "signature_invalid",
            failureReason: "Issuer auth signature is invalid",
        });
    });

    it("names discarded lists once when the chain probe already did", async () => {
        const detail =
            "Discarded outdated trust lists (their issuers are not trusted): https://trust.example/old (NextUpdate null)";
        vi.spyOn(DeviceResponse, "decode").mockReturnValue({
            documents: [{}],
        } as any);
        vi.spyOn(service as any, "extractErrorDetails").mockResolvedValue({
            docType: "org.iso.18013.5.1.mDL",
            issuerCertInfo: "issuer",
            issuerThumbprint: "thumb",
            issuerValidity: "validity",
            trustedCertsSummary: "none",
        });
        vi.spyOn(
            service as any,
            "validateIssuerCertificateChain",
        ).mockResolvedValue({
            verified: false,
            matchedEntity: null,
            error: "chain_build_failed",
            errorDetails: `No issuer chain to trusted root | ${detail}`,
        });
        chainValidation.discardedTrustListsDetail.mockResolvedValue(detail);
        const trustListSource = {
            lotes: [{ url: "https://trust.example/old" }],
        };

        const result = await (service as any).handleVerificationError(
            "AA",
            new Error("Device signature must be valid"),
            { trustListSource, policy: { requireX5c: true } },
        );

        expect(result.failureType).toBe("no_trust_chain_to_root");
        expect(result.failureReason.split(detail)).toHaveLength(2);
        expect(chainValidation.discardedTrustListsDetail).toHaveBeenCalledWith(
            trustListSource,
        );
    });
});

describe("MdocverifierService revocation mode", () => {
    let service: MdocverifierService;
    let chainValidation: {
        getTrustedCertificateEntries: ReturnType<typeof vi.fn>;
    };

    beforeEach(() => {
        vi.restoreAllMocks();

        chainValidation = {
            getTrustedCertificateEntries: vi.fn().mockResolvedValue([
                {
                    issuance: [new Uint8Array([1, 2, 3])],
                    status: [new Uint8Array([4, 5, 6])],
                },
            ]),
        };

        const logger = {
            setContext: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
            trace: vi.fn(),
        };

        const statusListVerifier = {
            mdocFetch: vi
                .fn()
                .mockRejectedValue(
                    new RevocationListUnavailableError(
                        "Failed to fetch status list from https://status.example/1: Outbound request timed out after 10000 ms",
                    ),
                ),
        };

        service = new MdocverifierService(
            chainValidation as any,
            statusListVerifier as any,
            logger as any,
        );

        vi.spyOn(DeviceResponse, "decode").mockReturnValue({
            documents: [
                {
                    docType: "org.iso.18013.5.1.mDL",
                    issuerSigned: {
                        issuerNamespaces: {
                            issuerNamespaces: new Map<string, unknown>(),
                        },
                        getPrettyClaims: vi.fn().mockReturnValue(undefined),
                        issuerAuth: {
                            x5chain: [new Uint8Array([9, 9, 9])],
                        },
                    },
                },
            ],
        } as any);

        vi.spyOn(
            service as any,
            "validateIssuerCertificateChain",
        ).mockResolvedValue({
            verified: true,
            matchedEntity: null,
        });
    });

    /** The status check of @owf/mdoc, which fetches through the context. */
    const fetchStatusList = async (_options: unknown, ctx: any) => {
        await ctx.fetch("https://status.example/1", {
            headers: { Accept: "application/statuslist+cwt" },
        });
        return undefined as any;
    };

    const verifyBestEffort = () =>
        service.verify(
            "AA",
            {
                protocol: "iso-18013-7",
                sessionTranscript: {} as any,
            },
            {
                trustListSource: { lotes: [] },
                policy: {
                    requireX5c: true,
                    revocation: {
                        enabled: true,
                        failClosed: false,
                    },
                },
            } as any,
        );

    it("retries without status anchors in best-effort mode when status list is unavailable", async () => {
        const verifyDeviceResponse = vi
            .spyOn(Verifier, "verifyDeviceResponse")
            .mockImplementationOnce(fetchStatusList)
            .mockResolvedValueOnce(undefined as any);

        const result = await verifyBestEffort();

        expect(result.verified).toBe(true);
        expect(verifyDeviceResponse).toHaveBeenCalledTimes(2);

        const firstCallTrusted = verifyDeviceResponse.mock.calls[0][0]
            .trustedCertificates as Array<Record<string, unknown>>;
        const secondCallTrusted = verifyDeviceResponse.mock.calls[1][0]
            .trustedCertificates as Array<Record<string, unknown>>;
        const firstDisableStatusValidation =
            verifyDeviceResponse.mock.calls[0][0].status?.disableValidation;
        const secondDisableStatusValidation =
            verifyDeviceResponse.mock.calls[1][0].status?.disableValidation;

        expect(firstCallTrusted[0].status).toBeDefined();
        expect(secondCallTrusted[0].status).toBeUndefined();
        expect(firstDisableStatusValidation).toBe(false);
        expect(secondDisableStatusValidation).toBe(true);
    });

    it("notes in the session log that the status was not checked", async () => {
        vi.spyOn(Verifier, "verifyDeviceResponse")
            .mockImplementationOnce(fetchStatusList)
            .mockResolvedValueOnce(undefined as any);

        expect(await notesOf(verifyBestEffort)).toContainEqual(
            expect.stringMatching(
                /^The credential's status could not be checked: .*; accepted in best-effort mode$/,
            ),
        );
    });

    it("notes in the session log that the status check is disabled", async () => {
        vi.spyOn(Verifier, "verifyDeviceResponse").mockResolvedValue(
            undefined as any,
        );

        const notes = await notesOf(() =>
            service.verify(
                "AA",
                {
                    protocol: "iso-18013-7",
                    sessionTranscript: {} as any,
                },
                {
                    trustListSource: { lotes: [] },
                    policy: {
                        requireX5c: true,
                        revocation: { enabled: false, failClosed: false },
                    },
                } as any,
            ),
        );

        expect(notes).toContain(
            "The credential's status was not checked: the status check is disabled",
        );
    });

    it("does not retry in strict mode when status list is unavailable", async () => {
        const verifyDeviceResponse = vi
            .spyOn(Verifier, "verifyDeviceResponse")
            .mockImplementationOnce(fetchStatusList);

        const result = await service.verify(
            "AA",
            {
                protocol: "iso-18013-7",
                sessionTranscript: {} as any,
            },
            {
                trustListSource: { lotes: [] },
                policy: {
                    requireX5c: true,
                    revocation: {
                        enabled: true,
                        failClosed: true,
                    },
                },
            } as any,
        );

        expect(result.verified).toBe(false);
        expect(verifyDeviceResponse).toHaveBeenCalledTimes(1);
    });

    it("does not retry in best-effort mode when the status check fails for another reason", async () => {
        // The message names an availability problem and the list's URI, but
        // the list was fetched: a revoked credential must not be accepted.
        const verifyDeviceResponse = vi
            .spyOn(Verifier, "verifyDeviceResponse")
            .mockRejectedValueOnce(
                new Error(
                    "Identifier 01 found in the revoked identifier list at 'https://revocation.network.example/unavailable'",
                ),
            );

        const result = await verifyBestEffort();

        expect(result.verified).toBe(false);
        expect(verifyDeviceResponse).toHaveBeenCalledTimes(1);
    });

    it("passes only trusted issuance anchors to the mdoc library when available", async () => {
        const verifyDeviceResponse = vi
            .spyOn(Verifier, "verifyDeviceResponse")
            .mockResolvedValueOnce(undefined as any);

        await service.verify(
            "AA",
            {
                protocol: "iso-18013-7",
                sessionTranscript: {} as any,
            },
            {
                trustListSource: { lotes: [] },
                policy: {
                    requireX5c: true,
                    revocation: {
                        enabled: true,
                        failClosed: true,
                    },
                },
            } as any,
        );

        const trustedCertificates = verifyDeviceResponse.mock.calls[0][0]
            .trustedCertificates as Array<Record<string, Uint8Array[]>>;
        const disableStatusValidation =
            verifyDeviceResponse.mock.calls[0][0].status?.disableValidation;

        expect(trustedCertificates).toHaveLength(1);
        expect(trustedCertificates[0].issuance).toEqual([
            new Uint8Array([1, 2, 3]),
        ]);
        expect(trustedCertificates[0].status).toEqual([
            new Uint8Array([4, 5, 6]),
        ]);
        expect(disableStatusValidation).toBe(false);
    });

    it("attaches status anchors for mdoc compatibility even when revocation is disabled", async () => {
        const verifyDeviceResponse = vi
            .spyOn(Verifier, "verifyDeviceResponse")
            .mockResolvedValueOnce(undefined as any);

        await service.verify(
            "AA",
            {
                protocol: "iso-18013-7",
                sessionTranscript: {} as any,
            },
            {
                trustListSource: { lotes: [] },
                policy: {
                    requireX5c: true,
                    revocation: {
                        enabled: false,
                        failClosed: false,
                    },
                },
            } as any,
        );

        const trustedCertificates = verifyDeviceResponse.mock.calls[0][0]
            .trustedCertificates as Array<Record<string, Uint8Array[]>>;
        const disableStatusValidation =
            verifyDeviceResponse.mock.calls[0][0].status?.disableValidation;

        expect(trustedCertificates).toHaveLength(1);
        expect(trustedCertificates[0].issuance).toEqual([
            new Uint8Array([1, 2, 3]),
        ]);
        expect(trustedCertificates[0].status).toEqual([
            new Uint8Array([4, 5, 6]),
        ]);
        expect(disableStatusValidation).toBe(true);
    });
    it("keeps each issuance anchor paired with its own status anchors", async () => {
        chainValidation.getTrustedCertificateEntries.mockResolvedValue([
            {
                issuance: [new Uint8Array([1, 2, 3])],
                status: [new Uint8Array([4, 5, 6])],
            },
            {
                issuance: [new Uint8Array([7, 8, 9])],
                status: [new Uint8Array([7, 8, 9])],
            },
        ]);
        const verifyDeviceResponse = vi
            .spyOn(Verifier, "verifyDeviceResponse")
            .mockResolvedValueOnce(undefined as any);

        await service.verify(
            "AA",
            {
                protocol: "iso-18013-7",
                sessionTranscript: {} as any,
            },
            {
                trustListSource: { lotes: [] },
                policy: {
                    requireX5c: true,
                    revocation: { enabled: true, failClosed: true },
                },
            } as any,
        );

        expect(
            verifyDeviceResponse.mock.calls[0][0].trustedCertificates,
        ).toEqual([
            {
                issuance: [new Uint8Array([1, 2, 3])],
                status: [new Uint8Array([4, 5, 6])],
            },
            {
                issuance: [new Uint8Array([7, 8, 9])],
                status: [new Uint8Array([7, 8, 9])],
            },
        ]);
    });
});

// The chain builder's work grows with the square of the chain's length, and
// the wallet decides how long the issuer's x5chain is: it is refused before
// any certificate of it is parsed.
describe("MdocverifierService x5chain length limit", () => {
    it("rejects an issuer x5chain of eleven certificates with verification_error before verifying", async () => {
        vi.restoreAllMocks();
        const getTrustedCertificateEntries = vi.fn().mockResolvedValue([]);
        const logger = {
            setContext: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
        };
        const service = new MdocverifierService(
            { getTrustedCertificateEntries } as any,
            {} as any,
            logger as any,
        );
        vi.spyOn(DeviceResponse, "decode").mockReturnValue({
            documents: [
                {
                    docType: "org.iso.18013.5.1.mDL",
                    issuerSigned: {
                        issuerNamespaces: {
                            issuerNamespaces: new Map<string, unknown>(),
                        },
                        getPrettyClaims: vi.fn(),
                        issuerAuth: {
                            x5chain: new Array(11).fill(new Uint8Array([1])),
                        },
                    },
                },
            ],
        } as any);
        const verifyDeviceResponse = vi.spyOn(Verifier, "verifyDeviceResponse");

        const result = await service.verify(
            "AA",
            { protocol: "iso-18013-7", sessionTranscript: {} as any },
            {
                trustListSource: { lotes: [] },
                policy: { revocation: { enabled: true, failClosed: true } },
            } as any,
        );

        expect(result).toMatchObject({
            verified: false,
            failureType: "verification_error",
            failureReason:
                "x5chain holds 11 certificates; at most 10 are accepted",
        });
        expect(verifyDeviceResponse).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledOnce();
        expect(logger.error).not.toHaveBeenCalled();
        vi.restoreAllMocks();
    });
});

describe("MdocverifierService base64url of the presentation", () => {
    const verifyText = (vp: string) => {
        const service = new MdocverifierService(
            {
                getTrustedCertificateEntries: vi.fn().mockResolvedValue([]),
                discardedTrustListsDetail: vi.fn(),
            } as any,
            {} as any,
            {
                setContext: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
                debug: vi.fn(),
            } as any,
        );
        return service.verify(
            vp,
            { protocol: "iso-18013-7", sessionTranscript: {} as any },
            {
                trustListSource: { lotes: [] },
                policy: { revocation: { enabled: true, failClosed: true } },
            } as any,
        );
    };

    it.each([
        ["characters outside the alphabet", "o2Zz*!dGF0dXMA"],
        ["padding", "o2ZzdGF0dXM="],
        ["whitespace", "o2Zz dGF0dXMA"],
    ])(
        "refuses a presentation with %s as a verification error without decoding it",
        async (_, vp) => {
            vi.restoreAllMocks();
            const decode = vi.spyOn(DeviceResponse, "decode");

            const result = await verifyText(vp);

            expect(result).toMatchObject({
                verified: false,
                failureType: "verification_error",
                failureReason:
                    "mDOC presentation is not base64url without padding",
            });
            expect(decode).not.toHaveBeenCalled();
            vi.restoreAllMocks();
        },
    );

    it("decodes a presentation in base64url", async () => {
        vi.restoreAllMocks();
        const decode = vi
            .spyOn(DeviceResponse, "decode")
            .mockReturnValue({ documents: [] } as any);

        const result = await verifyText("o2ZzdGF0dXMA");

        expect([...decode.mock.calls[0][0]]).toEqual([
            ...Buffer.from("o2ZzdGF0dXMA", "base64url"),
        ]);
        expect(result).toMatchObject({
            verified: false,
            failureReason: "mDOC document not found in device response",
        });
        vi.restoreAllMocks();
    });
});

describe("MdocverifierService claims", () => {
    it("returns a data element whose value is a CBOR map as a JSON object", async () => {
        vi.restoreAllMocks();
        const service = new MdocverifierService(
            {
                getTrustedCertificateEntries: vi.fn().mockResolvedValue([]),
            } as any,
            {} as any,
            {
                setContext: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
                debug: vi.fn(),
            } as any,
        );
        const namespace = "eu.europa.ec.eudi.pid.1";
        // Element values as @owf/mdoc decodes them: CBOR maps become Maps.
        const prettyClaims = cborDecode(
            cborEncode(
                new Map<string, unknown>([
                    ["family_name", "Mustermann"],
                    ["birth_date", new DateOnly("1964-08-12")],
                    [
                        "place_of_birth",
                        new Map([
                            ["locality", "Berlin"],
                            ["country", "DE"],
                        ]),
                    ],
                ]),
            ),
        ) as Map<string, unknown>;
        vi.spyOn(DeviceResponse, "decode").mockReturnValue({
            documents: [
                {
                    docType: namespace,
                    issuerSigned: {
                        issuerNamespaces: {
                            issuerNamespaces: new Map([[namespace, []]]),
                        },
                        getPrettyClaims: vi
                            .fn()
                            .mockReturnValue(Object.fromEntries(prettyClaims)),
                        issuerAuth: { x5chain: [new Uint8Array([1])] },
                    },
                },
            ],
        } as any);
        vi.spyOn(Verifier, "verifyDeviceResponse").mockResolvedValue(
            undefined as any,
        );
        vi.spyOn(
            service as any,
            "validateIssuerCertificateChain",
        ).mockResolvedValue({ verified: true, matchedEntity: null });

        const result = await service.verify(
            "AA",
            { protocol: "iso-18013-7", sessionTranscript: {} as any },
            { trustListSource: { lotes: [] }, policy: {} } as any,
        );

        expect(result.verified).toBe(true);
        // The claims the DCQL `values` check and the session receive.
        expect(result.claims).toEqual({
            family_name: "Mustermann",
            birth_date: "1964-08-12",
            place_of_birth: { locality: "Berlin", country: "DE" },
        });
        vi.restoreAllMocks();
    });
});

describe("shortVerificationMessage", () => {
    const failureTypes: VerificationFailureType[] = [
        "signature_invalid",
        "no_trust_chain_to_root",
        "trust_chain_not_trusted",
        "trust_list_unavailable",
        "certificate_expired",
        "x5c_missing",
        "verification_error",
    ];

    it("returns a distinct, non-verbose message for every failure type", () => {
        const messages = failureTypes.map((t) => shortVerificationMessage(t));

        // Every message is present and human-readable.
        expect(messages.every((m) => m.length > 0)).toBe(true);
        // No certificate subjects, thumbprints or list URLs leak into the UI text.
        expect(
            messages.every((m) => !/subject=|thumbprint|https?:\/\//i.test(m)),
        ).toBe(true);
        // Each failure type maps to its own message.
        expect(new Set(messages).size).toBe(failureTypes.length);
    });

    it("falls back to the generic message for an unknown/undefined type", () => {
        expect(shortVerificationMessage(undefined)).toBe(
            "The credential could not be verified.",
        );
        expect(shortVerificationMessage("verification_error")).toBe(
            "The credential could not be verified.",
        );
    });
});

// Regression guard for the case that motivated classifying at the source: the
// untrusted issuer was rejected correctly, but reported as a generic
// verification error, so a relying party could not tell "bad credential" from
// "issuer not on the trust list".
describe("classifyVerificationError", () => {
    const classify = (message: string) =>
        (
            MdocverifierService.prototype as unknown as {
                classifyVerificationError(e: unknown): string;
            }
        ).classifyVerificationError({ message });

    it("classifies an untrusted issuer as a trust failure", () => {
        expect(
            classify(
                'No trusted certificate was found while validating the X.509 chain. chain=[{"subject":"C=DE, CN=Root Tenant"}]',
            ),
        ).toBe("trust_chain_not_trusted");
    });

    it("classifies a path that breaks an RFC 5280 constraint as no_trust_chain_to_root, whatever its subject says", () => {
        expect(
            classify(
                'X.509 chain verification failed at index=0. cause=Certificate path constraint: issuing certificate is not a CA (basicConstraints cA is not TRUE) (subject="C=DE, CN=Trusted signature service", index=1)',
            ),
        ).toBe("no_trust_chain_to_root");
    });

    it("still classifies signature problems as signature_invalid", () => {
        expect(classify("Device signature must be valid")).toBe(
            "signature_invalid",
        );
    });

    it.each([
        ["expired", "Certificate has expired"],
        ["not yet valid", "Certificate is not yet valid"],
    ])(
        "classifies a %s certificate as certificate_expired, whatever its subject says",
        (_validity, cause) => {
            expect(
                classify(
                    `X.509 chain verification failed at index=1. current={"subject":"C=DE, CN=Trusted status list signature service"} cause=${cause}: notBefore=2025-11-11T00:00:00.000Z notAfter=2026-11-10T00:00:00.000Z checkedAt=2026-11-11T00:00:00.000Z`,
                ),
            ).toBe("certificate_expired");
        },
    );

    it.each(["certificate has expired", "certificate is not yet valid"])(
        "keeps a status list fetch that fails with TLS error %s unavailable",
        (tlsError) => {
            expect(
                classify(
                    `Could not fetch either a JWT or CWT as status list. Failed to fetch status list from https://status.example/1: ${tlsError}`,
                ),
            ).toBe("trust_list_unavailable");
        },
    );

    it.each([
        {
            type: "statusListEntryNotValid" as const,
            uri: "https://status.example/1",
            idx: 5,
            status: 1,
            expected: "credential_revoked",
        },
        {
            type: "statusListEntryNotValid" as const,
            uri: "https://status.example/1",
            idx: 5,
            status: 2,
            expected: "credential_suspended",
        },
        {
            type: "statusListEntryNotValid" as const,
            uri: "https://status.example/1",
            idx: 5,
            status: 3,
            expected: "verification_error",
        },
        {
            type: "identifierListEntryRevoked" as const,
            uri: "https://status.example/ids",
            id: new Uint8Array([1, 2, 3]),
            expected: "credential_revoked",
        },
    ])(
        "classifies an mDOC its list refuses ($type) as $expected, not as an unavailable trust list",
        ({ expected, ...result }) => {
            const reason = `Verifying the status list ${result.uri} failed: revoked`;
            const error = new VerificationError(reason, {
                status: "FAILED",
                category: "ISSUER_AUTH",
                check: "Status information must be valid",
                reason,
                result,
            });
            expect(
                (
                    MdocverifierService.prototype as unknown as {
                        classifyVerificationError(e: unknown): string;
                    }
                ).classifyVerificationError(error),
            ).toBe(expected);
        },
    );

    it("classifies text that is not base64url as verification_error by its type, not by its message", () => {
        expect(
            (
                MdocverifierService.prototype as unknown as {
                    classifyVerificationError(e: unknown): string;
                }
            ).classifyVerificationError(
                new MalformedBase64UrlError("signature is not base64url"),
            ),
        ).toBe("verification_error");
    });

    it.each([
        new CertificatePathLimitExceeded("signatureChecks").message,
        new CertificatePathLimitExceeded("length").message,
    ])(
        "classifies a path past the path limits (%s) as verification_error, not as an invalid signature",
        (cause) => {
            expect(classify(`Issuer certificate must be valid: ${cause}`)).toBe(
                "verification_error",
            );
        },
    );

    it("leaves a genuinely unrecognised failure generic", () => {
        expect(
            classify("The MSO must be valid at the time of verification"),
        ).toBe("verification_error");
    });
});
