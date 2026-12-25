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
    algorithm = ES256,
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
