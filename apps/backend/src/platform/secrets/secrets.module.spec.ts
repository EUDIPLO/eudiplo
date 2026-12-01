import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SecretPolicyError } from "./domain/secret-errors.js";
import { loadSecretSettings } from "./secrets.module.js";

const config = (path?: string, configFolder?: string) => {
    const values: Record<string, string | undefined> = {
        SECRET_POLICY_FILE: path,
        CONFIG_FOLDER: configFolder,
    };
    return { get: <T>(key: string) => values[key] as T };
};

const missing = () => {
    throw Object.assign(new Error("gone"), { code: "ENOENT" });
};

describe("loadSecretSettings", () => {
    it("reads no references without SECRET_POLICY_FILE", () => {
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
            config("/etc/eudiplo/secret-policy.json"),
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
            loadSecretSettings(config("/p.json"), {}, () =>
                JSON.stringify({ templates: { tenant: ["A_*"] } }),
            ).templates,
        ).toEqual({ tenant: ["A_*"] });
    });

    it("stops the startup when the file cannot be read or is invalid", () => {
        expect(() =>
            loadSecretSettings(config("/missing.json"), {}, missing),
        ).toThrow(/SECRET_POLICY_FILE \/missing\.json cannot be read: ENOENT/);
        expect(() =>
            loadSecretSettings(config("/p.json"), {}, () => "[]"),
        ).toThrow(SecretPolicyError);
    });

    it("reads secret-policy.json in CONFIG_FOLDER while SECRET_POLICY_FILE is unset", () => {
        const read = (path: string) => {
            expect(path).toBe("/app/config/secret-policy.json");
            return JSON.stringify({ templates: { tenant: ["A_*"] } });
        };
        const settings = loadSecretSettings(
            config(undefined, "/app/config"),
            {},
            read,
        );
        expect(settings.references.enabled).toBe(true);
        expect(settings.templates).toEqual({ tenant: ["A_*"] });
    });

    it("resolves a relative CONFIG_FOLDER against the working directory", () => {
        const paths: string[] = [];
        loadSecretSettings(config(undefined, "config"), {}, (path) => {
            paths.push(path);
            return "{}";
        });
        expect(paths).toEqual([resolve("config", "secret-policy.json")]);
    });

    it("reads no references when CONFIG_FOLDER has no secret-policy.json", () => {
        expect(
            loadSecretSettings(config(undefined, "/app/config"), {}, missing)
                .references.enabled,
        ).toBe(false);
    });

    it("prefers SECRET_POLICY_FILE, and an empty one turns the default off", () => {
        const paths: string[] = [];
        const read = (path: string) => {
            paths.push(path);
            return "{}";
        };
        loadSecretSettings(config("/etc/p.json", "/app/config"), {}, read);
        expect(paths).toEqual(["/etc/p.json"]);
        expect(
            loadSecretSettings(config("", "/app/config"), {}, read).references
                .enabled,
        ).toBe(false);
        expect(paths).toEqual(["/etc/p.json"]);
    });

    it("stops the startup when the default file exists but cannot be read or is invalid", () => {
        expect(() =>
            loadSecretSettings(config(undefined, "/app/config"), {}, () => {
                throw Object.assign(new Error("denied"), { code: "EACCES" });
            }),
        ).toThrow(
            /Secret policy file \/app\/config\/secret-policy\.json cannot be read: EACCES/,
        );
        expect(() =>
            loadSecretSettings(
                config(undefined, "/app/config"),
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
