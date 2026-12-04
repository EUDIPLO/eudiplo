import { describe, expect, it } from "vitest";
import { reference } from "../../../../test/secrets/secret-test-sources.js";
import { VaultSettingsError } from "../domain/secret-errors.js";
import { VaultSecretSource } from "./vault-secret-source.js";
import { vaultSourceFromEnv } from "./vault-settings.js";

const issues = (fn: () => unknown): string[] => {
    try {
        fn();
    } catch (error) {
        if (error instanceof VaultSettingsError) return error.issues;
        throw error;
    }
    throw new Error("expected a VaultSettingsError");
};

const VAULT_ENV = {
    SECRET_VAULT_ADDRESS: "https://vault.example:8200",
    SECRET_VAULT_MOUNTS: "kv:2,legacy:1",
    SECRET_VAULT_TOKEN: "root",
};

/** The settings the source was built with. */
const settingsOf = (source: VaultSecretSource | undefined) =>
    (source as unknown as { settings: Record<string, unknown> }).settings;

describe("vaultSourceFromEnv", () => {
    it("has no Vault source without SECRET_VAULT_ADDRESS", () => {
        expect(vaultSourceFromEnv({})).toBeUndefined();
        expect(
            vaultSourceFromEnv({ SECRET_VAULT_MOUNTS: "kv:2" }),
        ).toBeUndefined();
    });

    it("builds the source from the settings, with the token login by default", () => {
        const source = vaultSourceFromEnv(VAULT_ENV);
        expect(source).toBeInstanceOf(VaultSecretSource);
        expect(settingsOf(source)).toEqual({
            address: "https://vault.example:8200",
            auth: { method: "token", token: "root" },
            mounts: { kv: { version: 2 }, legacy: { version: 1 } },
        });
        // Only the listed mounts can be named.
        expect(
            source?.refusal(reference("${vault:kv/a#b@2}"), "tenant"),
        ).toBeUndefined();
        expect(
            source?.refusal(reference("${vault:sys/a#b}"), "instance"),
        ).toMatch(/no KV mount this instance lists/);
    });

    it("reads the AppRole login, its mount and the namespace", () => {
        expect(
            settingsOf(
                vaultSourceFromEnv({
                    SECRET_VAULT_ADDRESS: "https://vault.example",
                    SECRET_VAULT_MOUNTS: "kv:2",
                    SECRET_VAULT_AUTH: "approle",
                    SECRET_VAULT_ROLE_ID: "role",
                    SECRET_VAULT_SECRET_ID: "secret",
                    SECRET_VAULT_APPROLE_MOUNT: "ar",
                    SECRET_VAULT_NAMESPACE: "team",
                }),
            ),
        ).toEqual({
            address: "https://vault.example",
            auth: {
                method: "approle",
                roleId: "role",
                secretId: "secret",
                mount: "ar",
            },
            mounts: { kv: { version: 2 } },
            namespace: "team",
        });
    });

    it("names every missing setting", () => {
        expect(
            issues(() =>
                vaultSourceFromEnv({
                    SECRET_VAULT_ADDRESS: "https://vault.example",
                }),
            ),
        ).toEqual([
            "Vault: SECRET_VAULT_MOUNTS: list at least one KV mount, for example kv:2",
            "Vault: set SECRET_VAULT_TOKEN",
        ]);
        expect(
            issues(() =>
                vaultSourceFromEnv({
                    ...VAULT_ENV,
                    SECRET_VAULT_TOKEN: "",
                    SECRET_VAULT_AUTH: "approle",
                    SECRET_VAULT_SECRET_ID: "secret",
                }),
            ),
        ).toEqual(["Vault: set SECRET_VAULT_ROLE_ID"]);
        expect(
            issues(() =>
                vaultSourceFromEnv({ ...VAULT_ENV, SECRET_VAULT_MOUNTS: "kv" }),
            ),
        ).toEqual([
            "Vault: SECRET_VAULT_MOUNTS: 'kv' is no KV mount; write <mount>:<version> with version 1 or 2, for example kv:2",
        ]);
    });

    it("refuses an unknown login method", () => {
        expect(
            issues(() =>
                vaultSourceFromEnv({ ...VAULT_ENV, SECRET_VAULT_AUTH: "jwt" }),
            ),
        ).toEqual(["Vault: SECRET_VAULT_AUTH: use token or approle"]);
    });

    it("refuses an http address of another host without quoting the token", () => {
        const found = issues(() =>
            vaultSourceFromEnv({
                ...VAULT_ENV,
                SECRET_VAULT_ADDRESS: "http://vault.example",
            }),
        );
        expect(found).toHaveLength(1);
        expect(found[0]).toMatch(/^SECRET_VAULT_ADDRESS: .*http:/);
        expect(found[0]).not.toContain("root");
        expect(
            issues(() =>
                vaultSourceFromEnv({
                    ...VAULT_ENV,
                    SECRET_VAULT_ADDRESS: "vault",
                }),
            ),
        ).toEqual(["SECRET_VAULT_ADDRESS: The Vault address is no URL"]);
    });

    it("allows http for a loopback host, or with SECRET_VAULT_ALLOW_HTTP", () => {
        expect(
            vaultSourceFromEnv({
                ...VAULT_ENV,
                SECRET_VAULT_ADDRESS: "http://127.0.0.1:8200",
            }),
        ).toBeInstanceOf(VaultSecretSource);
        expect(
            settingsOf(
                vaultSourceFromEnv({
                    ...VAULT_ENV,
                    SECRET_VAULT_ADDRESS: "http://vault.example",
                    SECRET_VAULT_ALLOW_HTTP: "true",
                }),
            ).allowHttp,
        ).toBe(true);
    });
});

describe("VaultSettingsError", () => {
    it("names the settings, not the secret policy", () => {
        let thrown: unknown;
        try {
            vaultSourceFromEnv({
                SECRET_VAULT_ADDRESS: "https://vault.example",
            });
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBeInstanceOf(VaultSettingsError);
        expect((thrown as Error).name).toBe("VaultSettingsError");
        expect((thrown as Error).message).toBe(
            "Invalid Vault settings: Vault: SECRET_VAULT_MOUNTS: list at least one KV mount, for example kv:2; Vault: set SECRET_VAULT_TOKEN",
        );
    });
});
