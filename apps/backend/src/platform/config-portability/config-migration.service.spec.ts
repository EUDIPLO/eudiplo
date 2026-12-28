import { describe, expect, it } from "vitest";
import {
    BareConfigFileError,
    ConfigMigrationService,
} from "./config-migration.service.js";
import { ConfigResourceRegistry } from "./config-resource.registry.js";

describe("ConfigMigrationService", () => {
    const registry = new ConfigResourceRegistry();
    const service = new ConfigMigrationService(registry);

    it("refuses a registrar configuration document with the reason", () => {
        expect(() =>
            service.upgrade({
                $schema:
                    "https://eudiplo.dev/schemas/v1/RegistrarConfigFile.schema.json",
                spec: { registrarUrl: "https://registrar.example" },
            }),
        ).toThrow(/no longer supports the registrar configuration/);
    });

    const document = (
        kind: string,
        version: number,
        spec: Record<string, unknown>,
    ) => ({
        $schema: `https://eudiplo.dev/schemas/v${version}/${kind}ConfigFile.schema.json`,
        metadata: { generation: 1 },
        spec,
    });

    it("validates the values of a file, so that $${ counts as the two characters ${", () => {
        const anchor = (description: string) =>
            document("FederationTrustAnchor", 1, {
                id: "anchor",
                entityId: "https://anchor.example.com",
                // 1000 characters as a value, the maxLength.
                description,
                jwks: { keys: [{ kty: "EC", kid: "k1" }] },
            });
        const escaped = `$\${${"a".repeat(998)}`;

        expect(service.upgradeFile(anchor(escaped)).issues).toEqual([]);
        expect(service.upgradeFile(anchor(escaped)).document.spec).toEqual(
            expect.objectContaining({ description: escaped }),
        );
        expect(service.upgrade(anchor(escaped)).issues).not.toEqual([]);
        expect(service.upgradeFile(anchor(`${escaped}a`)).issues).not.toEqual(
            [],
        );
    });

    it("upgrades a v1 document to the current version", () => {
        const result = service.upgrade(
            document("Issuance", 1, {
                authorizationServers: [{ id: "issuer", type: "built-in" }],
                walletProviderTrustLists: [
                    { url: "https://example.com/trust-list" },
                ],
            }),
        );

        expect(result.document.$schema).toBe(
            "https://eudiplo.com/schemas/v12/IssuanceConfigFile.schema.json",
        );
        expect(result.document.spec.walletProviderTrustLists).toEqual([
            { url: "https://example.com/trust-list" },
        ]);
        expect(result.migrations).toEqual([
            "issuance-config-v2-offer-lifetime",
            "issuance-config-v3-trust-list-verifier-pem",
            "issuance-config-v4-wallet-attestation-status-check-mode",
            "issuance-config-v5-federation-entity",
            "issuance-config-v6-access-token-signing-key",
            "issuance-config-v7-registration-certificate-import-only",
            "issuance-config-v8-signed-metadata",
            "issuance-config-v9-authentic-sources",
            "issuance-config-v10-refresh-token-claims",
            "issuance-config-v11-wallet-initiated",
            "issuance-config-v12-schema-domain",
        ]);
        expect(result.issues).toEqual([]);
    });

    it("gives the importers a private key source as key", () => {
        const jwk = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
        const result = service.upgrade(
            document("KeyChain", 2, {
                id: "issuer",
                usageType: "attestation",
                type: "internalChain",
                keySource: { type: "private-jwk", jwk },
            }),
        );

        expect(result.issues).toEqual([]);
        expect(service.importerSpec(result.document)).toMatchObject({
            id: "issuer",
            type: "internalChain",
            key: jwk,
        });
    });

    it("refuses a bare file with BARE_CONFIG_FILE, naming the file", () => {
        const read = () =>
            service.documentOfFile(
                "PresentationConfig",
                { id: "age-check", dcql_query: { credentials: [] } },
                "presentation/age-check.json",
            );

        expect(read).toThrow(BareConfigFileError);
        expect(read).toThrow(
            /^presentation\/age-check\.json: The file holds only the PresentationConfig content, without the document envelope .*eudiplo config upgrade/,
        );
        expect(() => read()).toThrow(
            expect.objectContaining({
                file: "presentation/age-check.json",
                issue: expect.objectContaining({
                    severity: "error",
                    code: "BARE_CONFIG_FILE",
                    path: "",
                }),
            }),
        );
    });

    it("refuses a bare info.json as well", () => {
        expect(() =>
            service.documentOfFile("Tenant", { name: "Acme" }, "info.json"),
        ).toThrow(BareConfigFileError);
    });

    it("returns a document of a file unchanged", () => {
        const input = document("Tenant", 4, { name: "Acme" });

        expect(service.documentOfFile("Tenant", input, "info.json")).toBe(
            input,
        );
    });

    it("reads a bare kms.json, which the backend writes itself, as v1 or v2", () => {
        const withAlgorithms = service.documentOfFile(
            "KmsConfig",
            { providers: [{ id: "db", type: "db", algorithms: ["ES384"] }] },
            "kms.json",
        );
        const without = service.documentOfFile(
            "KmsConfig",
            { providers: [{ id: "db", type: "db" }] },
            "kms.json",
        );

        expect(withAlgorithms.$schema).toBe(
            "https://eudiplo.dev/schemas/v2/KmsConfigFile.schema.json",
        );
        expect(without.$schema).toBe(
            "https://eudiplo.dev/schemas/v1/KmsConfigFile.schema.json",
        );
        expect(service.upgrade(withAlgorithms).issues).toEqual([]);
    });

    it("refuses a file that holds no JSON object", () => {
        expect(() =>
            service.documentOfFile("KmsConfig", [], "kms.json"),
        ).toThrow("The file holds no JSON object");
    });

    it("rejects configuration newer than this runtime", () => {
        expect(() =>
            service.upgrade({
                $schema:
                    "https://eudiplo.dev/schemas/v99/TenantConfigFile.schema.json",
                metadata: {},
                spec: {},
            }),
        ).toThrow("newer than supported");
    });
});
