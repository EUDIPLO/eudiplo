import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSecretSettings } from "./secrets.module.js";

const config = (configFolder?: string) => {
    const values: Record<string, string | undefined> = {
        CONFIG_FOLDER: configFolder,
    };
    return { get: <T>(key: string) => values[key] as T };
};

const missing = () => {
    throw Object.assign(new Error("gone"), { code: "ENOENT" });
};

describe("loadSecretSettings", () => {
    it("reads no references without CONFIG_FOLDER", () => {
        const read = () => {
            throw new Error("no file is read");
        };
        expect(loadSecretSettings(config(), {}, read).references.enabled).toBe(
            false,
        );
        expect(
            loadSecretSettings(config(""), {}, read).references.enabled,
        ).toBe(false);
    });

    it("reads references under the policy of the file", async () => {
        const { references: secrets } = loadSecretSettings(
            config("/etc/eudiplo"),
            { ACME_SHOP_TOKEN: "s3cret" },
            () => JSON.stringify({ tenants: { acme: { env: ["ACME_*"] } } }),
        );

        expect(secrets.enabled).toBe(true);
        const value = await secrets.valueOf("${env:ACME_SHOP_TOKEN}", {
            scope: { type: "tenant", tenantId: "acme" },
            field: "WebhookEndpoint:auth.config.value",
        });
        expect(value.reveal()).toBe("s3cret");
    });

    it("passes the allow-list for placeholders of tenant folders on", () => {
        const read = () => {
            throw new Error("no file is read");
        };
        // No file, no allow-list: the default rules decide.
        expect(loadSecretSettings(config(), {}, read).templates).toEqual({});
        expect(
            loadSecretSettings(config("/p"), {}, () =>
                JSON.stringify({ templates: { tenant: ["A_*"] } }),
            ).templates,
        ).toEqual({ tenant: ["A_*"] });
    });

    it("reads secret-policy.json in CONFIG_FOLDER", () => {
        const read = (path: string) => {
            expect(path).toBe("/app/config/secret-policy.json");
            return JSON.stringify({ templates: { tenant: ["A_*"] } });
        };
        const settings = loadSecretSettings(config("/app/config"), {}, read);
        expect(settings.references.enabled).toBe(true);
        expect(settings.templates).toEqual({ tenant: ["A_*"] });
    });

    it("resolves a relative CONFIG_FOLDER against the working directory", () => {
        const paths: string[] = [];
        loadSecretSettings(config("config"), {}, (path) => {
            paths.push(path);
            return "{}";
        });
        expect(paths).toEqual([resolve("config", "secret-policy.json")]);
    });

    it("reads no references when CONFIG_FOLDER has no secret-policy.json", () => {
        expect(
            loadSecretSettings(config("/app/config"), {}, missing).references
                .enabled,
        ).toBe(false);
    });

    it("stops the startup when the file cannot be read or is invalid, and names it", () => {
        expect(() =>
            loadSecretSettings(config("/app/config"), {}, () => {
                throw Object.assign(new Error("denied"), { code: "EACCES" });
            }),
        ).toThrow(
            /Secret policy file \/app\/config\/secret-policy\.json cannot be read: EACCES/,
        );
        expect(() =>
            loadSecretSettings(config("/app/config"), {}, () => "[]"),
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
