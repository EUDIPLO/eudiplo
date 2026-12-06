import { describe, expect, it } from "vitest";
import {
    secretSourceOwners,
    stubSecretReferences,
} from "../../../test/secrets/secret-test-sources.js";
import { SecretReferences } from "../secrets/application/secret-references.js";
import {
    normalizedSecretSpec,
    STORED_SECRET_VALUE,
    secretDocumentValue,
    secretSpec,
} from "./secret-document.js";
import { SecretFieldReferenceError } from "./secret-field-reference.js";

const WEBHOOK = "WebhookEndpoint:auth.config.value" as const;
const PROVIDER = "AttributeProvider:auth.config.value" as const;

describe("secretSpec and normalizedSecretSpec", () => {
    it("writes a stored secret without its value, and every optional field", () => {
        expect(
            secretSpec({
                id: "crm",
                source: { type: "stored" },
                uses: [WEBHOOK, PROVIDER],
                destinations: ["https://b.example", "https://a.example"],
            }),
        ).toEqual({
            id: "crm",
            description: null,
            uses: [PROVIDER, WEBHOOK],
            destinations: ["https://a.example", "https://b.example"],
            allowAnyDestination: false,
            source: { type: "stored", value: STORED_SECRET_VALUE },
        });
    });

    it("keeps the source of an env or Vault secret as it is", () => {
        const source = { type: "env", name: "EUDIPLO_ACME__CRM" } as const;
        expect(
            secretSpec({
                id: "crm",
                source,
                uses: [WEBHOOK],
                allowAnyDestination: true,
            }),
        ).toMatchObject({
            source,
            destinations: null,
            allowAnyDestination: true,
        });
    });

    it("reads a document as the secret stores it, so equal secrets compare equal", () => {
        const stored = secretSpec({
            id: "crm",
            description: "CRM",
            source: { type: "env", name: "EUDIPLO_ACME__CRM" },
            uses: [PROVIDER, WEBHOOK],
            destinations: ["https://crm.example"],
        });

        expect(
            normalizedSecretSpec({
                id: "crm",
                description: "CRM",
                source: { type: "env", name: "EUDIPLO_ACME__CRM" },
                uses: [WEBHOOK, PROVIDER, WEBHOOK],
                destinations: ["https://CRM.example:443/"],
                allowAnyDestination: false,
            }),
        ).toEqual(stored);
    });

    it("leaves destinations that are no origins as written", () => {
        expect(
            normalizedSecretSpec({
                id: "crm",
                uses: [WEBHOOK],
                destinations: ["https://crm.example/path"],
                source: { type: "stored" },
            }).destinations,
        ).toEqual(["https://crm.example/path"]);
    });
});

describe("secretDocumentValue", () => {
    it("gives a value as it is and reads a reference once for the tenant", async () => {
        const { secrets, vault } = stubSecretReferences();
        vault.values.set("kv/eudiplo/acme/crm#token", "from-vault");

        expect(await secretDocumentValue(secrets, "acme", "crm", "plain")).toBe(
            "plain",
        );
        expect(
            await secretDocumentValue(
                secrets,
                "acme",
                "crm",
                "${vault:kv/eudiplo/acme/crm#token}",
            ),
        ).toBe("from-vault");
    });

    it("refuses a reference of another tenant, naming the secret and not a value", async () => {
        const { secrets } = stubSecretReferences();

        await expect(
            secretDocumentValue(
                secrets,
                "acme",
                "crm",
                "${vault:kv/eudiplo/other/crm#token}",
            ),
        ).rejects.toThrow(SecretFieldReferenceError);
        await expect(
            secretDocumentValue(
                secrets,
                "acme",
                "crm",
                "${vault:kv/eudiplo/other/crm#token}",
            ),
        ).rejects.toThrow(/^Secret 'crm': /);
    });

    it("refuses the source of another secret of the tenant, which only that secret reads", async () => {
        const { secrets, vault: stub } = stubSecretReferences();
        stub.values.set("kv/eudiplo/acme/crm#token", "from-vault");
        secrets.trackSources(
            secretSourceOwners({
                acme: { "crm-vault": "${vault:kv/eudiplo/acme/crm#token}" },
            }),
        );

        await expect(
            secretDocumentValue(
                secrets,
                "acme",
                "crm",
                "${vault:kv/eudiplo/acme/crm#token}",
            ),
        ).rejects.toThrow(/^Secret 'crm': .*\{ "secretRef": "crm-vault" \}/);
        expect(stub.reads).toBe(0);
    });

    it("takes the text as the value where no reference is read", async () => {
        expect(
            await secretDocumentValue(
                new SecretReferences(),
                "acme",
                "crm",
                "${vault:kv/x#y}",
            ),
        ).toBe("${vault:kv/x#y}");
    });
});
