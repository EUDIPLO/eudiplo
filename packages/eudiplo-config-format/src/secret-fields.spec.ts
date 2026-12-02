import { describe, expect, it } from "vitest";
import {
    kmsNamedSecrets,
    kmsReservedFor,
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
                value: "${env:ACME_CSC}",
                use: {
                    scope: tenant,
                    field: "KmsConfig:providers.*.clientSecret",
                    destination: "https://csc.example/token",
                },
            },
            {
                path: "providers[0].authorizeAuthData[0].value",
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

describe("secret policy file", () => {
    it("splits the file into sources, templates and grants", () => {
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
                    templates: { tenant: ["SHOP_*"] },
                    tenants: { acme: { env: ["ACME_*"] } },
                }),
            ),
        ).toEqual({
            vault: {
                address: "https://vault.example",
                auth: { method: "token" },
                mounts: { kv: { version: 2 } },
            },
            tenantTemplates: ["SHOP_*"],
            grants: { tenants: { acme: { env: ["ACME_*"] } } },
        });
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
