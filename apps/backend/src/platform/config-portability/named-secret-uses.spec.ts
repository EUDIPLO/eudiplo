import { describe, expect, it } from "vitest";
import { namedSecretUses } from "./named-secret-uses.js";

const tenant = { type: "tenant", tenantId: "acme" } as const;
const apiKey = (value: unknown) => ({
    url: "https://crm.example/hook",
    auth: { type: "apiKey", config: { headerName: "x-api-key", value } },
});

describe("namedSecretUses", () => {
    it.each(["WebhookEndpoint", "AttributeProvider"] as const)(
        "finds the API key of a %s that names a secret, sent to its url",
        (kind) => {
            expect(
                namedSecretUses(kind, apiKey({ secretRef: "crm" }), "acme"),
            ).toEqual([
                {
                    path: "/spec/auth/config/value",
                    value: { secretRef: "crm" },
                    use: {
                        scope: tenant,
                        field: `${kind}:auth.config.value`,
                        destination: "https://crm.example/hook",
                    },
                },
            ]);
        },
    );

    it("finds each upstream client secret that names a secret, sent to its issuer", () => {
        const spec = {
            authorizationServers: [
                { type: "built-in", id: "own" },
                {
                    // Only a chained server sends an upstream client secret.
                    type: "external",
                    id: "other",
                    upstream: { clientSecret: { secretRef: "idp" } },
                },
                {
                    type: "chained",
                    id: "literal",
                    upstream: {
                        issuer: "https://a.example",
                        clientSecret: "x",
                    },
                },
                {
                    type: "chained",
                    id: "named",
                    upstream: {
                        issuer: "https://idp.example",
                        clientSecret: { secretRef: "idp" },
                    },
                },
            ],
        };

        expect(namedSecretUses("IssuanceConfig", spec, "acme")).toEqual([
            {
                path: "/spec/authorizationServers/3/upstream/clientSecret",
                value: { secretRef: "idp" },
                use: {
                    scope: tenant,
                    field: "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
                    destination: "https://idp.example",
                },
            },
        ]);
    });

    it("finds nothing for a value written into the field, no API key, and other kinds", () => {
        expect(
            namedSecretUses("WebhookEndpoint", apiKey("literal"), "acme"),
        ).toEqual([]);
        expect(
            namedSecretUses(
                "WebhookEndpoint",
                { url: "https://crm.example", auth: { type: "none" } },
                "acme",
            ),
        ).toEqual([]);
        expect(namedSecretUses("Client", { secret: "literal" }, "acme")).toEqual(
            [],
        );
        expect(
            namedSecretUses("Tenant", { statusListPublication: null }, "acme"),
        ).toEqual([]);
        expect(
            namedSecretUses("KeyChain", { secret: { secretRef: "x" } }, "acme"),
        ).toEqual([]);
        expect(namedSecretUses("IssuanceConfig", null, "acme")).toEqual([]);
    });
    it("finds each KMS credential that names a secret, sent to the address of its provider", () => {
        const spec = {
            providers: [
                { id: "db", type: "db" },
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.acme.example",
                    vaultToken: { secretRef: "vault-token" },
                },
                {
                    id: "aws",
                    type: "aws-kms",
                    region: "eu-central-1",
                    accessKeyId: "AKIA",
                    secretAccessKey: { secretRef: "aws" },
                },
                {
                    id: "csc",
                    type: "csc",
                    baseUrl: "https://csc.example",
                    tokenUrl: "https://csc.example/token",
                    clientId: "eudiplo",
                    // A value or a reference is no named secret.
                    clientSecret: "${env:EUDIPLO_ACME__CSC}",
                    authorizeAuthData: [
                        { id: "PIN", value: { secretRef: "pin" } },
                    ],
                },
            ],
        };
        expect(namedSecretUses("KmsConfig", spec, "acme")).toEqual([
            {
                path: "/spec/providers/1/vaultToken",
                value: { secretRef: "vault-token" },
                use: {
                    scope: tenant,
                    field: "KmsConfig:providers.*.vaultToken",
                    destination: "https://vault.acme.example",
                },
            },
            {
                path: "/spec/providers/2/secretAccessKey",
                value: { secretRef: "aws" },
                use: {
                    scope: tenant,
                    field: "KmsConfig:providers.*.secretAccessKey",
                    destination: "https://kms.eu-central-1.amazonaws.com",
                },
            },
            {
                path: "/spec/providers/3/authorizeAuthData/0/value",
                value: { secretRef: "pin" },
                use: {
                    scope: tenant,
                    field: "KmsConfig:providers.*.authorizeAuthData.*.value",
                    destination: "https://csc.example",
                },
            },
        ]);
    });
    it("finds a client secret that names a secret, sent nowhere", () => {
        expect(
            namedSecretUses(
                "Client",
                { roles: ["issuance:offer"], secret: { secretRef: "api" } },
                "acme",
            ),
        ).toEqual([
            {
                path: "/spec/secret",
                value: { secretRef: "api" },
                use: {
                    scope: { type: "tenant", tenantId: "acme" },
                    field: "Client:secret",
                },
            },
        ]);
    });
    it("finds the publication key that names a secret, sent to the endpoint", () => {
        expect(
            namedSecretUses(
                "Tenant",
                {
                    name: "Acme",
                    statusListPublication: {
                        type: "s3",
                        endpoint: "https://s3.example/path",
                        secretAccessKey: { secretRef: "s3" },
                    },
                },
                "acme",
            ),
        ).toEqual([
            {
                path: "/spec/statusListPublication/secretAccessKey",
                value: { secretRef: "s3" },
                use: {
                    scope: { type: "tenant", tenantId: "acme" },
                    field: "Tenant:statusListPublication.secretAccessKey",
                    destination: "https://s3.example/path",
                },
            },
        ]);
    });
});
