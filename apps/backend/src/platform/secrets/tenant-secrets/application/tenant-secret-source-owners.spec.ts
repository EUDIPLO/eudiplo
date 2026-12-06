import { describe, expect, it } from "vitest";
import { reference } from "../../../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../../../test/secrets/tenant-secret-test-store.js";
import { TenantSecretSourceOwners } from "./tenant-secret-source-owners.js";

const WEBHOOK = "WebhookEndpoint:auth.config.value" as const;

describe("TenantSecretSourceOwners", () => {
    const setup = () => {
        const store = memorySecretStore();
        store.put("acme", "crm", {
            source: {
                type: "vault",
                mount: "kv",
                path: "eudiplo/acme/crm",
                key: "token",
            },
            uses: [WEBHOOK],
            allowAnyDestination: true,
        });
        store.put("acme", "shop", {
            source: { type: "env", name: "EUDIPLO_ACME__SHOP_TOKEN" },
            uses: [WEBHOOK],
            allowAnyDestination: true,
        });
        store.put(
            "acme",
            "stored",
            {
                source: { type: "stored" },
                uses: [WEBHOOK],
                allowAnyDestination: true,
            },
            "value",
        );
        return new TenantSecretSourceOwners(store.repo);
    };

    it("names the secret of the tenant that reads the source", async () => {
        const owners = setup();

        expect(
            await owners.ownerOf(
                "acme",
                reference("${vault:kv/eudiplo/acme/crm#token}"),
            ),
        ).toBe("crm");
        expect(
            await owners.ownerOf(
                "acme",
                reference("${env:EUDIPLO_ACME__SHOP_TOKEN}"),
            ),
        ).toBe("shop");
    });

    it("counts another version of the same Vault key, not another key", async () => {
        const owners = setup();

        expect(
            await owners.ownerOf(
                "acme",
                reference("${vault:kv/eudiplo/acme/crm#token@4}"),
            ),
        ).toBe("crm");
        expect(
            await owners.ownerOf(
                "acme",
                reference("${vault:kv/eudiplo/acme/crm#other}"),
            ),
        ).toBeUndefined();
    });

    it("knows only the secrets of the tenant asked for", async () => {
        const owners = setup();

        expect(
            await owners.ownerOf(
                "other",
                reference("${vault:kv/eudiplo/acme/crm#token}"),
            ),
        ).toBeUndefined();
    });
});
