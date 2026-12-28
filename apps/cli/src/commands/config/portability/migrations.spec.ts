import { describe, expect, it } from "vitest";
import { upgradeDocument } from "./migrations.js";

describe("offline configuration migrations", () => {
    it("upgrades a v1 issuance document to v10 without retaining metadata.id", () => {
        const result = upgradeDocument({
            $schema:
                "https://eudiplo.dev/schemas/v1/IssuanceConfigFile.schema.json",
            metadata: { generation: 1 },
            spec: {
                authorizationServers: [{ id: "issuer", type: "built-in" }],
                walletProviderTrustLists: [
                    { url: "https://example.com/trust-list" },
                ],
            },
        });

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

    it("refuses to guess when a document is newer than the CLI", () => {
        expect(() =>
            upgradeDocument({
                $schema:
                    "https://eudiplo.dev/schemas/v99/PresentationConfigFile.schema.json",
                metadata: {},
                spec: {},
            }),
        ).toThrow("newer than supported");
    });
});
