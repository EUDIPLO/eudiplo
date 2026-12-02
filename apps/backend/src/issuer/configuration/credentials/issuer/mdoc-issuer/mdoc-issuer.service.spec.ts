import { createHash, verify, X509Certificate } from "node:crypto";
import { DateOnly, IssuerSigned } from "@owf/mdoc";
import * as x509 from "@peculiar/x509";
import { exportJWK } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { CertService } from "../../../../../crypto/key/cert/cert.service.js";
import type { KeyChainService } from "../../../../../crypto/key/key-chain.service.js";
import type { SessionData } from "../../../../../session/domain/session-data.js";
import type { StatusListService } from "../../../../status-list/status-list.service.js";
import { InvalidCredentialClaims } from "../../domain/credential-claims-validation.js";
import type { CredentialConfiguration } from "../../domain/credential-configuration.js";
import { CredentialOutlivesSigningCertificate } from "../../domain/signing-certificate-coverage.js";
import type { ClaimFieldDefinition } from "../../utils/types.js";
import { MdocIssuerService } from "./mdoc-issuer.service.js";

const NAMESPACE = "eu.europa.ec.eudi.pid.1";
const TAG_1004 = [0xd9, 0x03, 0xec];
const TAG_0 = [0xc0];

/** The encoded IssuerSignedItem bytes of each element, by identifier. */
function itemBytes(issuerSigned: IssuerSigned): Map<string, Uint8Array> {
    const result = new Map<string, Uint8Array>();
    for (const item of issuerSigned.issuerNamespaces?.issuerNamespaces.get(
        NAMESPACE,
    ) ?? []) {
        result.set(item.elementIdentifier, item.encode());
    }
    return result;
}

/** Whether `bytes` holds `prefix` directly followed by the CBOR text string `text`. */
function hasTagged(bytes: Uint8Array, prefix: number[], text: string): boolean {
    const encodedText = new TextEncoder().encode(text);
    const needle = [...prefix, 0x60 + encodedText.length, ...encodedText];
    const haystack = Array.from(bytes);
    return haystack.some((_, start) =>
        needle.every((byte, offset) => haystack[start + offset] === byte),
    );
}

const COSE_CHAIN_URL =
    "https://issuer.example/issuers/tenant/key-chains/attestation/certificates/t/cose";

describe("MdocIssuerService date claims", () => {
    let service: MdocIssuerService;
    let deviceKey: Record<string, unknown>;
    let certificateNotAfter: Date;
    /** End of the chain when a CA certificate ends before the leaf. */
    let chainEnd: Date | undefined;
    /** The key chain the issuer reads; tests set its credentialHeaders. */
    let keyChain: Record<string, unknown>;
    let leafDer: Uint8Array;

    beforeAll(async () => {
        x509.cryptoProvider.set(crypto);
        const algorithm = { name: "ECDSA", namedCurve: "P-256" };
        const issuerKeys = await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ]);
        const certificate =
            await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: "01",
                name: "C=DE, CN=Test PID Issuer",
                notBefore: new Date(Date.now() - 2 * 3_600_000),
                notAfter: new Date(Date.now() + 30 * 24 * 3_600_000),
                signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
                keys: issuerKeys,
            });
        const activeJwk = await exportJWK(issuerKeys.privateKey);
        const deviceKeys = await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ]);
        deviceKey = (await exportJWK(deviceKeys.publicKey)) as Record<
            string,
            unknown
        >;

        certificateNotAfter = certificate.notAfter;
        const certService = {
            find: vi.fn().mockResolvedValue({
                keyId: "attestation",
                crt: [certificate.toString("pem")],
            }),
            validityEnd: () => chainEnd ?? certificate.notAfter,
            coseChainUrl: () => COSE_CHAIN_URL,
        } as unknown as CertService;
        keyChain = { activeJwk };
        leafDer = new Uint8Array(certificate.rawData);
        const keyChainService = {
            getEntity: vi.fn(async () => keyChain),
        } as unknown as KeyChainService;
        service = new MdocIssuerService(
            certService,
            keyChainService,
            {} as StatusListService,
        );
    });

    async function issue(
        fields: ClaimFieldDefinition[],
        claims: Record<string, unknown>,
        lifeTime: number | null = 24 * 3600,
        offerLifetimeSeconds?: number,
    ): Promise<IssuerSigned> {
        const encoded = await service.issue({
            credentialConfiguration: {
                id: "pid-mdoc",
                config: { format: "mso_mdoc", docType: NAMESPACE },
                keyChainId: "attestation",
                lifeTime,
                fields,
            } as unknown as CredentialConfiguration,
            deviceKey: deviceKey as never,
            session: { tenantId: "tenant" } as SessionData,
            claims,
            offerLifetimeSeconds,
        });
        return IssuerSigned.fromEncodedForOid4Vci(encoded);
    }

    const dateFields: ClaimFieldDefinition[] = [
        {
            namespace: NAMESPACE,
            path: ["birth_date"],
            type: "string",
            format: "date",
            defaultValue: "1964-08-12",
        },
        {
            namespace: NAMESPACE,
            path: ["issuance_date"],
            type: "string",
            format: "date-time",
        },
        {
            namespace: NAMESPACE,
            path: ["expiry_date"],
            type: "string",
        },
    ];

    it("encodes date claims as full-date (tag 1004) and date-time claims as tdate (tag 0)", async () => {
        const claims = {
            birth_date: "1964-08-12",
            issuance_date: "2026-11-20T10:15:30.250+02:00",
            expiry_date: "2026-12-20",
        };

        const issuerSigned = await issue(dateFields, claims);

        const bytes = itemBytes(issuerSigned);
        expect(
            hasTagged(bytes.get("birth_date")!, TAG_1004, "1964-08-12"),
        ).toBe(true);
        // In UTC with whole seconds (ISO/IEC 18013-5 tdate).
        expect(
            hasTagged(
                bytes.get("issuance_date")!,
                TAG_0,
                "2026-11-20T08:15:30Z",
            ),
        ).toBe(true);
        // Without a format, the value stays a text string as before.
        expect(
            hasTagged(bytes.get("expiry_date")!, TAG_1004, "2026-12-20"),
        ).toBe(false);
        const pretty = issuerSigned.getPrettyClaims(NAMESPACE)!;
        expect(pretty.birth_date).toBeInstanceOf(DateOnly);
        expect(pretty.issuance_date).toBeInstanceOf(Date);
        expect(pretty.expiry_date).toBe("2026-12-20");
        // The caller's claims are not changed.
        expect(claims.birth_date).toBe("1964-08-12");
    });

    describe("validity within the signing certificate (valid 30 days)", () => {
        const validUntil = (issuerSigned: IssuerSigned) =>
            issuerSigned.issuerAuth.mobileSecurityObject.validityInfo
                .validUntil;

        it("issues a configured lifetime the certificate covers unchanged", async () => {
            const before = Date.now();
            const issuerSigned = await issue(dateFields, {}, 7 * 24 * 3600);
            const until = validUntil(issuerSigned).getTime();
            expect(until).toBeGreaterThanOrEqual(before + 7 * 24 * 3_600_000);
            expect(until).toBeLessThanOrEqual(
                before + 7 * 24 * 3_600_000 + 3_600_000,
            );
        });

        it("refuses a configured lifetime that outlives the certificate instead of shortening it", async () => {
            await expect(
                issue(dateFields, {}, 60 * 24 * 3600),
            ).rejects.toBeInstanceOf(CredentialOutlivesSigningCertificate);
        });

        it("caps the default lifetime at a CA certificate that ends before the leaf", async () => {
            chainEnd = new Date(Date.now() + 10 * 24 * 3_600_000);
            try {
                const issuerSigned = await issue(dateFields, {}, null);
                expect(validUntil(issuerSigned).getTime()).toBe(
                    Math.floor(chainEnd.getTime() / 1000) * 1000,
                );
                await expect(
                    issue(dateFields, {}, 20 * 24 * 3600),
                ).rejects.toBeInstanceOf(CredentialOutlivesSigningCertificate);
            } finally {
                chainEnd = undefined;
            }
        });

        it.each([
            ["shorter than lifeTime", 7 * 24 * 3600, 3600, 3600],
            ["equal to lifeTime", 3600, 3600, 3600],
            ["without lifeTime", null, 2 * 24 * 3600, 2 * 24 * 3600],
            // lifeTime shortened after the offer was created
            ["longer than lifeTime", 3600, 7200, 3600],
        ])(
            "issues the offer lifetime %s",
            async (_label, lifeTime, offer, expected) => {
                const before = Math.floor(Date.now() / 1000) * 1000;
                const issuerSigned = await issue(
                    dateFields,
                    {},
                    lifeTime,
                    offer,
                );
                const until = validUntil(issuerSigned).getTime();
                expect(until).toBeGreaterThanOrEqual(before + expected * 1000);
                expect(until).toBeLessThanOrEqual(
                    before + expected * 1000 + 3_600_000,
                );
            },
        );

        // An offer lifetime is a configured one: refused like lifeTime,
        // where the one-year default is capped.
        it("refuses an offer lifetime that outlives the certificate, also without lifeTime", async () => {
            await expect(
                issue(dateFields, {}, null, 60 * 24 * 3600),
            ).rejects.toBeInstanceOf(CredentialOutlivesSigningCertificate);
        });

        it("caps the default lifetime of a configuration without lifeTime at the certificate", async () => {
            const issuerSigned = await issue(dateFields, {}, null);
            expect(validUntil(issuerSigned).getTime()).toBe(
                Math.floor(certificateNotAfter.getTime() / 1000) * 1000,
            );
        });
    });

    it("adds the issuance policy OID in EUDIPLO's own namespace, not the document type's", async () => {
        const encoded = await service.issue({
            credentialConfiguration: {
                id: "pid-mdoc",
                config: { format: "mso_mdoc", docType: NAMESPACE },
                keyChainId: "attestation",
                lifeTime: 3600,
                fields: dateFields,
            } as unknown as CredentialConfiguration,
            deviceKey: deviceKey as never,
            session: { tenantId: "tenant" } as SessionData,
            claims: { birth_date: "1964-08-12" },
            issuancePolicy: { id: "qeaa", version: 1, oid: "1.2.3.4" },
        });
        const issuerSigned = IssuerSigned.fromEncodedForOid4Vci(encoded);
        expect(issuerSigned.getPrettyClaims("dev.eudiplo.policy.1")).toEqual({
            credential_policy_oid: "1.2.3.4",
        });
        expect(
            issuerSigned.getPrettyClaims(NAMESPACE)?.credential_policy_oid,
        ).toBeUndefined();
    });

    describe("certificate thumbprint", () => {
        const X5T = 34;
        const X5U = 35;

        it("adds x5t without x5u when only the thumbprint is set", async () => {
            keyChain.credentialHeaders = { thumbprint: true };
            try {
                const headers = (await issue(dateFields, {})).issuerAuth
                    .protectedHeaders.headers;
                expect(headers?.has(X5T)).toBe(true);
                expect(headers?.has(X5U)).toBe(false);
            } finally {
                keyChain.credentialHeaders = null;
            }
        });

        it("adds neither x5t nor x5u for a stored x5u without thumbprint", async () => {
            keyChain.credentialHeaders = { x5u: true };
            try {
                const headers = (await issue(dateFields, {})).issuerAuth
                    .protectedHeaders.headers;
                expect(headers?.has(X5T)).toBe(false);
                expect(headers?.has(X5U)).toBe(false);
            } finally {
                keyChain.credentialHeaders = null;
            }
        });

        it("adds no x5t without the key chain setting", async () => {
            keyChain.credentialHeaders = null;
            const issuerSigned = await issue(dateFields, {});
            expect(
                issuerSigned.issuerAuth.protectedHeaders.headers?.has(X5T),
            ).toBe(false);
        });

        it("adds a SHA-256 x5t of the leaf and the x5u of the COSE chain to the protected header", async () => {
            keyChain.credentialHeaders = { thumbprint: true, x5u: true };
            try {
                const issuerSigned = await issue(dateFields, {});
                const headers =
                    issuerSigned.issuerAuth.protectedHeaders.headers;
                const [hashAlg, hash] = headers?.get(X5T) as [
                    number,
                    Uint8Array,
                ];
                // -16 is SHA-256 in the COSE Algorithms registry.
                expect(hashAlg).toBe(-16);
                expect(Buffer.from(hash).toString("hex")).toBe(
                    createHash("sha256").update(leafDer).digest("hex"),
                );
                expect(headers?.get(X5U)).toBe(COSE_CHAIN_URL);
                // Signed again with these headers: it verifies with the leaf.
                const auth = issuerSigned.issuerAuth;
                expect(
                    verify(
                        "sha256",
                        auth.toBeSigned(),
                        {
                            key: new X509Certificate(Buffer.from(leafDer))
                                .publicKey,
                            dsaEncoding: "ieee-p1363",
                        },
                        auth.signature,
                    ),
                ).toBe(true);
                // The claims are those of the first signature.
                expect(
                    issuerSigned.getPrettyClaims(NAMESPACE)?.birth_date,
                ).toBeDefined();
                // The chain stays in the unprotected header.
                expect(
                    issuerSigned.issuerAuth.unprotectedHeaders.headers?.has(33),
                ).toBe(true);
            } finally {
                keyChain.credentialHeaders = null;
            }
        });
    });

    it("encodes field defaults grouped by namespace", async () => {
        const issuerSigned = await issue(dateFields, {});

        expect(
            hasTagged(
                itemBytes(issuerSigned).get("birth_date")!,
                TAG_1004,
                "1964-08-12",
            ),
        ).toBe(true);
    });

    it("encodes nested and array date claims", async () => {
        const issuerSigned = await issue(
            [
                {
                    namespace: NAMESPACE,
                    path: ["dates"],
                    type: "array",
                    children: [
                        { path: [null], type: "string", format: "date" },
                    ],
                },
            ],
            { dates: ["2001-02-03", "2004-05-06"] },
        );

        const bytes = itemBytes(issuerSigned).get("dates")!;
        expect(hasTagged(bytes, TAG_1004, "2001-02-03")).toBe(true);
        expect(hasTagged(bytes, TAG_1004, "2004-05-06")).toBe(true);
    });

    it("refuses a date claim that is not a calendar date as invalid claims, naming only the path", async () => {
        const result = issue(dateFields, { birth_date: "1964-02-30" });

        await expect(result).rejects.toBeInstanceOf(InvalidCredentialClaims);
        await expect(result).rejects.toThrow(
            'Claim /birth_date must match format "date"',
        );
    });

    it("refuses a stored default that is not a calendar date", async () => {
        const result = issue(
            [
                {
                    namespace: NAMESPACE,
                    path: ["birth_date"],
                    type: "string",
                    format: "date",
                    defaultValue: "1964-02-30",
                },
            ],
            { family_name: "MUSTERMANN" },
        );

        await expect(result).rejects.toBeInstanceOf(InvalidCredentialClaims);
        await expect(result).rejects.toThrow(
            'Claim /birth_date must match format "date"',
        );
    });

    it("refuses a date-time whose UTC year has no four-digit tdate", async () => {
        // Year 0000 at +01:00 is year -1 in UTC.
        const result = issue(dateFields, {
            issuance_date: "0000-01-01T00:30:00+01:00",
        });

        await expect(result).rejects.toBeInstanceOf(InvalidCredentialClaims);
        await expect(result).rejects.toThrow(
            'Claim /issuance_date must match format "date-time"',
        );
    });

    describe("image elements", () => {
        const portrait = (field: Partial<ClaimFieldDefinition>) =>
            [
                {
                    namespace: NAMESPACE,
                    path: ["portrait"],
                    type: "string",
                    ...field,
                },
            ] as ClaimFieldDefinition[];
        // The first bytes of a JPEG (SOI and APP0 markers).
        const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

        it.each([
            ["base64", Buffer.from(jpeg).toString("base64")],
            ["base64url", Buffer.from(jpeg).toString("base64url")],
        ])(
            "encodes a %s portrait of a byte field as a byte string",
            async (_label, value) => {
                const issuerSigned = await issue(portrait({ format: "byte" }), {
                    portrait: value,
                });
                const pretty = issuerSigned.getPrettyClaims(NAMESPACE)!;
                expect(pretty.portrait).toBeInstanceOf(Uint8Array);
                expect(Array.from(pretty.portrait as Uint8Array)).toEqual(
                    Array.from(jpeg),
                );
            },
        );

        it("refuses a portrait of a field without format byte, naming only the element", async () => {
            const error = await issue(portrait({}), {
                portrait: "/9j/4AAQ",
            }).catch((e) => e);
            expect(error).toBeInstanceOf(InvalidCredentialClaims);
            expect(error.message).toContain(`${NAMESPACE}/portrait`);
            expect(error.message).not.toContain("/9j/4AAQ");
        });

        it("refuses a portrait claim without a field, naming only the element", async () => {
            const error = await issue(dateFields, {
                portrait: "/9j/4AAQ",
            }).catch((e) => e);
            expect(error).toBeInstanceOf(InvalidCredentialClaims);
            expect(error.message).toContain(`${NAMESPACE}/portrait`);
            expect(error.message).not.toContain("/9j/4AAQ");
        });

        it("refuses a byte claim that is not base64, naming only the path", async () => {
            const error = await issue(portrait({ format: "byte" }), {
                portrait: "data:image/jpeg;base64,/9j/",
            }).catch((e) => e);
            expect(error).toBeInstanceOf(InvalidCredentialClaims);
            expect(error.message).toContain('format "byte"');
            expect(error.message).not.toContain("data:image");
        });
    });
});
