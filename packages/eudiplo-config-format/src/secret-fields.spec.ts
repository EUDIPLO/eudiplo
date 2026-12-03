import { describe, expect, it } from "vitest";
import {
    kmsNamedSecrets,
    kmsReservedFor,
    secretFieldReferences,
    secretFieldValues,
} from "./secret-fields.js";
import { parseSecretPolicyFile } from "./secret-policy-file.js";

const tenant = { type: "tenant", tenantId: "acme" } as const;

describe("secret fields", () => {
    it("lists the secret fields of each kind with the use the backend checks", () => {
        expect(
            secretFieldValues(
                "KmsConfig",
                {
                    providers: [
                        {
                            id: "csc",
                            type: "csc",
                            tokenUrl: "https://csc.example/token",
                            clientSecret: "${env:ACME_CSC}",
                            authorizeAuthData: [{ id: "pin", value: "1234" }],
                            baseUrl: "https://csc.example",
                        },
                    ],
                },
                tenant,
            ),
        ).toEqual([
            {
                path: "providers[0].clientSecret",
                at: ["providers", 0, "clientSecret"],
                value: "${env:ACME_CSC}",
                use: {
                    scope: tenant,
                    field: "KmsConfig:providers.*.clientSecret",
                    destination: "https://csc.example/token",
                },
            },
            {
                path: "providers[0].authorizeAuthData[0].value",
                at: ["providers", 0, "authorizeAuthData", 0, "value"],
                value: "1234",
                use: {
                    scope: tenant,
                    field: "KmsConfig:providers.*.authorizeAuthData.*.value",
                    destination: "https://csc.example",
                },
            },
        ]);
        expect(
            secretFieldValues(
                "IssuanceConfig",
                {
                    authorizationServers: [
                        { type: "oid4vp" },
                        {
                            type: "chained",
                            upstream: {
                                issuer: "https://idp.example",
                                clientSecret: "${env:ACME_IDP}",
                            },
                        },
                    ],
                },
                tenant,
            ),
        ).toEqual([
            {
                path: "authorizationServers[1].upstream.clientSecret",
                at: ["authorizationServers", 1, "upstream", "clientSecret"],
                value: "${env:ACME_IDP}",
                use: {
                    scope: tenant,
                    field: "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
                    destination: "https://idp.example",
                },
            },
        ]);
        expect(
            secretFieldValues(
                "AttributeProvider",
                {
                    url: "https://attributes.example",
                    auth: {
                        type: "apiKey",
                        config: { headerName: "x-key", value: "k" },
                    },
                },
                tenant,
            ).map(({ use }) => use),
        ).toEqual([
            {
                scope: tenant,
                field: "AttributeProvider:auth.config.value",
                destination: "https://attributes.example",
            },
        ]);
        expect(
            secretFieldValues("Client", { secret: "s" }, tenant).map(
                ({ path, use }) => [path, use.field],
            ),
        ).toEqual([["secret", "Client:secret"]]);
        expect(
            secretFieldValues("TrustList", { secret: "s" }, tenant),
        ).toEqual([]);
    });

    it("reserves the secrets kms.json names to KMS credentials of the tenant", () => {
        const named = kmsNamedSecrets({
            providers: [
                {
                    type: "vault",
                    vaultToken: "${ACME_TOKEN}",
                },
                {
                    type: "http",
                    auth: { token: "${vault:kv/acme/kms#token@2}" },
                },
            ],
        });
        expect([...named]).toEqual(["env:ACME_TOKEN", "vault:kv/acme/kms#token"]);
        const reference = {
            source: "env",
            reference: "${env:ACME_TOKEN}",
            variable: "ACME_TOKEN",
        } as const;
        expect(
            kmsReservedFor(named, reference, {
                scope: tenant,
                field: "WebhookEndpoint:auth.config.value",
            }),
        ).toBe("KmsConfig");
        expect(
            kmsReservedFor(named, reference, {
                scope: tenant,
                field: "KmsConfig:providers.*.vaultToken",
            }),
        ).toBeUndefined();
        expect(
            kmsReservedFor(named, reference, {
                scope: { type: "instance" },
                field: "WebhookEndpoint:auth.config.value",
            }),
        ).toBeUndefined();
    });
});

describe("placeholders in secret fields", () => {
    it("reads a whole ${NAME} in a secret field as a reference", () => {
        const spec = {
            url: "${EUDIPLO_ACME__CRM_URL}",
            auth: {
                type: "apiKey",
                config: { headerName: "x-key", value: "${EUDIPLO_ACME__CRM}" },
            },
        };
        expect(
            secretFieldReferences("WebhookEndpoint", spec, tenant),
        ).toEqual({
            spec: {
                url: "${EUDIPLO_ACME__CRM_URL}",
                auth: {
                    type: "apiKey",
                    config: {
                        headerName: "x-key",
                        value: "${env:EUDIPLO_ACME__CRM}",
                    },
                },
            },
            issues: [],
        });
        // The input is left as it is.
        expect(spec.auth.config.value).toBe("${EUDIPLO_ACME__CRM}");
        expect(
            secretFieldReferences(
                "Client",
                { secret: "${EUDIPLO_ACME__CLIENT}" },
                tenant,
            ).spec,
        ).toEqual({ secret: "${env:EUDIPLO_ACME__CLIENT}" });
    });

    it("refuses a default in a secret field and leaves other values alone", () => {
        const withDefault = { secret: "${EUDIPLO_ACME__CLIENT:changeme}" };
        expect(secretFieldReferences("Client", withDefault, tenant)).toEqual({
            spec: withDefault,
            issues: [
                {
                    path: "secret",
                    at: ["secret"],
                    message:
                        "${EUDIPLO_ACME__CLIENT} in a secret field is read when it is used and has no default; set EUDIPLO_ACME__CLIENT instead of a default, or write the value",
                },
            ],
        });
        for (const secret of [
            "plain",
            "${env:EUDIPLO_ACME__CLIENT}",
            "$${EUDIPLO_ACME__CLIENT}",
            "x-${EUDIPLO_ACME__CLIENT}",
        ]) {
            const spec = { secret };
            expect(secretFieldReferences("Client", spec, tenant).spec).toBe(
                spec,
            );
        }
        // A tenant kms.json reads its placeholders when it is loaded.
        const kms = {
            providers: [
                { id: "v", type: "vault", vaultToken: "${EUDIPLO_ACME__V}" },
            ],
        };
        expect(secretFieldReferences("KmsConfig", kms, tenant).spec).toBe(kms);
    });
});

describe("secret policy file", () => {
    it("splits the file into sources and grants", () => {
        expect(
            parseSecretPolicyFile(
                JSON.stringify({
                    sources: {
                        vault: {
                            address: "https://vault.example",
                            auth: { method: "token" },
                            mounts: { kv: { version: 2 } },
                        },
                    },
                    tenants: { acme: { vault: ["kv/acme/"] } },
                }),
            ),
        ).toEqual({
            vault: {
                address: "https://vault.example",
                auth: { method: "token" },
                mounts: { kv: { version: 2 } },
            },
            grants: { tenants: { acme: { vault: ["kv/acme/"] } } },
        });
    });

    it("refuses templates, which the tenant prefix replaced", () => {
        expect(() =>
            parseSecretPolicyFile(
                JSON.stringify({ templates: { tenant: ["SHOP_*"] } }),
            ),
        ).toThrow("templates.tenant was removed");
    });

    it.each([
        ["vault", "The Vault address is no URL"],
        ["ftp://vault.example", "The Vault address is no http(s) URL"],
    ])("refuses the Vault address %s", (address, message) => {
        expect(() =>
            parseSecretPolicyFile(
                JSON.stringify({
                    sources: {
                        vault: {
                            address,
                            auth: { method: "token" },
                            mounts: { kv: { version: 2 } },
                        },
                    },
                }),
            ),
        ).toThrow(`sources.vault.address: ${message}`);
    });

    it("refuses a Vault address that would send the token unencrypted", () => {
        expect(() =>
            parseSecretPolicyFile(
                JSON.stringify({
                    sources: {
                        vault: {
                            address: "http://vault.example",
                            auth: { method: "token" },
                            mounts: { kv: { version: 2 } },
                        },
                    },
                }),
            ),
        ).toThrow("sources.vault.address: The Vault address uses http:");
    });
});
