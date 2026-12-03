import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TenantVariableNamespaceRegistry } from "./application/tenant-variable-namespaces.js";
import { loadSecretReferences } from "./secrets.module.js";

const config = (configFolder?: string) => {
    const values: Record<string, string | undefined> = {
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
            expect(() =>
                secrets.assertAllowed("${env:OTHER}", {
                    scope: { type: "tenant", tenantId: "acme" },
                    field: "WebhookEndpoint:auth.config.value",
                }),
            ).toThrow(/no grant of tenant 'acme' covers it/);
        }
    });

    it("reads references under the policy of the file", async () => {
        const secrets = loadSecretReferences(
            config("/etc/eudiplo"),
            undefined,
            { SHOP_TOKEN: "s3cret" },
            () => JSON.stringify({ instance: { env: ["SHOP_*"] } }),
        );

        expect(secrets.enabled).toBe(true);
        const value = await secrets.valueOf("${env:SHOP_TOKEN}", {
            scope: { type: "instance" },
            field: "KmsConfig:providers.*.vaultToken",
        });
        expect(value.reveal()).toBe("s3cret");
    });

    it("withholds the prefix the registry withholds", () => {
        const namespaces = new TenantVariableNamespaceRegistry();
        namespaces.load(["acme-shop", "acme_shop"]);
        const secrets = loadSecretReferences(config(), namespaces, {}, missing);
        expect(() =>
            secrets.assertAllowed("${env:EUDIPLO_ACME_SHOP__TOKEN}", {
                scope: { type: "tenant", tenantId: "acme-shop" },
                field: "WebhookEndpoint:auth.config.value",
            }),
        ).toThrow(/no grant of tenant 'acme-shop' covers it/);
    });

    it("refuses templates in the file", () => {
        expect(() =>
            loadSecretReferences(config("/p"), undefined, {}, () =>
                JSON.stringify({ templates: { tenant: ["A_*"] } }),
            ),
        ).toThrow(
            /\/p\/secret-policy\.json: templates: templates\.tenant was removed/,
        );
    });

    it("reads secret-policy.json in CONFIG_FOLDER", () => {
        const read = (path: string) => {
            expect(path).toBe("/app/config/secret-policy.json");
            return "{}";
        };
        expect(
            loadSecretReferences(config("/app/config"), undefined, {}, read)
                .enabled,
        ).toBe(true);
    });

    it("resolves a relative CONFIG_FOLDER against the working directory", () => {
        const paths: string[] = [];
        loadSecretReferences(config("config"), undefined, {}, (path) => {
            paths.push(path);
            return "{}";
        });
        expect(paths).toEqual([resolve("config", "secret-policy.json")]);
    });

    it("reads references when CONFIG_FOLDER has no secret-policy.json", () => {
        expect(
            loadSecretReferences(config("/app/config"), undefined, {}, missing)
                .enabled,
        ).toBe(true);
    });

    it("stops the startup when the file cannot be read or is invalid, and names it", () => {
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
