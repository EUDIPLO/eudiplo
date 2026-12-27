import { createHash, webcrypto } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import * as x509 from "@peculiar/x509";
import { CompactSign } from "jose";
import request from "supertest";
import type { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { clientToken, setupIssuanceTestApp } from "../utils.js";

const SCHEMA = JSON.stringify({
    type: "object",
    properties: { given_name: { type: "string" } },
});

const sri = (content: string) =>
    `sha256-${createHash("sha256").update(content).digest("base64")}`;

/** A schema metadata JWT that references `schemaUrl`, signed by a new key. */
async function signedSchemaMeta(schemaUrl: string): Promise<string> {
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const keys = await webcrypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ]);
    const certificate = await x509.X509CertificateGenerator.createSelfSigned(
        {
            serialNumber: "01",
            name: "CN=Example Catalog",
            keys,
            signingAlgorithm: algorithm,
        },
        webcrypto as Crypto,
    );
    const payload = {
        id: "https://catalog.example/schema-metadata/pid",
        version: "1.0.0",
        rulebookURI: "https://catalog.example/rulebook",
        rulebookIntegrity: sri("rulebook"),
        attestationLoS: "iso_18045_high",
        bindingType: "key",
        schemaURIs: [
            {
                formatIdentifier: "dc+sd-jwt",
                uri: schemaUrl,
                integrity: sri(SCHEMA),
                meta: { vct: "urn:example:pid" },
            },
        ],
    };
    return new CompactSign(Buffer.from(JSON.stringify(payload)))
        .setProtectedHeader({
            alg: "ES256",
            typ: "attestation-schema+jwt",
            x5c: [Buffer.from(certificate.rawData).toString("base64")],
        })
        .sign(keys.privateKey);
}

describe("Presentation - metadata import", () => {
    let app: INestApplication<App>;
    let catalog: Server;

    beforeAll(async () => {
        catalog = createServer((_request, response) => {
            response.setHeader("content-type", "application/json");
            response.end(SCHEMA);
        });
        await new Promise<void>((resolve) =>
            catalog.listen(0, "127.0.0.1", resolve),
        );
    });

    afterAll(async () => {
        await app?.close();
        await new Promise((resolve) => catalog.close(resolve));
    });

    test("resolves schema metadata into a query and names its signer as not verified", async () => {
        const context = await setupIssuanceTestApp();
        app = context.app;
        const token = await clientToken(app, context.authToken, "importer", [
            Role.Presentations,
        ]);
        const { port } = catalog.address() as AddressInfo;

        const response = await request(app.getHttpServer())
            .post("/verifier/config/schema-metadata/resolve-jwt")
            .set("Authorization", `Bearer ${token}`)
            .send({
                signedJwt: await signedSchemaMeta(
                    `http://127.0.0.1:${port}/pid.json`,
                ),
            });

        expect(response.ok, JSON.stringify(response.body)).toBe(true);
        expect(response.body.signer).toEqual({
            subject: "CN=Example Catalog",
            verified: false,
        });
        expect(response.body.schema.dcqlQuery.credentials).toEqual([
            {
                id: "credential-1",
                format: "dc+sd-jwt",
                meta: { vct_values: ["urn:example:pid"] },
                claims: [{ path: ["given_name"] }],
            },
        ]);
    });
});
