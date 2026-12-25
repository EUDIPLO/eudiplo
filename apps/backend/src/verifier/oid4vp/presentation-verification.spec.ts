import { createHash } from "node:crypto";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { base64url } from "jose";
import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../session/domain/session-data.js";
import { MdocCredentialVerifierFormat } from "../presentations/adapters/mdoc-credential-verifier-format.js";
import { SdJwtCredentialVerifierFormat } from "../presentations/adapters/sd-jwt-credential-verifier-format.js";
import { CredentialVerifierFormatRegistry } from "../presentations/application/credential-verifier-format-registry.js";
import {
    CredentialVerificationFailedError,
    UnknownPresentedCredentialError,
    VerifyPresentationResponse,
} from "../presentations/application/verify-presentation-response.js";
import { SdJwtVerificationError } from "../presentations/credential/sdjwtvcverifier/sdjwtvcverifier.service.js";
import { UnknownClaimSetReferenceError } from "../presentations/domain/dcql-claim-policy.js";
import type { PresentationConfig } from "../presentations/entities/presentation-config.entity.js";
import { IncompletePresentationException } from "../presentations/exceptions/incomplete-presentation.exception.js";
import { InvalidTrustedAuthoritiesError } from "../presentations/ports/trust-list-ref-resolver.js";
import { Oid4vpService } from "./oid4vp.service.js";

/**
 * Characterizes presentation verification at the OID4VP service boundary:
 * the use case with the real format adapters over mocked format verifiers,
 * and the mapping of its errors to HTTP exceptions.
 */

const encode = (value: unknown) =>
    base64url.encode(Buffer.from(JSON.stringify(value)));

function requestObject(payload: Record<string, unknown>): string {
    return `${encode({ alg: "none" })}.${encode(payload)}.sig`;
}

type DcqlCredential = {
    id: string;
    format: "dc+sd-jwt" | "mso_mdoc";
    meta?: { vct_values?: string[]; doctype_value?: string };
    claims?: Array<{
        id?: string;
        path: string[];
        values?: Array<string | number | boolean>;
    }>;
    claim_sets?: string[][];
    trusted_authorities?: unknown[];
};

function setup(
    credentials: DcqlCredential[],
    options: {
        session?: Partial<SessionData>;
        request?: Record<string, unknown>;
        sdJwtPayload?: Record<string, unknown>;
        mdocResult?: Record<string, unknown>;
        resolveTrustListRefs?: ReturnType<typeof vi.fn>;
        allowUntrustedIssuers?: boolean;
    } = {},
) {
    const sdJwt = {
        verify: vi.fn().mockResolvedValue({
            payload: options.sdJwtPayload ?? {
                given_name: "Erika",
                cnf: { jwk: {} },
                status: {},
            },
        }),
    };
    const mdoc = {
        verify: vi.fn().mockResolvedValue(
            options.mdocResult ?? {
                verified: true,
                claims: { age_over_18: true },
                payload: "",
            },
        ),
    };
    const trustedAuthorities = {
        resolveTrustListRefsForTenant:
            options.resolveTrustListRefs ?? vi.fn().mockResolvedValue([]),
    };
    const logger = {
        setContext: vi.fn(),
        assign: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        warn: vi.fn(),
    };
    const verifyPresentationResponse = new VerifyPresentationResponse(
        new CredentialVerifierFormatRegistry([
            new SdJwtCredentialVerifierFormat(sdJwt as any, logger as any),
            new MdocCredentialVerifierFormat(mdoc as any, logger as any),
        ]),
        trustedAuthorities as any,
        { publicUrl: "https://eudiplo.example" },
    );
    const oid4vp = Object.assign(
        Object.create(Oid4vpService.prototype) as Oid4vpService,
        {
            verifyPresentationResponse,
            logger,
            traceService: { getSpan: () => undefined },
        },
    ) as unknown as {
        verifyPresentation: (
            res: unknown,
            config: PresentationConfig,
            session: SessionData,
        ) => Promise<unknown>;
    };
    const service = {
        parseResponse: (
            res: unknown,
            config: PresentationConfig,
            session: SessionData,
        ) => oid4vp.verifyPresentation(res, config, session),
    };
    const config = {
        tenantId: "tenant",
        // These cases are about other checks; the requirement itself has its
        // own case.
        allowUntrustedIssuers: options.allowUntrustedIssuers ?? true,
        dcql_query: { credentials },
    } as unknown as PresentationConfig;
    const session = {
        id: "session",
        tenantId: "tenant",
        vp_nonce: "nonce",
        clientId: "client",
        responseUri: "https://eudiplo.example/response",
        requestObject: requestObject({
            nonce: "request-nonce",
            client_id: "x509_hash:client",
            response_uri: "https://eudiplo.example/response",
            response_mode: "direct_post.jwt",
            dcql_query: { credentials },
            ...options.request,
        }),
        ...options.session,
    } as SessionData;
    return { service, config, session, sdJwt, mdoc, trustedAuthorities };
}

describe("OID4VP presentation verification", () => {
    it("rejects responses missing a required credential", async () => {
        const { service, config, session } = setup([
            { id: "pid", format: "dc+sd-jwt" },
            { id: "mdl", format: "mso_mdoc" },
        ]);
        const error = await service
            .parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            )
            .catch((e) => e);
        expect(error).toBeInstanceOf(IncompletePresentationException);
        expect(error.message).toBe("Missing required credentials: mdl");
    });

    it("rejects credential ids that are not in the config", async () => {
        const { service, config, session } = setup([], {});
        await expect(
            service.parseResponse(
                { vp_token: { other: ["vp"] } } as any,
                config,
                session,
            ),
        ).rejects.toThrow(
            new ConflictException(
                "other not found in the presentation config",
                {
                    cause: new UnknownPresentedCredentialError("other"),
                },
            ),
        );
    });

    it("verifies SD-JWT VCs with key binding and strips cnf and status", async () => {
        const { service, config, session, sdJwt } = setup(
            [
                {
                    id: "pid",
                    format: "dc+sd-jwt",
                    claims: [{ path: ["address", "locality"] }],
                },
            ],
            {
                sdJwtPayload: {
                    address: { locality: "Berlin" },
                    cnf: { jwk: {} },
                    status: {},
                },
            },
        );

        await expect(
            service.parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            ),
        ).resolves.toEqual([
            {
                id: "pid",
                values: [
                    {
                        address: { locality: "Berlin" },
                        cnf: undefined,
                        status: undefined,
                    },
                ],
            },
        ]);
        expect(sdJwt.verify).toHaveBeenCalledWith(
            "vp",
            expect.objectContaining({
                keyBindingNonce: "nonce",
                keyBindingAudience: "x509_hash:client",
                skewSeconds: expect.any(Number),
            }),
        );
        // The requested claims are checked on the disclosed payload, not by
        // the library's dotted claim keys.
        expect(sdJwt.verify.mock.calls[0][1]).not.toHaveProperty(
            "requiredClaimKeys",
        );
    });

    // A claim name is one path element, whatever it contains: the library's
    // dotted keys escape `.` as `~1` and `~` as `~0` (issue #1956).
    describe.each<[string, string[], Record<string, unknown>]>([
        [
            "a dot (URI)",
            ["https://example.com/claims/x"],
            { "https://example.com/claims/x": "M-4711" },
        ],
        ["a tilde", ["member~id"], { "member~id": "M-4711" }],
        [
            "a dot below the top level",
            ["claims", "https://example.com/x"],
            { claims: { "https://example.com/x": "M-4711" } },
        ],
    ])("SD-JWT VC claim names with %s", (_name, path, disclosed) => {
        it("accepts the claim when it is disclosed", async () => {
            const { service, config, session } = setup(
                [{ id: "pid", format: "dc+sd-jwt", claims: [{ path }] }],
                { sdJwtPayload: { ...disclosed, cnf: { jwk: {} } } },
            );
            await expect(
                service.parseResponse(
                    { vp_token: { pid: ["vp"] } } as any,
                    config,
                    session,
                ),
            ).resolves.toEqual([
                {
                    id: "pid",
                    values: [
                        { ...disclosed, cnf: undefined, status: undefined },
                    ],
                },
            ]);
        });

        it("rejects the presentation when the claim is not disclosed", async () => {
            const { service, config, session } = setup(
                [{ id: "pid", format: "dc+sd-jwt", claims: [{ path }] }],
                { sdJwtPayload: { given_name: "Erika", cnf: { jwk: {} } } },
            );
            const error = await service
                .parseResponse(
                    { vp_token: { pid: ["vp"] } } as any,
                    config,
                    session,
                )
                .catch((e) => e);
            expect(error).toBeInstanceOf(IncompletePresentationException);
            expect(error.message).toBe(
                `Missing required claims for credential 'pid': ${path.join(".")}`,
            );
        });
    });

    it("checks the KB-JWT transaction data hashes and answers a mismatch with 400", async () => {
        const entry = base64url.encode(
            JSON.stringify({ type: "payment", credential_ids: ["pid"] }),
        );
        const hash = createHash("sha256").update(entry).digest("base64url");
        const { service, config, session, sdJwt } = setup(
            [{ id: "pid", format: "dc+sd-jwt" }],
            { request: { transaction_data: [entry] } },
        );
        const respond = () =>
            service.parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            );

        sdJwt.verify.mockResolvedValueOnce({
            payload: { given_name: "Erika" },
            kb: { payload: { transaction_data_hashes: [hash] } },
        });
        await expect(respond()).resolves.toHaveLength(1);

        // Without a KB-JWT the adapter hands over no hashes.
        sdJwt.verify.mockResolvedValueOnce({
            payload: { given_name: "Erika" },
        });
        const error = await respond().catch((e) => e);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.message).toContain(
            "Transaction data entry 0 has no matching hash",
        );
    });

    it("uses the expected origin as SD-JWT key binding audience for the DC API", async () => {
        const { service, config, session, sdJwt } = setup(
            [{ id: "pid", format: "dc+sd-jwt" }],
            {
                session: { useDcApi: true },
                request: { expected_origins: ["wallet.example/path"] },
            },
        );
        await service.parseResponse(
            { vp_token: { pid: ["vp"] } } as any,
            config,
            session,
        );
        expect(sdJwt.verify.mock.calls[0][1].keyBindingAudience).toBe(
            "origin:http://wallet.example",
        );
    });

    it("rejects SD-JWT VCs that satisfy no claim set", async () => {
        const { service, config, session } = setup([
            {
                id: "pid",
                format: "dc+sd-jwt",
                claims: [
                    { id: "a", path: ["age"] },
                    { id: "b", path: ["birthdate"] },
                ],
                claim_sets: [["a"], ["b"]],
            },
        ]);
        const error = await service
            .parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            )
            .catch((e) => e);
        expect(error).toBeInstanceOf(IncompletePresentationException);
        expect(error.message).toBe(
            'Credential "pid" does not satisfy any claim_set',
        );
    });

    it("rejects claim sets referencing unknown claims as a bad request", async () => {
        const { service, config, session } = setup([
            {
                id: "pid",
                format: "dc+sd-jwt",
                claims: [{ id: "a", path: ["age"] }],
                claim_sets: [["missing"]],
            },
        ]);
        await expect(
            service.parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            ),
        ).rejects.toThrow(
            new BadRequestException(
                "claim_sets references unknown claim id 'missing' for credential 'pid'",
                { cause: new UnknownClaimSetReferenceError("missing", "pid") },
            ),
        );
    });

    it("verifies mdocs with the OpenID4VP handover from the request object", async () => {
        const { service, config, session, mdoc } = setup([
            {
                id: "mdl",
                format: "mso_mdoc",
                claims: [{ path: ["org.iso.18013.5.1", "age_over_18"] }],
            },
        ]);
        await expect(
            service.parseResponse(
                { vp_token: { mdl: ["device-response"] } } as any,
                config,
                session,
            ),
        ).resolves.toEqual([{ id: "mdl", values: [{ age_over_18: true }] }]);
        expect(mdoc.verify).toHaveBeenCalledWith(
            "device-response",
            {
                protocol: "openid4vp",
                nonce: "request-nonce",
                clientId: "x509_hash:client",
                responseUri: "https://eudiplo.example/response",
                responseMode: "direct_post.jwt",
                jwkThumbprint: undefined,
            },
            expect.any(Object),
            [["org.iso.18013.5.1", "age_over_18"]],
        );
    });

    it("rejects mdocs missing a requested element", async () => {
        const { service, config, session } = setup([
            {
                id: "mdl",
                format: "mso_mdoc",
                claims: [{ path: ["org.iso.18013.5.1", "given_name"] }],
            },
        ]);
        const error = await service
            .parseResponse(
                { vp_token: { mdl: ["dr"] } } as any,
                config,
                session,
            )
            .catch((e) => e);
        expect(error).toBeInstanceOf(IncompletePresentationException);
        expect(error.message).toBe(
            "Missing required claims for credential 'mdl': org.iso.18013.5.1.given_name",
        );
    });

    it("maps mdoc verification failures to a short reason", async () => {
        const { service, config, session } = setup(
            [{ id: "mdl", format: "mso_mdoc" }],
            {
                mdocResult: {
                    verified: false,
                    claims: {},
                    docType: "org.iso.18013.5.1.mDL",
                    failureType: "trust_chain_not_trusted",
                    failureReason: "verbose details",
                },
            },
        );
        const error = await service
            .parseResponse(
                { vp_token: { mdl: ["dr"] } } as any,
                config,
                session,
            )
            .catch((e: any) => e);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.message).toBe(
            'mDOC verification failed for credential "mdl": certificate chain does not match any trusted entity',
        );
        // The structured failure travels as the cause for the session outcome.
        expect(error.cause).toBeInstanceOf(CredentialVerificationFailedError);
        expect(error.cause).toMatchObject({
            credentialId: "mdl",
            failure: {
                type: "trust_chain_not_trusted",
                reason: "verbose details",
            },
            credential: {
                format: "mso_mdoc",
                docType: "org.iso.18013.5.1.mDL",
            },
        });
    });

    it("reports classified SD-JWT VC failures like mdoc failures", async () => {
        const { service, config, session, sdJwt } = setup([
            { id: "pid", format: "dc+sd-jwt" },
        ]);
        sdJwt.verify.mockRejectedValue(
            new SdJwtVerificationError(
                "trust_chain_not_trusted",
                "verbose details",
            ),
        );
        const error = await service
            .parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            )
            .catch((e: any) => e);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.message).toBe(
            'SD-JWT VC verification failed for credential "pid": The credential issuer is not in the trusted list.',
        );
        expect(error.cause).toMatchObject({
            credentialId: "pid",
            failure: {
                type: "trust_chain_not_trusted",
                reason: "verbose details",
            },
            credential: { format: "dc+sd-jwt" },
        });
    });

    it("rejects incomplete trusted_authorities as a bad request", async () => {
        const { service, config, session } = setup(
            [{ id: "pid", format: "dc+sd-jwt" }],
            {
                resolveTrustListRefs: vi
                    .fn()
                    .mockRejectedValue(
                        new InvalidTrustedAuthoritiesError("invalid"),
                    ),
            },
        );
        await expect(
            service.parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            ),
        ).rejects.toThrow(
            new BadRequestException("invalid", {
                cause: new InvalidTrustedAuthoritiesError("invalid"),
            }),
        );
    });
    it("rejects a config without trusted_authorities as a bad request", async () => {
        const { service, config, session, sdJwt } = setup(
            [{ id: "pid", format: "dc+sd-jwt" }],
            { allowUntrustedIssuers: false },
        );
        const error = await service
            .parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            )
            .catch((e) => e);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.message).toContain(
            "Credential queries without trusted_authorities: pid.",
        );
        expect(sdJwt.verify).not.toHaveBeenCalled();
    });

    it("rejects credentials of unsupported formats as a conflict", async () => {
        const { service, config, session } = setup([
            { id: "pid", format: "jwt_vc_json" as any },
        ]);
        await expect(
            service.parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            ),
        ).rejects.toThrow(
            new ConflictException("Unsupported credential type: jwt_vc_json"),
        );
    });

    it("passes SD-JWT VC verification errors through unchanged", async () => {
        const failure = new Error("KB-JWT nonce mismatch");
        const { service, config, session, sdJwt } = setup([
            { id: "pid", format: "dc+sd-jwt" },
        ]);
        sdJwt.verify.mockRejectedValue(failure);
        await expect(
            service.parseResponse(
                { vp_token: { pid: ["vp"] } } as any,
                config,
                session,
            ),
        ).rejects.toBe(failure);
    });

    it("verifies mdocs with the DC API handover", async () => {
        const { service, config, session, mdoc } = setup(
            [{ id: "mdl", format: "mso_mdoc" }],
            {
                session: { useDcApi: true },
                request: { expected_origins: ["https://wallet.example"] },
            },
        );
        await service.parseResponse(
            { vp_token: { mdl: ["dr"] } } as any,
            config,
            session,
        );
        expect(mdoc.verify.mock.calls[0][1]).toEqual({
            protocol: "dc_api",
            nonce: "request-nonce",
            origin: "https://wallet.example",
            jwkThumbprint: undefined,
        });
    });

    it("verifies each mdoc claim set option and reports the last failure", async () => {
        const { service, config, session, mdoc } = setup([
            {
                id: "mdl",
                format: "mso_mdoc",
                claims: [
                    { id: "a", path: ["ns", "age_over_18"] },
                    { id: "b", path: ["ns", "birth_date"] },
                ],
                claim_sets: [["a"], ["b"]],
            },
        ]);
        mdoc.verify
            .mockRejectedValueOnce(new Error("boom"))
            .mockResolvedValueOnce({
                verified: false,
                claims: {},
                failureType: "signature_invalid",
            });
        const error = await service
            .parseResponse(
                { vp_token: { mdl: ["dr"] } } as any,
                config,
                session,
            )
            .catch((e: any) => e);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.message).toBe(
            'mDOC verification failed for credential "mdl": mDOC signature is invalid',
        );
        expect(error.cause.failure.type).toBe("signature_invalid");
        expect(mdoc.verify.mock.calls.map((call) => call[3])).toEqual([
            [["ns", "age_over_18"]],
            [["ns", "birth_date"]],
        ]);
    });

    it("accepts the first mdoc claim set option that is disclosed", async () => {
        const { service, config, session } = setup([
            {
                id: "mdl",
                format: "mso_mdoc",
                claims: [
                    { id: "a", path: ["ns", "given_name"] },
                    { id: "b", path: ["ns", "age_over_18"] },
                ],
                claim_sets: [["a"], ["b"]],
            },
        ]);
        await expect(
            service.parseResponse(
                { vp_token: { mdl: ["dr"] } } as any,
                config,
                session,
            ),
        ).resolves.toEqual([{ id: "mdl", values: [{ age_over_18: true }] }]);
    });

    it("rejects mdocs that verify but satisfy no claim set", async () => {
        const { service, config, session } = setup([
            {
                id: "mdl",
                format: "mso_mdoc",
                claims: [{ id: "a", path: ["ns", "given_name"] }],
                claim_sets: [["a"]],
            },
        ]);
        const error = await service
            .parseResponse(
                { vp_token: { mdl: ["dr"] } } as any,
                config,
                session,
            )
            .catch((e) => e);
        expect(error).toBeInstanceOf(IncompletePresentationException);
        expect(error.message).toBe(
            'Credential "mdl" does not satisfy any claim_set',
        );
    });
});

describe("DCQL credential type", () => {
    const pidSdJwt: DcqlCredential = {
        id: "pid",
        format: "dc+sd-jwt",
        meta: { vct_values: ["urn:eudi:pid:1"] },
    };
    const pidMdoc: DcqlCredential = {
        id: "pid",
        format: "mso_mdoc",
        meta: { doctype_value: "eu.europa.ec.eudi.pid.1" },
    };
    const flows = [
        { name: "redirect", session: {}, request: {} },
        {
            name: "DC API",
            session: { useDcApi: true },
            request: { expected_origins: ["https://wallet.example"] },
        },
    ];
    const parse = (
        credentials: DcqlCredential[],
        flow: (typeof flows)[number],
        options: Parameters<typeof setup>[1] = {},
    ) => {
        const { service, config, session } = setup(credentials, {
            ...options,
            session: flow.session,
            request: flow.request,
        });
        return service.parseResponse(
            { vp_token: { pid: ["vp"] } } as any,
            config,
            session,
        );
    };
    const expectTypeMismatch = async (result: Promise<unknown>) => {
        const error = await result.catch((e) => e);
        expect(error).toBeInstanceOf(IncompletePresentationException);
        expect(error.code).toBe("credential_type_mismatch");
        return error;
    };

    for (const flow of flows) {
        describe(flow.name, () => {
            it("rejects an SD-JWT VC whose vct is not in vct_values", async () => {
                const error = await expectTypeMismatch(
                    parse([pidSdJwt], flow, {
                        sdJwtPayload: { vct: "urn:eudi:other:1", cnf: {} },
                    }),
                );
                expect(error.message).toBe(
                    "Credential 'pid' is not of a requested type: vct_values accepts urn:eudi:pid:1",
                );
            });

            it("accepts an SD-JWT VC whose vct is in vct_values", async () => {
                await expect(
                    parse([pidSdJwt], flow, {
                        sdJwtPayload: { vct: "urn:eudi:pid:1", cnf: {} },
                    }),
                ).resolves.toEqual([
                    {
                        id: "pid",
                        values: [
                            {
                                vct: "urn:eudi:pid:1",
                                cnf: undefined,
                                status: undefined,
                            },
                        ],
                    },
                ]);
            });

            it("rejects an mdoc whose docType is not doctype_value", async () => {
                await expectTypeMismatch(
                    parse([pidMdoc], flow, {
                        mdocResult: {
                            verified: true,
                            claims: { family_name: "Mustermann" },
                            docType: "org.iso.18013.5.1.mDL",
                        },
                    }),
                );
            });

            it("accepts an mdoc whose docType is doctype_value", async () => {
                await expect(
                    parse([pidMdoc], flow, {
                        mdocResult: {
                            verified: true,
                            claims: { family_name: "Mustermann" },
                            docType: "eu.europa.ec.eudi.pid.1",
                        },
                    }),
                ).resolves.toEqual([
                    { id: "pid", values: [{ family_name: "Mustermann" }] },
                ]);
            });
        });
    }

    it("reports another docType before an unsatisfied claim set", async () => {
        await expectTypeMismatch(
            parse(
                [
                    {
                        ...pidMdoc,
                        claims: [{ id: "a", path: ["ns", "given_name"] }],
                        claim_sets: [["a"]],
                    },
                ],
                flows[0],
                {
                    mdocResult: {
                        verified: true,
                        claims: { family_name: "Mustermann" },
                        docType: "org.iso.18013.5.1.mDL",
                    },
                },
            ),
        );
    });

    it("rejects an mdoc of another docType that satisfies a claim set", async () => {
        await expectTypeMismatch(
            parse(
                [
                    {
                        ...pidMdoc,
                        claims: [{ id: "a", path: ["ns", "family_name"] }],
                        claim_sets: [["a"]],
                    },
                ],
                flows[0],
                {
                    mdocResult: {
                        verified: true,
                        claims: { family_name: "Mustermann" },
                        docType: "org.iso.18013.5.1.mDL",
                    },
                },
            ),
        );
    });
});

describe("DCQL claim values", () => {
    const parse = (
        credentials: DcqlCredential[],
        options: Parameters<typeof setup>[1],
        vpToken: Record<string, string[]>,
    ) => {
        const { service, config, session } = setup(credentials, options);
        return service.parseResponse({ vp_token: vpToken }, config, session);
    };
    const rejection = (promise: Promise<unknown>) =>
        promise.then(
            () => {
                throw new Error("expected the presentation to be rejected");
            },
            (error) => error,
        );

    describe("SD-JWT VC", () => {
        const over18 = (
            values: Array<string | number | boolean>,
        ): DcqlCredential[] => [
            {
                id: "pid",
                format: "dc+sd-jwt",
                claims: [{ path: ["age_equal_or_over", "18"], values }],
            },
        ];
        const presented = (value: unknown) => ({
            sdJwtPayload: { age_equal_or_over: { "18": value } },
        });

        it("accepts a disclosed value that is one of the requested values", async () => {
            await expect(
                parse(over18([true]), presented(true), { pid: ["vp"] }),
            ).resolves.toEqual([
                {
                    id: "pid",
                    values: [
                        {
                            age_equal_or_over: { "18": true },
                            cnf: undefined,
                            status: undefined,
                        },
                    ],
                },
            ]);
        });

        it("rejects a wrong value with claim_value_mismatch and no value in the message", async () => {
            const error = await rejection(
                parse(over18([true]), presented(false), { pid: ["vp"] }),
            );
            expect(error).toBeInstanceOf(IncompletePresentationException);
            expect(error.code).toBe("claim_value_mismatch");
            expect(error.message).toBe(
                "Disclosed claim values do not match the requested values for credential 'pid': age_equal_or_over.18",
            );
            expect(error.details).toEqual({
                mismatchedClaims: { pid: ["age_equal_or_over.18"] },
            });
            expect(error.message).not.toContain("false");
        });

        it("rejects a value of the wrong type", async () => {
            const error = await rejection(
                parse(over18([true]), presented("true"), { pid: ["vp"] }),
            );
            expect(error.code).toBe("claim_value_mismatch");
        });

        it("accepts a claim set whose claims match and rejects value mismatches in all of them", async () => {
            const credentials: DcqlCredential[] = [
                {
                    id: "pid",
                    format: "dc+sd-jwt",
                    claims: [
                        {
                            id: "over21",
                            path: ["age_equal_or_over", "21"],
                            values: [true],
                        },
                        {
                            id: "over18",
                            path: ["age_equal_or_over", "18"],
                            values: [true],
                        },
                    ],
                    claim_sets: [["over21"], ["over18"]],
                },
            ];

            await expect(
                parse(
                    credentials,
                    {
                        sdJwtPayload: {
                            age_equal_or_over: { "18": true, "21": false },
                        },
                    },
                    { pid: ["vp"] },
                ),
            ).resolves.toHaveLength(1);

            const error = await rejection(
                parse(
                    credentials,
                    { sdJwtPayload: { age_equal_or_over: { "18": false } } },
                    { pid: ["vp"] },
                ),
            );
            expect(error.code).toBe("claim_value_mismatch");
            expect(error.details).toEqual({
                mismatchedClaims: { pid: ["age_equal_or_over.18"] },
            });
        });

        it("keeps undisclosed claim sets an incomplete presentation", async () => {
            const error = await rejection(
                parse(
                    [
                        {
                            id: "pid",
                            format: "dc+sd-jwt",
                            claims: [
                                {
                                    id: "over18",
                                    path: ["age_equal_or_over", "18"],
                                    values: [true],
                                },
                            ],
                            claim_sets: [["over18"]],
                        },
                    ],
                    { sdJwtPayload: { given_name: "Erika" } },
                    { pid: ["vp"] },
                ),
            );
            expect(error).toBeInstanceOf(IncompletePresentationException);
            expect(error.code).toBeUndefined();
            expect(error.message).toBe(
                'Credential "pid" does not satisfy any claim_set',
            );
        });
    });

    describe("mDOC", () => {
        const namespace = "eu.europa.ec.eudi.pid.1";
        const over18 = (
            values: Array<string | number | boolean>,
        ): DcqlCredential[] => [
            {
                id: "pid",
                format: "mso_mdoc",
                claims: [{ path: [namespace, "age_over_18"], values }],
            },
        ];
        const presented = (claims: Record<string, unknown>) => ({
            mdocResult: { verified: true, claims },
        });

        it("accepts a disclosed value that is one of the requested values", async () => {
            await expect(
                parse(over18([true]), presented({ age_over_18: true }), {
                    pid: ["dr"],
                }),
            ).resolves.toEqual([
                { id: "pid", values: [{ age_over_18: true }] },
            ]);
        });

        it("rejects a wrong value with claim_value_mismatch", async () => {
            const error = await rejection(
                parse(over18([true]), presented({ age_over_18: false }), {
                    pid: ["dr"],
                }),
            );
            expect(error).toBeInstanceOf(IncompletePresentationException);
            expect(error.code).toBe("claim_value_mismatch");
            expect(error.message).toBe(
                `Disclosed claim values do not match the requested values for credential 'pid': ${namespace}.age_over_18`,
            );
        });

        it("rejects a value of the wrong type", async () => {
            const error = await rejection(
                parse(over18([true]), presented({ age_over_18: "true" }), {
                    pid: ["dr"],
                }),
            );
            expect(error.code).toBe("claim_value_mismatch");

            const integer = await rejection(
                parse(over18([18]), presented({ age_over_18: "18" }), {
                    pid: ["dr"],
                }),
            );
            expect(integer.code).toBe("claim_value_mismatch");
        });

        it("tries the next claim set when values do not match and reports mismatches of all sets", async () => {
            const credentials: DcqlCredential[] = [
                {
                    id: "pid",
                    format: "mso_mdoc",
                    claims: [
                        {
                            id: "over21",
                            path: [namespace, "age_over_21"],
                            values: [true],
                        },
                        {
                            id: "over18",
                            path: [namespace, "age_over_18"],
                            values: [true],
                        },
                    ],
                    claim_sets: [["over21"], ["over18"]],
                },
            ];

            await expect(
                parse(
                    credentials,
                    presented({ age_over_18: true, age_over_21: false }),
                    { pid: ["dr"] },
                ),
            ).resolves.toEqual([
                {
                    id: "pid",
                    values: [{ age_over_18: true, age_over_21: false }],
                },
            ]);

            const error = await rejection(
                parse(
                    credentials,
                    presented({ age_over_18: false, age_over_21: false }),
                    { pid: ["dr"] },
                ),
            );
            expect(error.code).toBe("claim_value_mismatch");
            expect(error.details).toEqual({
                mismatchedClaims: {
                    pid: [
                        `${namespace}.age_over_21`,
                        `${namespace}.age_over_18`,
                    ],
                },
            });
        });

        it("keeps a missing element an incomplete presentation", async () => {
            const error = await rejection(
                parse(over18([true]), presented({ given_name: "Erika" }), {
                    pid: ["dr"],
                }),
            );
            expect(error).toBeInstanceOf(IncompletePresentationException);
            expect(error.code).toBeUndefined();
            expect(error.message).toBe(
                `Missing required claims for credential 'pid': ${namespace}.age_over_18`,
            );
        });
    });
});
