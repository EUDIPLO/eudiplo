import { describe, expect, it } from "vitest";
import { parseSecretReference, type SecretReference } from "./config-values.js";
import { SecretPolicy, type SecretUse } from "./secret-policy.js";
import { EnvSecretRules, VaultSecretRules } from "./secret-sources.js";
import { CLOUD_CREDENTIAL_VARIABLES } from "./tenant-placeholders.js";

/*
 * The grant rules as the CLI uses them: without the settings of EUDIPLO
 * itself and without a read. The backend's specs cover the same rules
 * through its sources (apps/backend/src/platform/secrets).
 */
const sources = [
    new EnvSecretRules(new Map(), CLOUD_CREDENTIAL_VARIABLES),
    new VaultSecretRules({ kv: { version: 2 }, old: { version: 1 } }),
];

const reference = (text: string): SecretReference => {
    const parsed = parseSecretReference(text);
    if (!parsed?.ok) throw new Error(`no reference: ${text}`);
    return parsed.reference;
};

const webhook = (tenantId: string): SecretUse => ({
    scope: { type: "tenant", tenantId },
    field: "WebhookEndpoint:auth.config.value",
    destination: "https://shop.example/hook",
});

describe("SecretPolicy with the CLI's source rules", () => {
    const policy = SecretPolicy.create(
        {
            instance: { env: ["OPERATOR_*"] },
            tenants: {
                acme: { env: ["ACME_*"] },
                "*": { vault: ["kv/tenants/{tenant}/"] },
                beta: {
                    bound: [
                        {
                            ref: "${env:SHARED_CSC}",
                            fields: ["KmsConfig:providers.*.clientSecret"],
                            destinations: ["https://csc.example"],
                        },
                    ],
                },
            },
        },
        sources,
    );

    it("allows references inside the tenant's own namespaces", () => {
        expect(
            policy.refusal(reference("${env:ACME_SHOP}"), webhook("acme")),
        ).toBeUndefined();
        expect(
            policy.refusal(
                reference("${vault:kv/tenants/acme/shop#key}"),
                webhook("acme"),
            ),
        ).toBeUndefined();
    });

    it("refuses another tenant's namespace and versions of a KV v1 mount", () => {
        expect(
            policy.refusal(
                reference("${vault:kv/tenants/beta/shop#key}"),
                webhook("acme"),
            ),
        ).toBe("no grant of tenant 'acme' covers it");
        expect(
            policy.refusal(reference("${vault:old/a/b#c@2}"), webhook("acme")),
        ).toBe("'old' is a KV version 1 mount, which keeps no versions");
    });

    it("tells a missing grant apart from refusals a grant cannot fix", () => {
        expect(
            policy.lacksGrant(reference("${env:SHOP_KEY}"), webhook("acme")),
        ).toBe(true);
        // Granted already.
        expect(
            policy.lacksGrant(reference("${env:ACME_SHOP}"), webhook("acme")),
        ).toBe(false);
        // A bound grant limits it to other fields.
        expect(
            policy.lacksGrant(reference("${env:SHARED_CSC}"), webhook("beta")),
        ).toBe(false);
        // The source refuses it.
        expect(
            policy.lacksGrant(reference("${vault:sys/a#b}"), webhook("acme")),
        ).toBe(false);
        expect(
            policy.lacksGrant(reference("${required:shop-key}"), webhook("acme")),
        ).toBe(false);
    });

    it("grants a cloud credential to a tenant only by its exact name", () => {
        const byPrefix = SecretPolicy.create(
            { tenants: { acme: { env: ["AWS_*"] } } },
            sources,
        );
        expect(
            byPrefix.refusal(
                reference("${env:AWS_SECRET_ACCESS_KEY}"),
                webhook("acme"),
            ),
        ).toBe("no grant of tenant 'acme' covers it");
    });
});
