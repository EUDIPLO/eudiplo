import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it } from "vitest";
import { KeyChainEntity } from "../../crypto/key/entities/key-chain.entity.js";
import {
    appliedKeyChainType,
    externalKeyIds,
    holdsPrivateKeys,
    internalChainProblems,
    isInternalChainWithPrivateKeys,
    keyChainProviderChange,
    keyChainSettingsColumns,
    keyChainSettingsSpec,
} from "./key-chain-document.js";

const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };

async function keyWithCertificate(name: string, ca: boolean) {
    const keys = (await crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ])) as CryptoKeyPair;
    const certificate = await x509.X509CertificateGenerator.createSelfSigned(
        {
            serialNumber: "01",
            name: `CN=${name}`,
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            keys,
            signingAlgorithm: algorithm,
            extensions: ca
                ? [new x509.BasicConstraintsExtension(true, undefined, true)]
                : [],
        },
        crypto,
    );
    const { kty, crv, x, y, d } = await crypto.subtle.exportKey(
        "jwk",
        keys.privateKey,
    );
    return { jwk: { kty, crv, x, y, d }, certificate };
}

describe("internal chain documents with private keys", () => {
    let root: Awaited<ReturnType<typeof keyWithCertificate>>;
    let active: Awaited<ReturnType<typeof keyWithCertificate>>;
    const spec = (overrides: Record<string, unknown> = {}) => ({
        id: "issuer",
        usageType: "attestation",
        kmsProvider: "db",
        keySource: {
            type: "private-jwk",
            jwk: root.jwk,
            activeJwk: active.jwk,
        },
        crt: [root.certificate.toString("pem")],
        // Stored internal chains keep the root after the leaf.
        activeCertificate: `${active.certificate.toString("pem")}\n${root.certificate.toString("pem")}`,
        ...overrides,
    });
    const problems = (overrides: Record<string, unknown>) =>
        internalChainProblems(spec(overrides)).map(({ code, path }) => ({
            code,
            path,
        }));

    beforeAll(async () => {
        root = await keyWithCertificate("Root CA", true);
        active = await keyWithCertificate("Signer", false);
    });

    it("applies only a private key with an active key without the importer", () => {
        expect(isInternalChainWithPrivateKeys(spec())).toBe(true);
        expect(
            isInternalChainWithPrivateKeys(
                spec({ keySource: { type: "private-jwk", jwk: root.jwk } }),
            ),
        ).toBe(false);
    });

    it("accepts matching key and certificate pairs", () => {
        expect(internalChainProblems(spec())).toEqual([]);
        expect(internalChainProblems(spec({ kmsProvider: undefined }))).toEqual(
            [],
        );
    });

    it("reports certificates of the other key", async () => {
        const swapped = await keyWithCertificate("Root CA", true);
        expect(
            problems({
                crt: [swapped.certificate.toString("pem")],
                activeCertificate: root.certificate.toString("pem"),
            }),
        ).toEqual([
            { code: "CERTIFICATE_KEY_MISMATCH", path: "/spec/crt/0" },
            {
                code: "CERTIFICATE_KEY_MISMATCH",
                path: "/spec/activeCertificate",
            },
        ]);
    });

    it("reports a root certificate that is no CA", () => {
        expect(problems({ crt: [active.certificate.toString("pem")] })).toEqual(
            [{ code: "ROOT_CERTIFICATE_NOT_CA", path: "/spec/crt/0" }],
        );
    });

    it("reports broken keys at the key and certificates that are not PEM", () => {
        expect(
            problems({
                keySource: {
                    type: "private-jwk",
                    jwk: { ...root.jwk, d: active.jwk.d },
                    activeJwk: active.jwk,
                },
                crt: [root.certificate.toString("base64")],
            }),
        ).toEqual([
            { code: "INVALID_PRIVATE_KEY", path: "/spec/keySource/jwk" },
            { code: "INVALID_CERTIFICATE", path: "/spec/crt/0" },
        ]);
    });

    it("requires the root certificate", () => {
        for (const crt of [undefined, []])
            expect(problems({ crt })).toEqual([
                { code: "ROOT_CERTIFICATE_REQUIRED", path: "/spec/crt" },
            ]);
    });

    it("reports what applying would reject or drop", () => {
        expect(
            problems({
                kmsProvider: "vault",
                crt: [
                    root.certificate.toString("pem"),
                    root.certificate.toString("pem"),
                ],
                activeCertificate: undefined,
            }),
        ).toEqual([
            { code: "INVALID_KMS_PROVIDER", path: "/spec/kmsProvider" },
            { code: "ROOT_CERTIFICATE_REQUIRED", path: "/spec/crt" },
            {
                code: "ACTIVE_CERTIFICATE_REQUIRED",
                path: "/spec/activeCertificate",
            },
        ]);
    });
});

/** A self-signed certificate in base64 DER, as bundle documents may carry it. */
async function selfSignedCertificate(ca: boolean): Promise<string> {
    const keys = (await crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ])) as CryptoKeyPair;
    const certificate = await x509.X509CertificateGenerator.createSelfSigned(
        {
            serialNumber: "01",
            name: "CN=Key chain",
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            signingAlgorithm: algorithm,
            keys,
            extensions: [
                new x509.BasicConstraintsExtension(ca, undefined, true),
            ],
        },
        crypto,
    );
    return certificate.toString("base64");
}

describe("externalKeyIds", () => {
    it("lists the root and the active key, without values that are no key ID", () => {
        expect(
            externalKeyIds({ externalKeyId: "root", activeExternalKeyId: "a" }),
        ).toEqual(["root", "a"]);
        expect(externalKeyIds({ externalKeyId: "only" })).toEqual(["only"]);
        expect(
            externalKeyIds({ externalKeyId: "", activeExternalKeyId: 1 }),
        ).toEqual([]);
    });
});

describe("appliedKeyChainType", () => {
    const jwk = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
    let standaloneCertificate: string;
    let caCertificate: string;

    beforeAll(async () => {
        standaloneCertificate = await selfSignedCertificate(false);
        caCertificate = await selfSignedCertificate(true);
    });

    it.each(["standalone", "internalChain"])(
        "follows type %s for a private key without activeJwk",
        (type) => {
            expect(
                appliedKeyChainType({
                    type,
                    keySource: { type: "private-jwk", jwk },
                    crt: [caCertificate],
                    rotationPolicy: { enabled: type === "standalone" },
                }),
            ).toBe(type);
        },
    );

    it("imports a private key without type as the importer does", () => {
        const spec = (crt: string[], enabled: boolean) => ({
            keySource: { type: "private-jwk", jwk },
            crt,
            rotationPolicy: { enabled, intervalDays: null },
        });

        expect(appliedKeyChainType(spec([caCertificate], false))).toBe(
            "standalone",
        );
        expect(appliedKeyChainType(spec([caCertificate], true))).toBe(
            "internalChain",
        );
        expect(appliedKeyChainType(spec([standaloneCertificate], true))).toBe(
            "standalone",
        );
    });

    it.each([
        [{ type: "private-jwk", jwk, activeJwk: jwk }, "internalChain"],
        [
            {
                type: "external-reference",
                provider: "vault",
                externalKeyId: "root",
                activeExternalKeyId: "leaf",
            },
            "internalChain",
        ],
        [
            {
                type: "external-reference",
                provider: "vault",
                externalKeyId: "key",
            },
            "standalone",
        ],
        [{ type: "regenerate", keyChainType: "standalone" }, "standalone"],
    ])("takes the type a key source fixes (%o)", (keySource, type) => {
        expect(appliedKeyChainType({ keySource })).toBe(type);
    });

    it("falls back to type, then to the active certificate", () => {
        const keySource = { type: "regenerate" };

        expect(appliedKeyChainType({ keySource, type: "internalChain" })).toBe(
            "internalChain",
        );
        expect(
            appliedKeyChainType({ keySource, activeCertificate: "leaf" }),
        ).toBe("internalChain");
        expect(appliedKeyChainType({ keySource })).toBe("standalone");
    });
});

describe("credential headers of key chain documents", () => {
    it("stores only the headers that are set, null without any", () => {
        expect(
            keyChainSettingsColumns({
                credentialHeaders: { x5u: true, thumbprint: true },
            }).credentialHeaders,
        ).toEqual({ x5u: true, thumbprint: true });
        expect(
            keyChainSettingsColumns({ credentialHeaders: { x5u: false } })
                .credentialHeaders,
        ).toBeNull();
        expect(keyChainSettingsColumns({}).credentialHeaders).toBeNull();
    });

    it("writes the stored headers into exports and plans, nothing for null", () => {
        const entity = Object.assign(new KeyChainEntity(), {
            rotationEnabled: false,
            credentialHeaders: { thumbprint: true },
        });
        expect(keyChainSettingsSpec(entity).credentialHeaders).toEqual({
            thumbprint: true,
        });
        entity.credentialHeaders = null;
        expect(keyChainSettingsSpec(entity).credentialHeaders).toBeUndefined();
    });
});

describe("keyChainProviderChange", () => {
    const external = (provider: string) => ({
        usageType: "attestation",
        keySource: {
            type: "external-reference",
            provider,
            externalKeyId: "pid-key",
            publicJwk: { kty: "EC" },
        },
    });
    const blocked = (id: string) => id === "hsm";

    it("says nothing when the document names the stored provider, or for a new key chain", () => {
        expect(
            keyChainProviderChange(
                "pid",
                external("hsm-globex"),
                "hsm-globex",
                blocked,
            ),
        ).toBeUndefined();
        expect(
            keyChainProviderChange("pid", external("hsm"), undefined, blocked),
        ).toBeUndefined();
    });

    // After POST /api/tenant/{id}/kms-providers/hsm/move, a folder document
    // still names 'hsm', which is blocked since 11.0.
    it("refuses a document that names the blocked provider a key chain moved away from", () => {
        expect(
            keyChainProviderChange(
                "pid",
                external("hsm"),
                "hsm-globex",
                blocked,
            ),
        ).toEqual(
            expect.objectContaining({
                severity: "error",
                code: "KMS_PROVIDER_BLOCKED",
                path: "/spec/keySource/provider",
            }),
        );
    });

    it.each([
        ["regenerate", { keySource: { type: "regenerate", provider: "hsm" } }],
        [
            "private-jwk",
            {
                kmsProvider: "hsm",
                keySource: { type: "private-jwk", jwk: { kty: "EC" } },
            },
        ],
    ])(
        "refuses a %s document on the blocked provider, which would create or import the key there",
        (_case, spec) => {
            expect(
                keyChainProviderChange("pid", spec, "hsm-globex", blocked)
                    ?.severity,
            ).toBe("error");
        },
    );

    it("refuses a document without a provider while the tenant's default is the blocked provider", () => {
        const spec = {
            usageType: "access",
            keySource: { type: "private-jwk", jwk: { kty: "EC" } },
        };
        const change = keyChainProviderChange(
            "pid",
            spec,
            "hsm-globex",
            blocked,
            "hsm",
        );
        expect(change).toMatchObject({
            code: "KMS_PROVIDER_BLOCKED",
            path: "/spec/kmsProvider",
        });
        expect(change?.message).toContain("tenant's default 'hsm'");
        // Another default is not compared.
        expect(
            keyChainProviderChange("pid", spec, "hsm-globex", blocked, "db"),
        ).toBeUndefined();
    });

    it("takes db for a regenerate document that names no provider, as the import does", () => {
        const change = keyChainProviderChange(
            "pid",
            { keySource: { type: "regenerate" } },
            "hsm-globex",
            blocked,
        );
        expect(change).toMatchObject({
            severity: "warning",
            code: "KEY_CHAIN_PROVIDER_CHANGED",
            path: "/spec/kmsProvider",
        });
        expect(change?.message).toContain("names 'db'");
    });

    it("warns for a document that moves a key chain to another provider that can be used", () => {
        const change = keyChainProviderChange(
            "pid",
            { kmsProvider: "vault", keySource: { type: "regenerate" } },
            "vault-globex",
            blocked,
        );
        expect(change).toEqual(
            expect.objectContaining({
                severity: "warning",
                code: "KEY_CHAIN_PROVIDER_CHANGED",
                path: "/spec/kmsProvider",
            }),
        );
        expect(change?.message).toContain("creates or imports its key there");
    });
});

describe("holdsPrivateKeys", () => {
    it.each([
        ["private-jwk", true],
        ["required", false],
        ["external-reference", false],
        ["regenerate", false],
    ])(
        "says for a %s key source whether the document holds private keys",
        (type, expected) => {
            expect(holdsPrivateKeys({ keySource: { type } })).toBe(expected);
        },
    );

    it("finds none in a document without a key source", () => {
        expect(holdsPrivateKeys({})).toBe(false);
    });
});
