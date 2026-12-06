import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TenantVariableNamespaceRegistry } from "./application/tenant-variable-namespaces.js";
import { loadSecretReferences } from "./secrets.module.js";
import { SECRETS_VALIDATION_SCHEMA } from "./secrets-validation.schema.js";

/** The validated settings, as SECRETS_VALIDATION_SCHEMA reads them. */
const config = (
    configFolder?: string,
    settings: Record<string, string> = {},
) => {
    const { value, error } = SECRETS_VALIDATION_SCHEMA.validate(settings, {
        allowUnknown: true,
    });
    expect(error).toBeUndefined();
    const values: Record<string, unknown> = {
        ...value,
        CONFIG_FOLDER: configFolder,
    };
    return { get: <T>(key: string) => values[key] as T };
};

const missing = () => {
    throw Object.assign(new Error("gone"), { code: "ENOENT" });
};

describe("loadSecretReferences", () => {
    it("reads the tenant's own references without CONFIG_FOLDER", async () => {
        const read = () => {
            throw new Error("no file is read");
        };
        for (const folder of [undefined, ""]) {
            const secrets = loadSecretReferences(
                config(folder),
                undefined,
                { EUDIPLO_ACME__SHOP_TOKEN: "s3cret", OTHER: "x" },
                read,
            );
            expect(secrets.enabled).toBe(true);
            const value = await secrets.valueOf(
                "${env:EUDIPLO_ACME__SHOP_TOKEN}",
                {
                    scope: { type: "tenant", tenantId: "acme" },
                    field: "WebhookEndpoint:auth.config.value",
                },
            );
            expect(value.reveal()).toBe("s3cret");
            await expect(
                secrets.assertAllowed("${env:OTHER}", {
                    scope: { type: "tenant", tenantId: "acme" },
                    field: "WebhookEndpoint:auth.config.value",
                }),
            ).rejects.toThrow(/no grant of tenant 'acme' covers it/);
        }
    });

    it("lets the instance read every variable that is no setting of EUDIPLO", async () => {
        const secrets = loadSecretReferences(
            config(),
            undefined,
            { SHOP_TOKEN: "s3cret", MASTER_SECRET: "m" },
            missing,
        );
        const use = {
            scope: { type: "instance" as const },
            field: "KmsConfig:providers.*.vaultToken",
        };
        expect((await secrets.valueOf("${env:SHOP_TOKEN}", use)).reveal()).toBe(
            "s3cret",
        );
        await expect(
            secrets.assertAllowed("${env:MASTER_SECRET}", use),
        ).rejects.toThrow(/setting of EUDIPLO itself/);
    });

    it("reads references under the bound grants of the file", async () => {
        const secrets = loadSecretReferences(
            config("/etc/eudiplo"),
            undefined,
            { SHARED_CSC: "s3cret" },
            () =>
                JSON.stringify({
                    tenants: {
                        acme: {
                            bound: [
                                {
                                    ref: "${env:SHARED_CSC}",
                                    fields: [
                                        "KmsConfig:providers.*.clientSecret",
                                    ],
                                    destinations: ["https://csc.example"],
                                },
                            ],
                        },
                    },
                }),
        );

        expect(secrets.enabled).toBe(true);
        const scope = { type: "tenant" as const, tenantId: "acme" };
        const value = await secrets.valueOf("${env:SHARED_CSC}", {
            scope,
            field: "KmsConfig:providers.*.clientSecret",
            destination: "https://csc.example/token",
        });
        expect(value.reveal()).toBe("s3cret");
        await expect(
            secrets.assertAllowed("${env:SHARED_CSC}", {
                scope,
                field: "WebhookEndpoint:auth.config.value",
                destination: "https://csc.example/hook",
            }),
        ).rejects.toThrow(
            /may use it only in KmsConfig:providers\.\*\.clientSecret/,
        );
    });

    it("reads Vault references when SECRET_VAULT_* configure Vault", async () => {
        const vaultEnv = {
            SECRET_VAULT_ADDRESS: "https://vault.example",
            SECRET_VAULT_MOUNTS: "kv:2",
            SECRET_VAULT_TOKEN: "root",
        };
        const tenant = {
            scope: { type: "tenant" as const, tenantId: "acme" },
            field: "WebhookEndpoint:auth.config.value",
        };
        // With or without a policy file.
        for (const read of [missing, () => "{}"]) {
            const secrets = loadSecretReferences(
                config("/app/config", vaultEnv),
                undefined,
                {},
                read,
            );
            await expect(
                secrets.assertAllowed(
                    "${vault:kv/eudiplo/acme/shop#key}",
                    tenant,
                ),
            ).resolves.not.toThrow();
            await expect(
                secrets.assertAllowed(
                    "${vault:kv/eudiplo/beta/shop#key}",
                    tenant,
                ),
            ).rejects.toThrow(/name a secret below kv\/eudiplo\/acme\//);
            await expect(
                secrets.assertAllowed("${vault:kv/operator/db#password}", {
                    scope: { type: "instance" },
                    field: "KmsConfig:providers.*.vaultToken",
                }),
            ).resolves.not.toThrow();
        }
        // Without SECRET_VAULT_ADDRESS, Vault references are refused.
        await expect(
            loadSecretReferences(
                config(),
                undefined,
                {},
                missing,
            ).assertAllowed("${vault:kv/eudiplo/acme/shop#key}", tenant),
        ).rejects.toThrow(
            /the source 'vault' is not configured on this instance/,
        );
        // The settings come from the validated configuration, never from
        // the variables references read.
        await expect(
            loadSecretReferences(
                config(),
                undefined,
                vaultEnv,
                missing,
            ).assertAllowed("${vault:kv/eudiplo/acme/shop#key}", tenant),
        ).rejects.toThrow(
            /the source 'vault' is not configured on this instance/,
        );
    });

    it("honours SECRET_VAULT_ALLOW_HTTP=TRUE as the settings schema reads it", async () => {
        const raw = {
            SECRET_VAULT_ADDRESS: "http://vault.internal:8200",
            SECRET_VAULT_MOUNTS: "kv:2",
            SECRET_VAULT_TOKEN: "root",
        };
        /** The ConfigService of the validated settings, not process.env. */
        const validated = (allowHttp: string) => {
            const { value, error } = SECRETS_VALIDATION_SCHEMA.validate(
                { ...raw, SECRET_VAULT_ALLOW_HTTP: allowHttp },
                { allowUnknown: true },
            );
            expect(error).toBeUndefined();
            return {
                get: <T>(key: string) =>
                    (value as Record<string, unknown>)[key] as T,
            };
        };
        // The schema reads TRUE as the boolean true.
        const secrets = loadSecretReferences(
            validated("TRUE"),
            undefined,
            {},
            missing,
        );
        await expect(
            secrets.assertAllowed("${vault:kv/eudiplo/acme/shop#key}", {
                scope: { type: "tenant", tenantId: "acme" },
                field: "WebhookEndpoint:auth.config.value",
            }),
        ).resolves.not.toThrow();
        // Without it, http: to a host that is no loopback address stops the
        // startup.
        expect(() =>
            loadSecretReferences(validated("false"), undefined, {}, missing),
        ).toThrow(
            expect.objectContaining({
                name: "VaultSettingsError",
                message: expect.stringContaining(
                    "Invalid Vault settings: SECRET_VAULT_ADDRESS",
                ),
            }),
        );
    });

    it("stops the startup on invalid Vault settings", async () => {
        expect(() =>
            loadSecretReferences(
                config(undefined, {
                    SECRET_VAULT_ADDRESS: "https://vault.example",
                }),
                undefined,
                {},
                missing,
            ),
        ).toThrow(
            expect.objectContaining({
                name: "VaultSettingsError",
                message: expect.stringContaining(
                    "Vault: set SECRET_VAULT_TOKEN",
                ),
            }),
        );
    });

    it("withholds the prefix the registry withholds", async () => {
        const namespaces = new TenantVariableNamespaceRegistry();
        namespaces.load(["acme-shop", "acme_shop"]);
        const secrets = loadSecretReferences(config(), namespaces, {}, missing);
        await expect(
            secrets.assertAllowed("${env:EUDIPLO_ACME_SHOP__TOKEN}", {
                scope: { type: "tenant", tenantId: "acme-shop" },
                field: "WebhookEndpoint:auth.config.value",
            }),
        ).rejects.toThrow(/no grant of tenant 'acme-shop' covers it/);
    });

    it("names keys of earlier previews in the file", async () => {
        expect(() =>
            loadSecretReferences(config("/p"), undefined, {}, () =>
                JSON.stringify({ templates: { tenant: ["A_*"] } }),
            ),
        ).toThrow(
            /\/p\/secret-policy\.json: \(root\): templates\.tenant was removed/,
        );
        expect(() =>
            loadSecretReferences(config("/p"), undefined, {}, () =>
                JSON.stringify({ sources: { vault: {} } }),
            ),
        ).toThrow(/\/p\/secret-policy\.json: \(root\): sources was removed/);
    });

    it("reads secret-policy.json in CONFIG_FOLDER", async () => {
        const read = (path: string) => {
            expect(path).toBe("/app/config/secret-policy.json");
            return "{}";
        };
        expect(
            loadSecretReferences(config("/app/config"), undefined, {}, read)
                .enabled,
        ).toBe(true);
    });

    it("resolves a relative CONFIG_FOLDER against the working directory", async () => {
        const paths: string[] = [];
        loadSecretReferences(config("config"), undefined, {}, (path) => {
            paths.push(path);
            return "{}";
        });
        expect(paths).toEqual([resolve("config", "secret-policy.json")]);
    });

    it("reads references when CONFIG_FOLDER has no secret-policy.json", async () => {
        expect(
            loadSecretReferences(config("/app/config"), undefined, {}, missing)
                .enabled,
        ).toBe(true);
    });

    it("stops the startup when the file cannot be read or is invalid, and names it", async () => {
        expect(() =>
            loadSecretReferences(config("/app/config"), undefined, {}, () => {
                throw Object.assign(new Error("denied"), { code: "EACCES" });
            }),
        ).toThrow(
            /Secret policy file \/app\/config\/secret-policy\.json cannot be read: EACCES/,
        );
        expect(() =>
            loadSecretReferences(
                config("/app/config"),
                undefined,
                {},
                () => "[]",
            ),
        ).toThrow(
            expect.objectContaining({
                name: "SecretPolicyError",
                message: expect.stringContaining(
                    "Invalid secret policy: /app/config/secret-policy.json: ",
                ),
            }),
        );
    });
});
