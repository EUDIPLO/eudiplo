import { createHash, webcrypto } from "node:crypto";
import { BadRequestException, Logger } from "@nestjs/common";
import * as x509 from "@peculiar/x509";
import { base64url } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetadataFetchService } from "./metadata-fetch.service.js";
import { MetadataImportService } from "./metadata-import.service.js";

const ES256 = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };

const SCHEMA_URL = "https://catalog.example/pid.json";
const SCHEMA_BODY = JSON.stringify({
    type: "object",
    properties: { given_name: { type: "string" } },
});

const sri = (content: string) =>
    `sha256-${createHash("sha256").update(content).digest("base64")}`;

const schemaMeta = () => ({
    id: "https://catalog.example/schema-metadata/pid",
    version: "1.0.0",
    rulebookURI: "https://catalog.example/rulebook",
    rulebookIntegrity: sri("rulebook"),
    attestationLoS: "iso_18045_high",
    bindingType: "key",
    schemaURIs: [
        {
            formatIdentifier: "dc+sd-jwt",
            uri: SCHEMA_URL,
            integrity: sri(SCHEMA_BODY),
            meta: { vct: "urn:example:pid" },
        },
    ],
});

/** A schema metadata JWT signed by a self-signed certificate of its own. */
async function signedSchemaMeta({
    algorithm = ES256 as
        | webcrypto.EcKeyGenParams
        | webcrypto.RsaHashedKeyGenParams,
    header = {} as Record<string, unknown>,
    payload = schemaMeta() as object,
} = {}): Promise<string> {
    const keys = await webcrypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ]);
    const certificate = await x509.X509CertificateGenerator.createSelfSigned(
        {
            serialNumber: "01",
            name: "CN=Example Catalog, O=Example",
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            keys,
            signingAlgorithm: algorithm,
        },
        webcrypto as Crypto,
    );
    const encode = (value: object) => base64url.encode(JSON.stringify(value));
    const input = `${encode({
        alg: "ES256",
        typ: "attestation-schema+jwt",
        x5c: [Buffer.from(certificate.rawData).toString("base64")],
        ...header,
    })}.${encode(payload)}`;
    const signature = await webcrypto.subtle.sign(
        algorithm,
        keys.privateKey,
        Buffer.from(input),
    );
    return `${input}.${base64url.encode(new Uint8Array(signature))}`;
}

describe("MetadataImportService", () => {
    /** Response bodies by URL; everything else is not found. */
    let bodies: Record<string, string>;
    const outbound = { getFollowingRedirects: vi.fn() };
    const service = new MetadataImportService(
        new MetadataFetchService(outbound as never),
    );
    const warn = vi.spyOn(Logger.prototype, "warn");

    beforeEach(() => {
        bodies = { [SCHEMA_URL]: SCHEMA_BODY };
        warn.mockReset().mockImplementation(() => undefined);
        outbound.getFollowingRedirects
            .mockReset()
            .mockImplementation(async (url: string) => ({
                status: bodies[url] === undefined ? 404 : 200,
                url,
                body: bodies[url] ?? "",
            }));
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    describe("credential issuer metadata", () => {
        const ISSUER = "https://issuer.example/tenant";
        const METADATA_URL =
            "https://issuer.example/.well-known/openid-credential-issuer/tenant";
        const metadata = {
            credential_issuer: ISSUER,
            credential_endpoint: `${ISSUER}/credential`,
            credential_configurations_supported: {
                pid: {
                    format: "dc+sd-jwt",
                    vct: "urn:example:pid",
                    credential_metadata: { claims: [{ path: ["given_name"] }] },
                },
            },
            display: [{ name: "Example", locale: "en" }],
        };

        it("returns the metadata of the requested issuer", async () => {
            bodies[METADATA_URL] = JSON.stringify(metadata);
            await expect(
                service.resolveCredentialIssuerMetadata(ISSUER),
            ).resolves.toEqual(metadata);
        });

        it("drops members that are not part of the response", async () => {
            bodies[METADATA_URL] = JSON.stringify({
                ...metadata,
                internal_secret: "value",
            });
            await expect(
                service.resolveCredentialIssuerMetadata(ISSUER),
            ).resolves.toEqual(metadata);
        });

        it("keeps every optional member of the response", async () => {
            const complete = {
                ...metadata,
                authorization_servers: ["https://as.example"],
                authorization_server: "https://as.example",
                notification_endpoint: `${ISSUER}/notification`,
                batch_credential_issuance: { batch_size: 10 },
                status_list_aggregation_endpoint: `${ISSUER}/status-lists`,
                credential_response_encryption: {
                    alg_values_supported: ["ECDH-ES"],
                    enc_values_supported: ["A256GCM"],
                    encryption_required: false,
                },
            };
            bodies[METADATA_URL] = JSON.stringify(complete);
            await expect(
                service.resolveCredentialIssuerMetadata(ISSUER),
            ).resolves.toEqual(complete);
        });

        it("drops an optional member of the wrong shape", async () => {
            bodies[METADATA_URL] = JSON.stringify({
                ...metadata,
                notification_endpoint: null,
                batch_credential_issuance: {},
            });
            await expect(
                service.resolveCredentialIssuerMetadata(ISSUER),
            ).resolves.toEqual(metadata);
        });

        it.each([
            ["an array", [metadata]],
            ["another JSON document", { users: ["alice"] }],
            [
                "configurations that are no objects",
                { ...metadata, credential_configurations_supported: { a: 1 } },
            ],
        ])("refuses %s without quoting it", async (_name, body) => {
            bodies[METADATA_URL] = JSON.stringify(body);
            await expect(
                service.resolveCredentialIssuerMetadata(ISSUER),
            ).rejects.toThrow(
                new BadRequestException(
                    "The response is not valid credential issuer metadata",
                ),
            );
        });

        it("refuses metadata of another issuer and logs which", async () => {
            bodies[METADATA_URL] = JSON.stringify({
                ...metadata,
                credential_issuer: "https://internal.example",
            });
            await expect(
                service.resolveCredentialIssuerMetadata(ISSUER),
            ).rejects.toThrow(
                new BadRequestException(
                    "The credential_issuer of the metadata is not the requested issuer. Enter the URL the issuer publishes as its credential_issuer.",
                ),
            );
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("https://internal.example"),
            );
        });
    });

    describe("schema metadata", () => {
        const REFUSED = new BadRequestException(
            "The schema metadata JWT is invalid, or a schema it references could not be loaded or is invalid. The server log has the reason.",
        );

        it.each([
            ["null", "The schema metadata response is invalid"],
            ["{}", "does not contain a signedJwt field"],
        ])("refuses the response %s", async (body, message) => {
            const url = "https://catalog.example/schema-metadata/pid";
            bodies[url] = body;
            await expect(service.resolveSchemaMetadata(url)).rejects.toThrow(
                message,
            );
        });

        it("resolves a schema whose digest matches into a DCQL query", async () => {
            const jwt = await signedSchemaMeta();
            await expect(
                service.resolveSchemaMetadataJwt(jwt),
            ).resolves.toMatchObject({
                signedJwt: jwt,
                signer: {
                    subject: "CN=Example Catalog, O=Example",
                    verified: false,
                },
                schema: {
                    supportedFormats: ["dc+sd-jwt"],
                    resolvedReferences: [
                        { uri: SCHEMA_URL, parsedSchema: { type: "object" } },
                    ],
                    dcqlQuery: {
                        credentials: [
                            {
                                format: "dc+sd-jwt",
                                meta: { vct_values: ["urn:example:pid"] },
                                claims: [{ path: ["given_name"] }],
                            },
                        ],
                    },
                },
            });
        });

        it("resolves an mDOC schema into namespace and element paths", async () => {
            const body = JSON.stringify({
                type: "object",
                properties: {
                    "org.example.1": {
                        type: "object",
                        properties: { given_name: { type: "string" } },
                    },
                },
            });
            bodies[SCHEMA_URL] = body;
            const jwt = await signedSchemaMeta({
                payload: {
                    ...schemaMeta(),
                    schemaURIs: [
                        {
                            formatIdentifier: "mso_mdoc",
                            uri: SCHEMA_URL,
                            integrity: sri(body),
                            meta: { doctype_value: "org.example.pid.1" },
                        },
                    ],
                },
            });
            const { schema } = await service.resolveSchemaMetadataJwt(jwt);
            expect(schema.supportedFormats).toEqual(["mso_mdoc"]);
            expect(schema.dcqlQuery.credentials).toEqual([
                {
                    id: "credential-1",
                    format: "mso_mdoc",
                    meta: { doctype_value: "org.example.pid.1" },
                    claims: [{ path: ["org.example.1", "given_name"] }],
                },
            ]);
        });

        // The documentation of the import describes both.
        it("puts etsi_tl authorities into the query as URLs, and leaves out x509", async () => {
            const trustList = "https://trust.example/list";
            const jwt = await signedSchemaMeta({
                payload: {
                    ...schemaMeta(),
                    trustedAuthorities: [
                        {
                            frameworkType: "etsi_tl",
                            value: trustList,
                            verificationMethod: {
                                type: "X509Certificate",
                                x509Certificate: "AAAA",
                            },
                        },
                        { frameworkType: "x509", value: "AAAA" },
                    ],
                },
            });
            const { schema } = await service.resolveSchemaMetadataJwt(jwt);
            expect(
                schema.trustedAuthorities.map((entry) => entry.frameworkType),
            ).toEqual(["etsi_tl", "x509"]);
            expect(schema.dcqlQuery.credentials[0].trusted_authorities).toEqual(
                [{ type: "etsi_tl", values: [trustList] }],
            );
        });

        it("returns the descriptive fields of a schema metadata response", async () => {
            const url = "https://catalog.example/schema-metadata/pid";
            bodies[url] = JSON.stringify({
                signedJwt: await signedSchemaMeta(),
                name: "PID",
                category: 1,
                tags: ["a", 1],
            });
            const { schema } = await service.resolveSchemaMetadata(url);
            expect(schema).toMatchObject({ name: "PID", tags: ["a"] });
            expect(schema.category).toBeUndefined();
        });

        it("accepts a response that is the bare JWT", async () => {
            const url = "https://catalog.example/schema-metadata/pid";
            bodies[url] = await signedSchemaMeta();
            await expect(
                service.resolveSchemaMetadata(url),
            ).resolves.toMatchObject({ signedJwt: bodies[url] });
        });

        it("downloads only small schemas and refuses one beyond the limits", async () => {
            const body = JSON.stringify({ ["a".repeat(257)]: 0 });
            bodies[SCHEMA_URL] = body;
            const payload = schemaMeta();
            payload.schemaURIs[0].integrity = sri(body);
            await expect(
                service.resolveSchemaMetadataJwt(
                    await signedSchemaMeta({ payload }),
                ),
            ).rejects.toThrow(REFUSED);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("member name longer than"),
            );
            expect(outbound.getFollowingRedirects).toHaveBeenCalledWith(
                SCHEMA_URL,
                expect.objectContaining({
                    maxBytes: 256 * 1024,
                    signal: expect.any(AbortSignal),
                }),
            );
        });

        describe("type metadata", () => {
            const PARENT_URL = "https://catalog.example/parent.json";
            const claim = (name: string) => ({ path: [name] });
            const parent = JSON.stringify({
                vct: "urn:example:parent",
                claims: [claim("family_name")],
            });
            const extending = (integrity?: string) => {
                const body = JSON.stringify({
                    vct: "urn:example:pid",
                    extends: PARENT_URL,
                    ...(integrity && { "extends#integrity": integrity }),
                    claims: [claim("given_name")],
                });
                bodies = { [SCHEMA_URL]: body, [PARENT_URL]: parent };
                const payload = schemaMeta();
                payload.schemaURIs[0].integrity = sri(body);
                return signedSchemaMeta({ payload });
            };

            it.each([undefined, sri(parent)])(
                "includes the claims it extends, with the digest %s",
                async (integrity) => {
                    const { schema } = await service.resolveSchemaMetadataJwt(
                        await extending(integrity),
                    );
                    expect(schema.dcqlQuery.credentials[0].claims).toEqual([
                        claim("family_name"),
                        claim("given_name"),
                    ]);
                    expect(outbound.getFollowingRedirects).toHaveBeenCalledWith(
                        PARENT_URL,
                        expect.objectContaining({ maxBytes: 256 * 1024 }),
                    );
                },
            );

            it("refuses extended metadata that does not match its digest", async () => {
                await expect(
                    service.resolveSchemaMetadataJwt(
                        await extending(sri("other")),
                    ),
                ).rejects.toThrow(REFUSED);
            });

            it("limits the schemas of one import together, with what they extend", async () => {
                const jwt = await extending();
                // Alone within the limits, but the chain is not.
                const values = new Array(6_000).fill(0);
                for (const [url, next] of [
                    [PARENT_URL, `${PARENT_URL}?1`],
                    [`${PARENT_URL}?1`, undefined],
                ] as const) {
                    bodies[url] = JSON.stringify({
                        vct: "urn:example:parent",
                        extends: next,
                        values,
                    });
                }
                await expect(
                    service.resolveSchemaMetadataJwt(jwt),
                ).rejects.toThrow(REFUSED);
                expect(warn).toHaveBeenCalledWith(
                    expect.stringContaining("more than 10000 values"),
                );
            });

            it("follows only four extensions", async () => {
                const jwt = await extending();
                for (let i = 0; i < 5; i++) {
                    bodies[i ? `${PARENT_URL}?${i}` : PARENT_URL] =
                        JSON.stringify({
                            vct: `urn:example:${i}`,
                            extends: `${PARENT_URL}?${i + 1}`,
                        });
                }
                await expect(
                    service.resolveSchemaMetadataJwt(jwt),
                ).rejects.toThrow(REFUSED);
                expect(warn).toHaveBeenCalledWith(
                    expect.stringContaining("exceeds the maximum depth of 4"),
                );
            });
        });

        it("leaves out formats it does not know", async () => {
            const jwt = await signedSchemaMeta({
                payload: {
                    ...schemaMeta(),
                    supportedFormats: ["dc+sd-jwt", "unknown"],
                },
            });
            const result = service.resolveSchemaMetadataJwt(jwt);
            await expect(result).resolves.toMatchObject({
                schema: { supportedFormats: ["dc+sd-jwt"] },
            });
        });

        it.each([
            [
                "an entry that is no object",
                { schemaURIs: [null] },
                "does not contain any supported formats",
            ],
            [
                "too many schemas",
                {
                    schemaURIs: new Array(17).fill(schemaMeta().schemaURIs[0]),
                },
                "references more than 16 schemas",
            ],
            [
                "more than 256 KiB",
                { ...schemaMeta(), rulebookURI: "a".repeat(256 * 1024) },
                "is too large",
            ],
        ])("refuses a JWT with %s", async (_name, payload, message) => {
            await expect(
                service.resolveSchemaMetadataJwt(
                    await signedSchemaMeta({ payload }),
                ),
            ).rejects.toThrow(message);
            expect(outbound.getFollowingRedirects).not.toHaveBeenCalled();
        });

        it("refuses a schema that does not match its digest", async () => {
            bodies[SCHEMA_URL] = `${SCHEMA_BODY} `;
            await expect(
                service.resolveSchemaMetadataJwt(await signedSchemaMeta()),
            ).rejects.toThrow(REFUSED);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("integrity mismatch"),
            );
        });

        it.each([
            ["P-384", "SHA-384", "ES384"],
            ["P-521", "SHA-512", "ES512"],
        ])("accepts a %s signature", async (namedCurve, hash, alg) => {
            const jwt = await signedSchemaMeta({
                algorithm: { name: "ECDSA", namedCurve, hash },
                header: { alg },
            });
            await expect(
                service.resolveSchemaMetadataJwt(jwt),
            ).resolves.toMatchObject({ signer: { verified: false } });
        });

        it("accepts an RS256 signature", async () => {
            const jwt = await signedSchemaMeta({
                algorithm: {
                    name: "RSASSA-PKCS1-v1_5",
                    modulusLength: 2048,
                    publicExponent: new Uint8Array([1, 0, 1]),
                    hash: "SHA-256",
                },
                header: { alg: "RS256" },
            });
            await expect(
                service.resolveSchemaMetadataJwt(jwt),
            ).resolves.toMatchObject({ signer: { verified: false } });
        });

        it.each(["none", "HS256", "toString", undefined])(
            "refuses the alg %s",
            async (alg) => {
                await expect(
                    service.resolveSchemaMetadataJwt(
                        await signedSchemaMeta({ header: { alg } }),
                    ),
                ).rejects.toThrow(
                    new BadRequestException(
                        "Schema metadata JWT must be signed with one of ES256, ES384, ES512, RS256",
                    ),
                );
                expect(outbound.getFollowingRedirects).not.toHaveBeenCalled();
            },
        );

        it.each(["ES384", "RS256"])(
            "refuses the alg %s with a P-256 certificate",
            async (alg) => {
                await expect(
                    service.resolveSchemaMetadataJwt(
                        await signedSchemaMeta({ header: { alg } }),
                    ),
                ).rejects.toThrow("does not match the key of its certificate");
            },
        );

        it.each([
            ["no x5c", undefined, "does not contain x5c"],
            ["an empty x5c", [], "does not contain x5c"],
            ["an x5c that is no array", "AAAA", "does not contain x5c"],
            ["an x5c without a certificate", ["AAAA"], "does not start with"],
        ])("refuses %s", async (_name, x5c, message) => {
            await expect(
                service.resolveSchemaMetadataJwt(
                    await signedSchemaMeta({ header: { x5c } }),
                ),
            ).rejects.toThrow(message);
        });

        it("refuses a changed payload", async () => {
            const [header, , signature] = (await signedSchemaMeta()).split(".");
            const payload = base64url.encode(
                JSON.stringify({ ...schemaMeta(), version: "2.0.0" }),
            );
            await expect(
                service.resolveSchemaMetadataJwt(
                    `${header}.${payload}.${signature}`,
                ),
            ).rejects.toThrow(REFUSED);
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("Invalid signature"),
            );
        });

        it("answers a failed schema download without its details", async () => {
            bodies = {};
            const jwt = await signedSchemaMeta();
            await expect(service.resolveSchemaMetadataJwt(jwt)).rejects.toThrow(
                REFUSED,
            );
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("HTTP 404"),
            );
        });

        it("refuses a payload that is no schema metadata", async () => {
            const jwt = await signedSchemaMeta({
                payload: { supportedFormats: ["dc+sd-jwt"] },
            });
            await expect(service.resolveSchemaMetadataJwt(jwt)).rejects.toThrow(
                REFUSED,
            );
        });
    });
});
