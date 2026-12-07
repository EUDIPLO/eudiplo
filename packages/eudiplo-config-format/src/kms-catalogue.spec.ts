import { describe, expect, it } from "vitest";
import {
    kmsCatalogueIssues,
    kmsHostBoundSetting,
    kmsInstanceSecretRefIssues,
    kmsProviderAssignedTo,
    kmsTenantFileHostBoundIssues,
    kmsTenantFileTenantsIssues,
} from "./kms-catalogue.js";

const vault = (id: string, tenants?: string[]) => ({
    id,
    type: "vault",
    vaultUrl: "https://vault.example",
    vaultToken: "${VAULT_TOKEN}",
    ...(tenants ? { tenants } : {}),
});

describe("kmsCatalogueIssues", () => {
    it("accepts tenants on a provider that is not the default", () => {
        expect(
            kmsCatalogueIssues({
                providers: [{ id: "db", type: "db" }, vault("hsm", ["a"])],
            }),
        ).toEqual([]);
    });

    it("refuses tenants on a db provider", () => {
        expect(
            kmsCatalogueIssues({
                providers: [
                    { id: "db", type: "db" },
                    { id: "rows", type: "db", tenants: ["a"] },
                ],
            }),
        ).toEqual([
            {
                path: ["providers", 1, "tenants"],
                message: expect.stringContaining(
                    "('rows') is a db provider and takes no tenants",
                ),
            },
        ]);
    });

    it("refuses tenants on the default provider", () => {
        expect(
            kmsCatalogueIssues({
                defaultProvider: "hsm",
                providers: [vault("hsm", ["a"])],
            }),
        ).toEqual([
            {
                path: ["providers", 0, "tenants"],
                message: expect.stringContaining(
                    "('hsm') is the default provider and must be usable by every tenant",
                ),
            },
        ]);
    });

    it("refuses tenants on the provider named db when defaultProvider is unset", () => {
        const [issue] = kmsCatalogueIssues({
            providers: [vault("db", ["a"])],
        });
        expect(issue.message).toContain(
            "('db') is the default provider (defaultProvider is not set)",
        );
    });

    it("reports a db default provider with tenants once", () => {
        expect(
            kmsCatalogueIssues({
                providers: [{ id: "db", type: "db", tenants: ["a"] }],
            }),
        ).toHaveLength(1);
    });

    it.each([[[]], [["Tenant-A"]], ["acme"], [[1]]])(
        "refuses tenants %j, which is no non-empty list of tenant IDs",
        (tenants) => {
            expect(
                kmsCatalogueIssues({ providers: [vault("hsm", tenants as never)] }),
            ).toEqual([
                {
                    path: ["providers", 0, "tenants"],
                    message: expect.stringContaining(
                        "tenants must be a non-empty list of tenant IDs",
                    ),
                },
            ]);
        },
    );

    it("ignores what is no KMS configuration", () => {
        expect(kmsCatalogueIssues(null)).toEqual([]);
        expect(kmsCatalogueIssues({ providers: "x" })).toEqual([]);
    });
});

describe("kmsTenantFileTenantsIssues", () => {
    it("refuses tenants on every provider of a tenant file", () => {
        expect(
            kmsTenantFileTenantsIssues({
                providers: [vault("own"), vault("hsm", ["a"])],
            }),
        ).toEqual([
            {
                path: ["providers", 1, "tenants"],
                message: expect.stringContaining(
                    "tenants is a setting of the global kms.json",
                ),
            },
        ]);
    });
});

describe("kmsProviderAssignedTo", () => {
    it("assigns a provider without tenants to every tenant", () => {
        expect(kmsProviderAssignedTo({}, "a")).toBe(true);
    });

    it("assigns a provider with tenants only to those", () => {
        expect(kmsProviderAssignedTo({ tenants: ["a"] }, "a")).toBe(true);
        expect(kmsProviderAssignedTo({ tenants: ["a"] }, "b")).toBe(false);
    });
});

describe("kmsInstanceSecretRefIssues", () => {
    it("refuses every credential of the global kms.json that names a secret", () => {
        expect(
            kmsInstanceSecretRefIssues({
                providers: [
                    vault("plain"),
                    {
                        id: "http",
                        type: "http",
                        baseUrl: "https://kms.example",
                        auth: { type: "bearer", token: { secretRef: "key" } },
                    },
                ],
            }),
        ).toEqual([
            {
                path: ["providers", 1, "auth", "token"],
                message: expect.stringMatching(
                    /^providers\[1\] \('http'\)\.auth\.token names the secret 'key' of a tenant/,
                ),
            },
        ]);
    });

    it("accepts values and secret references", () => {
        expect(
            kmsInstanceSecretRefIssues({
                providers: [vault("a"), { ...vault("b"), vaultToken: "${env:T}" }],
            }),
        ).toEqual([]);
    });
});

describe("kmsTenantFileHostBoundIssues", () => {
    it("reports a pkcs11 provider at its type", () => {
        expect(
            kmsTenantFileHostBoundIssues({
                providers: [
                    vault("kms"),
                    { id: "hsm", type: "pkcs11", library: "/lib.so" },
                ],
            }),
        ).toEqual([
            {
                path: ["providers", 1, "type"],
                message: expect.stringMatching(
                    /^providers\[1\] \('hsm'\) is a pkcs11 provider: .*global kms\.json.*tenants$/,
                ),
            },
        ]);
    });

    it("reports mTLS authentication of an http provider", () => {
        const [issue] = kmsTenantFileHostBoundIssues({
            providers: [
                {
                    id: "remote",
                    type: "http",
                    baseUrl: "https://kms.example",
                    auth: {
                        type: "mtls",
                        certFile: "/c.pem",
                        keyFile: "/k.pem",
                    },
                },
            ],
        });
        expect(issue.path).toEqual(["providers", 0, "auth", "type"]);
        expect(issue.message).toMatch(/mTLS.*certFile.*bearer/);
    });

    it("reports an aws-kms provider without both credentials", () => {
        expect(
            kmsHostBoundSetting({ id: "aws", type: "aws-kms", region: "x" }),
        ).toEqual({
            path: ["accessKeyId"],
            reason: expect.stringMatching(/^needs accessKeyId and secretAccessKey: /),
        });
        expect(
            kmsHostBoundSetting({
                id: "aws",
                type: "aws-kms",
                region: "x",
                accessKeyId: "AKIA",
            }),
        ).toEqual({
            path: ["secretAccessKey"],
            reason: expect.stringContaining("only one of them is set"),
        });
    });

    it("accepts providers that act with their own credentials", () => {
        expect(
            kmsTenantFileHostBoundIssues({
                providers: [
                    { id: "db", type: "db" },
                    vault("kms"),
                    {
                        id: "aws",
                        type: "aws-kms",
                        region: "x",
                        accessKeyId: "AKIA",
                        secretAccessKey: "${env:AWS_SECRET}",
                    },
                    {
                        id: "remote",
                        type: "http",
                        baseUrl: "https://kms.example",
                        auth: { type: "bearer", token: "t" },
                    },
                ],
            }),
        ).toEqual([]);
        expect(kmsTenantFileHostBoundIssues(null)).toEqual([]);
        expect(kmsTenantFileHostBoundIssues({ providers: [null] })).toEqual([]);
    });
});
