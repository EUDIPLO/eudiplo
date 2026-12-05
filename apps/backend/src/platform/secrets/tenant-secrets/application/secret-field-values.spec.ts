import { describe, expect, it } from "vitest";
import { stubSecretReferences } from "../../../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../../../test/secrets/tenant-secret-test-store.js";
import { SecretReferences } from "../../application/secret-references.js";
import {
    SecretMissingError,
    SecretReferenceRefusedError,
} from "../../domain/secret-errors.js";
import type { SecretUse } from "../../domain/secret-use.js";
import {
    TenantSecretRefused,
    TenantSecretUnknown,
} from "../domain/tenant-secret.js";
import { SecretFieldValues } from "./secret-field-values.js";

const WEBHOOK = "WebhookEndpoint:auth.config.value" as const;
const PROVIDER = "AttributeProvider:auth.config.value" as const;
const use = (overrides: Partial<SecretUse> = {}): SecretUse => ({
    scope: { type: "tenant", tenantId: "acme" },
    field: WEBHOOK,
    destination: "https://crm.example/hooks",
    ...overrides,
});
const ref = { secretRef: "crm" };

function setup(extraPolicy: Record<string, unknown> = {}) {
    const store = memorySecretStore();
    const { secrets, vault } = stubSecretReferences(extraPolicy);
    return {
        store,
        vault,
        secrets,
        values: new SecretFieldValues(store.repo, secrets),
    };
}

describe("SecretFieldValues", () => {
    it("passes a value written into the field on as it is", async () => {
        const { values } = setup();

        await values.assertAllowed("literal-key", use());

        expect((await values.valueOf("literal-key", use())).reveal()).toBe(
            "literal-key",
        );
    });

    describe("a secret the field names by ID", () => {
        it("gives the stored value for a field and address the secret is meant for", async () => {
            const { store, values } = setup();
            store.put(
                "acme",
                "crm",
                {
                    source: { type: "stored" },
                    uses: [WEBHOOK],
                    destinations: ["https://crm.example"],
                },
                "s3cret",
            );

            await values.assertAllowed(ref, use());

            const value = await values.valueOf(ref, use());
            expect(value.reveal()).toBe("s3cret");
            expect(JSON.stringify({ value })).not.toContain("s3cret");
        });

        it("refuses a secret the tenant does not have, also another tenant's", async () => {
            const { store, values } = setup();
            store.put(
                "other",
                "crm",
                {
                    source: { type: "stored" },
                    uses: [WEBHOOK],
                    allowAnyDestination: true,
                },
                "x",
            );

            await expect(
                values.assertAllowed(ref, use()),
            ).rejects.toBeInstanceOf(TenantSecretUnknown);
            await expect(values.valueOf(ref, use())).rejects.toBeInstanceOf(
                TenantSecretUnknown,
            );
        });

        it("refuses a field the secret's uses do not list, when stored and when sent", async () => {
            const { store, values } = setup();
            store.put(
                "acme",
                "crm",
                {
                    source: { type: "stored" },
                    uses: [PROVIDER],
                    allowAnyDestination: true,
                },
                "x",
            );

            await expect(values.assertAllowed(ref, use())).rejects.toThrow(
                "secret 'crm' is refused: its uses do not list WebhookEndpoint:auth.config.value",
            );
            await expect(values.valueOf(ref, use())).rejects.toBeInstanceOf(
                TenantSecretRefused,
            );
        });

        it("refuses an address outside the secret's destinations, when stored and when sent", async () => {
            const { store, values } = setup();
            store.put(
                "acme",
                "crm",
                {
                    source: { type: "stored" },
                    uses: [WEBHOOK],
                    destinations: ["https://crm.example"],
                },
                "x",
            );
            const elsewhere = use({
                destination: "https://evil.example/hooks",
            });

            await expect(values.assertAllowed(ref, elsewhere)).rejects.toThrow(
                "secret 'crm' is refused: it may be sent only to https://crm.example, not to https://evil.example",
            );
            await expect(values.valueOf(ref, elsewhere)).rejects.toBeInstanceOf(
                TenantSecretRefused,
            );
            // A use without an address cannot show that it is a listed one.
            await expect(
                values.valueOf(ref, use({ destination: undefined })),
            ).rejects.toBeInstanceOf(TenantSecretRefused);
        });

        it("fails for a stored secret without a value", async () => {
            const { store, values } = setup();
            store.put("acme", "crm", {
                source: { type: "stored" },
                uses: [WEBHOOK],
                allowAnyDestination: true,
            });

            await expect(values.valueOf(ref, use())).rejects.toBeInstanceOf(
                SecretMissingError,
            );
        });

        it("refuses a use that belongs to no tenant", async () => {
            const { values } = setup();

            await expect(
                values.valueOf(ref, use({ scope: { type: "instance" } })),
            ).rejects.toBeInstanceOf(TenantSecretRefused);
        });
    });

    describe("a named secret that is read from a source", () => {
        const vaultSecret = {
            source: {
                type: "vault" as const,
                mount: "kv",
                path: "eudiplo/acme/crm",
                key: "token",
            },
            uses: [WEBHOOK],
            allowAnyDestination: true,
        };

        it("reads the value from the source when it is sent, not when the field is stored", async () => {
            const { store, vault, values } = setup();
            store.put("acme", "crm", vaultSecret);
            vault.values.set("kv/eudiplo/acme/crm#token", "from-vault");

            await values.assertAllowed(ref, use());
            expect(vault.reads).toBe(0);

            expect((await values.valueOf(ref, use())).reveal()).toBe(
                "from-vault",
            );
        });

        it("checks the secret policy again when the value is sent", async () => {
            // The secret was stored while the policy granted its source.
            const store = memorySecretStore();
            store.put("acme", "crm", vaultSecret);
            const { secrets, vault } = stubSecretReferences({
                tenants: { "*": { vault: ["kv/elsewhere/{tenant}/"] } },
            });
            vault.values.set("kv/eudiplo/acme/crm#token", "from-vault");
            const values = new SecretFieldValues(store.repo, secrets);

            await expect(values.valueOf(ref, use())).rejects.toBeInstanceOf(
                SecretReferenceRefusedError,
            );
            expect(vault.reads).toBe(0);
        });

        it("checks a kind's reservation again when the value is sent", async () => {
            // The tenant's kms.json names the source after the secret was stored.
            const { store, vault, secrets, values } = setup();
            store.put("acme", "crm", vaultSecret);
            vault.values.set("kv/eudiplo/acme/crm#token", "kms-credential");
            secrets.reserve({ reservedFor: () => "KmsConfig" });

            await expect(values.valueOf(ref, use())).rejects.toThrow(
                /keeps it to the fields of KmsConfig/,
            );
            expect(vault.reads).toBe(0);
        });

        it("is refused without a secret policy", async () => {
            const store = memorySecretStore();
            store.put("acme", "crm", vaultSecret);
            const values = new SecretFieldValues(
                store.repo,
                new SecretReferences(),
            );

            await expect(values.valueOf(ref, use())).rejects.toThrow(
                /has no secret policy/,
            );
        });
    });
});
