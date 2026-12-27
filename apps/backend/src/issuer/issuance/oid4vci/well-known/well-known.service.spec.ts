import { webcrypto } from "node:crypto";
import {
    BadRequestException,
    HttpStatus,
    NotFoundException,
} from "@nestjs/common";
import * as x509 from "@peculiar/x509";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaType } from "../../../../shared/utils/media-type/media-type.enum.js";
import { IssuanceConfigurationNotFound } from "../../../configuration/issuance/domain/issuance-configuration.js";
import { WellKnownException } from "../exceptions/index.js";
import { WellKnownService } from "./well-known.service.js";

function wellKnown(issuanceConfig: object) {
    const keyChainService = {
        getAccessTokenVerificationKeys: vi.fn(
            async (_tenant, keyId: string | undefined) => [
                { kty: "EC", kid: keyId ?? "authorization-server" },
            ],
        ),
    };
    const service = Object.assign(Object.create(WellKnownService.prototype), {
        issuanceService: {
            getIssuanceConfiguration: vi.fn().mockResolvedValue(issuanceConfig),
        },
        keyChainService,
    }) as WellKnownService;
    return { service, keyChainService };
}

describe("WellKnownService JWKS of the built-in authorization server", () => {
    it("publishes the keys of the key chain the built-in server names", async () => {
        const { service, keyChainService } = wellKnown({
            authorizationServers: [
                {
                    type: "built-in",
                    id: "built-in",
                    token: { signingKeyId: "as-key", lifetimeSeconds: 900 },
                },
            ],
        });

        await expect(service.getJwks("tenant-1")).resolves.toEqual({
            keys: [{ kty: "EC", kid: "as-key" }],
        });
        expect(
            keyChainService.getAccessTokenVerificationKeys,
        ).toHaveBeenCalledWith("tenant-1", "as-key", 900);
    });

    it("falls back to the tenant's authorization server key chain", async () => {
        const { service, keyChainService } = wellKnown({
            authorizationServers: [{ type: "built-in", id: "built-in" }],
        });

        await expect(service.getJwks("tenant-1")).resolves.toEqual({
            keys: [{ kty: "EC", kid: "authorization-server" }],
        });
        expect(
            keyChainService.getAccessTokenVerificationKeys,
        ).toHaveBeenCalledWith("tenant-1", undefined, 300);
    });
});

describe("WellKnownService for a tenant without Issuer Settings", () => {
    const logger = { error: vi.fn(), warn: vi.fn() };
    beforeEach(() => {
        logger.error.mockClear();
    });
    function failing(error: Error) {
        const reject = vi.fn().mockRejectedValue(error);
        return Object.assign(Object.create(WellKnownService.prototype), {
            logger,
            buildIssuerMetadata: { execute: reject },
            sdk: { issuer: vi.fn() },
            issuanceService: { getIssuanceConfiguration: reject },
            authorizeService: { authzMetadata: reject },
            chainedAsService: { getMetadata: reject, getJwks: reject },
            authorizationServersService: {
                getMetadata: reject,
                getJwks: reject,
            },
        }) as WellKnownService;
    }

    const handlers: [string, (s: WellKnownService) => Promise<unknown>][] = [
        ["issuer metadata", (s) => s.getIssuerMetadata("verifier", false)],
        [
            "authorization server metadata",
            (s) => s.getAuthzMetadata("verifier"),
        ],
        ["JWKS", (s) => s.getJwks("verifier")],
        ["Chained AS metadata", (s) => s.getChainedAsMetadata("verifier")],
        ["Chained AS JWKS", (s) => s.getChainedAsJwks("verifier")],
        [
            "managed authorization server metadata",
            (s) => s.getManagedAuthorizationServerMetadata("verifier", "as"),
        ],
        [
            "managed authorization server JWKS",
            (s) => s.getManagedAuthorizationServerJwks("verifier", "as"),
        ],
    ];

    it.each(handlers)(
        "answers 404 for the %s of a tenant that does not issue",
        async (_name, call) => {
            const error = await call(
                failing(new IssuanceConfigurationNotFound("verifier")),
            ).catch((e: unknown) => e);

            expect(error).toBeInstanceOf(WellKnownException);
            expect((error as WellKnownException).getStatus()).toBe(404);
            expect(logger.error).not.toHaveBeenCalled();
        },
    );

    it.each(handlers)(
        "answers 500 with a fixed text and logs the reason when the %s of an issuing tenant cannot be built",
        async (_name, call) => {
            const cause = new BadRequestException(
                "Unknown KMS provider 'hsm'. Configured providers: db, vault",
            );
            const error = (await call(failing(cause)).catch(
                (e: unknown) => e,
            )) as WellKnownException;

            expect(error.getStatus()).toBe(500);
            expect(error.getResponse()).toEqual({
                error: "well_known_error",
                error_description: expect.stringMatching(
                    /^Failed to retrieve [\w ]+ for tenant verifier$/,
                ),
            });
            expect(logger.error).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining("for tenant verifier"),
                cause,
            );
        },
    );

    it("keeps the message in the well_known_error body", async () => {
        const error = await failing(
            new IssuanceConfigurationNotFound("verifier"),
        )
            .getIssuerMetadata("verifier", false)
            .catch((e: unknown) => e);

        expect((error as WellKnownException).getResponse()).toEqual({
            error: "well_known_error",
            error_description:
                "Failed to retrieve issuer metadata for tenant verifier: Issuance configuration for tenant 'verifier' not found",
        });
    });

    it("still answers 500 when the signing key chain of an issuing tenant is missing", async () => {
        const service = Object.assign(
            Object.create(WellKnownService.prototype),
            {
                buildIssuerMetadata: {
                    execute: vi.fn().mockResolvedValue({
                        credentialIssuer: {
                            credential_issuer: "https://issuer",
                        },
                    }),
                },
                sdk: { issuer: vi.fn() },
                issuanceService: {
                    getIssuanceConfiguration: vi.fn().mockResolvedValue({
                        signedMetadata: { keyChainId: "gone" },
                    }),
                },
                logger: { error: vi.fn(), warn: vi.fn() },
                certService: {
                    find: vi
                        .fn()
                        .mockRejectedValue(
                            new NotFoundException(
                                "No key chain found with usage type 'access'",
                            ),
                        ),
                },
            },
        ) as WellKnownService;

        const error = await service
            .getIssuerMetadata("issuer", true)
            .catch((e: unknown) => e);

        expect((error as WellKnownException).getStatus()).toBe(500);
        // The reason goes to the log, not to the wallet.
        expect(
            JSON.stringify((error as WellKnownException).getResponse()),
        ).not.toContain("usage type");
        expect(
            (
                service as unknown as {
                    logger: { warn: ReturnType<typeof vi.fn> };
                }
            ).logger.warn,
        ).toHaveBeenCalledWith(expect.stringContaining('"gone"'));
    });

    it("passes a WellKnownException through unchanged", async () => {
        const original = new WellKnownException("gone", HttpStatus.GONE);

        const error = await failing(original)
            .getJwks("issuer")
            .catch((e: unknown) => e);

        expect(error).toBe(original);
    });
});

describe("WellKnownService signed issuer metadata", () => {
    const metadata = { credential_issuer: "https://issuer/issuers/t" };
    let caIssuedPem: string;

    beforeAll(async () => {
        const algorithm = {
            name: "ECDSA",
            namedCurve: "P-256",
            hash: "SHA-256",
        };
        const crypto = webcrypto as Crypto;
        const keys = () =>
            crypto.subtle.generateKey(algorithm, true, [
                "sign",
                "verify",
            ]) as Promise<CryptoKeyPair>;
        const caKeys = await keys();
        const leaf = await x509.X509CertificateGenerator.create(
            {
                serialNumber: "02",
                subject: "CN=Issuer",
                issuer: "CN=Access CA",
                notBefore: new Date(Date.now() - 60_000),
                notAfter: new Date(Date.now() + 3_600_000),
                signingAlgorithm: algorithm,
                publicKey: (await keys()).publicKey,
                signingKey: caKeys.privateKey,
            },
            crypto,
        );
        caIssuedPem = leaf.toString("pem");
    });

    function issuer(signedMetadata: object | null | undefined) {
        const keyChain = { id: "access", usageType: "access" };
        const deps = {
            buildIssuerMetadata: {
                execute: vi
                    .fn()
                    .mockResolvedValue({ credentialIssuer: metadata }),
            },
            sdk: { issuer: vi.fn() },
            issuanceService: {
                getIssuanceConfiguration: vi
                    .fn()
                    .mockResolvedValue({ signedMetadata }),
            },
            certService: {
                find: vi.fn().mockResolvedValue({
                    keyId: "access",
                    keyChain,
                    crt: [],
                }),
                getCertChain: vi.fn().mockReturnValue(["leaf", "intermediate"]),
            },
            keyChainService: {
                signJWT: vi.fn().mockResolvedValue("header.payload.signature"),
            },
            logger: { error: vi.fn(), warn: vi.fn() },
        };
        const service = Object.assign(
            Object.create(WellKnownService.prototype),
            deps,
        ) as WellKnownService;
        return { service, deps, keyChain };
    }

    it("serves JSON to a request that does not ask for a JWT", async () => {
        const { service, deps } = issuer({ keyChainId: "access" });

        await expect(service.getIssuerMetadata("t", false)).resolves.toEqual({
            mediaType: MediaType.APPLICATION_JSON,
            body: metadata,
        });
        expect(deps.keyChainService.signJWT).not.toHaveBeenCalled();
    });

    it.each([null, undefined, {}, { enabled: true }])(
        "signs with the default access key chain while signedMetadata is %j",
        async (signedMetadata) => {
            const { service, deps } = issuer(signedMetadata);

            await expect(service.getIssuerMetadata("t", true)).resolves.toEqual(
                {
                    mediaType: MediaType.APPLICATION_JWT,
                    body: "header.payload.signature",
                },
            );
            // No keyId: the tenant's default access key chain.
            expect(deps.certService.find).toHaveBeenCalledWith({
                tenantId: "t",
                type: "access",
            });
            const [payload] = deps.keyChainService.signJWT.mock.calls[0];
            expect(payload.exp - payload.iat).toBe(86400);
        },
    );

    it("serves JSON instead of failing when the request also accepts JSON", async () => {
        const { service, deps } = issuer({ keyChainId: "gone" });
        deps.certService.find.mockRejectedValue(new Error("not found"));

        await expect(
            service.getIssuerMetadata("t", true, true),
        ).resolves.toEqual({
            mediaType: MediaType.APPLICATION_JSON,
            body: metadata,
        });
        expect(deps.logger.warn).toHaveBeenCalledWith(
            expect.stringContaining("Serving unsigned issuer metadata"),
        );
        // A request for JWT only still fails.
        const error = await service
            .getIssuerMetadata("t", true, false)
            .catch((e: unknown) => e);
        expect((error as WellKnownException).getStatus()).toBe(500);
    });

    it("serves JSON to a JWT request when signing is turned off", async () => {
        const { service, deps } = issuer({
            enabled: false,
            keyChainId: "access",
        });

        await expect(service.getIssuerMetadata("t", true)).resolves.toEqual({
            mediaType: MediaType.APPLICATION_JSON,
            body: metadata,
        });
        expect(deps.certService.find).not.toHaveBeenCalled();
    });

    it("signs with the configured key chain, its chain in x5c", async () => {
        const { service, deps } = issuer({
            keyChainId: "access",
            lifetimeSeconds: 600,
        });
        deps.certService.find.mockResolvedValue({
            keyId: "access",
            crt: [],
            keyChain: {
                id: "access",
                usageType: "access",
                activeCertificate: caIssuedPem,
            },
        });

        await expect(service.getIssuerMetadata("t", true)).resolves.toEqual({
            mediaType: MediaType.APPLICATION_JWT,
            body: "header.payload.signature",
        });
        expect(deps.certService.find).toHaveBeenCalledWith({
            tenantId: "t",
            type: "access",
            keyId: "access",
        });
        const [payload, header, tenant, keyId] =
            deps.keyChainService.signJWT.mock.calls[0];
        expect(header).toEqual({
            typ: "openidvci-issuer-metadata+jwt",
            x5c: ["leaf", "intermediate"],
        });
        expect(payload).toMatchObject({
            ...metadata,
            iss: metadata.credential_issuer,
            sub: metadata.credential_issuer,
        });
        expect(payload.exp - payload.iat).toBe(600);
        expect([tenant, keyId]).toEqual(["t", "access"]);
    });

    it("answers 500 without naming the key chain when it stopped qualifying", async () => {
        const { service, deps } = issuer({ keyChainId: "secret-name" });
        deps.certService.find.mockResolvedValue({
            keyId: "secret-name",
            crt: [],
            keyChain: { id: "secret-name", usageType: "access" },
        });

        const error = await service
            .getIssuerMetadata("t", true)
            .catch((e: unknown) => e);

        expect((error as WellKnownException).getStatus()).toBe(500);
        expect(
            JSON.stringify((error as WellKnownException).getResponse()),
        ).not.toContain("secret-name");
        expect(deps.logger.warn).toHaveBeenCalledWith(
            expect.stringContaining("secret-name"),
        );
        expect(deps.keyChainService.signJWT).not.toHaveBeenCalled();
    });
});
