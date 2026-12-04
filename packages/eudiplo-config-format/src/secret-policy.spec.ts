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

const issuesOf = (input: unknown): string[] => {
    try {
        SecretPolicy.create(input, sources);
        return [];
    } catch (error) {
        return (error as { issues: string[] }).issues;
    }
};

describe("SecretPolicy with the CLI's source rules", () => {
    const policy = SecretPolicy.create(
        {
            instance: { env: ["OPERATOR_*"] },
            tenants: {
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

    it("allows the variables of the tenant's prefix without a grant", () => {
        expect(
            policy.refusal(
                reference("${env:EUDIPLO_ACME__SHOP}"),
                webhook("acme"),
            ),
        ).toBeUndefined();
        expect(
            SecretPolicy.empty(sources).refusal(
                reference("${env:EUDIPLO_ACME_SHOP__KEY}"),
                webhook("acme-shop"),
            ),
        ).toBeUndefined();
        expect(
            policy.refusal(
                reference("${vault:kv/tenants/acme/shop#key}"),
                webhook("acme"),
            ),
        ).toBeUndefined();
    });

    it("refuses other variables and points to the tenant's prefix", () => {
        expect(
            policy.refusal(reference("${env:ACME_SHOP}"), webhook("acme")),
        ).toBe(
            "no grant of tenant 'acme' covers it; name a variable starting with EUDIPLO_ACME__, which is the tenant's own",
        );
        // Another tenant's prefix, also one that starts with this one's ID.
        expect(
            policy.refusal(
                reference("${env:EUDIPLO_ACME_SHOP__KEY}"),
                webhook("acme"),
            ),
        ).toContain("no grant of tenant 'acme' covers it");
        expect(
            policy.refusal(
                reference("${env:EUDIPLO_ACME__KEY}"),
                webhook("acme-shop"),
            ),
        ).toContain("no grant of tenant 'acme-shop' covers it");
    });

    it("gives no prefix to a tenant whose namespaces withhold it", () => {
        const shared = SecretPolicy.empty(sources, { prefix: () => undefined });
        expect(
            shared.refusal(
                reference("${env:EUDIPLO_ACME__SHOP}"),
                webhook("acme"),
            ),
        ).toBe("no grant of tenant 'acme' covers it");
    });

    it("refuses another tenant's namespace and versions of a KV v1 mount", () => {
        expect(
            policy.refusal(
                reference("${vault:kv/tenants/beta/shop#key}"),
                webhook("acme"),
            ),
        ).toContain("no grant of tenant 'acme' covers it");
        expect(
            policy.refusal(reference("${vault:old/a/b#c@2}"), webhook("acme")),
        ).toBe("'old' is a KV version 1 mount, which keeps no versions");
    });

    it("tells a missing grant apart from refusals a grant cannot fix", () => {
        expect(
            policy.lacksGrant(
                reference("${vault:kv/other/shop#key}"),
                webhook("acme"),
            ),
        ).toBe(true);
        // A tenant has no env grants: a rename fixes it, not a grant.
        expect(
            policy.lacksGrant(reference("${env:SHOP_KEY}"), webhook("acme")),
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

    it("refuses env grants of a tenant", () => {
        expect(issuesOf({ tenants: { acme: { env: ["ACME_*"] } } })).toEqual([
            "tenants.acme.env: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant; rename the variables and remove this list",
        ]);
    });

    it("keeps operator grants out of the tenants' variables", () => {
        const inside =
            "lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them";
        expect(issuesOf({ instance: { env: ["EUDIPLO_ACME__TOKEN"] } })).toEqual(
            [`instance.env: 'EUDIPLO_ACME__TOKEN': ${inside}`],
        );
        expect(issuesOf({ instance: { env: ["EUDIPLO_ACME__*"] } })).toEqual([
            `instance.env: 'EUDIPLO_ACME__*': ${inside}`,
        ]);
        expect(
            issuesOf({
                tenants: {
                    beta: {
                        bound: [
                            {
                                ref: "${env:EUDIPLO_ACME__CSC}",
                                fields: ["KmsConfig:providers.*.clientSecret"],
                                destinations: ["https://csc.example"],
                            },
                        ],
                    },
                },
            }),
        ).toEqual([
            "tenants.beta.bound.0.ref: lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them",
        ]);
        // Prefixes that hold whole tenant namespaces, or none, stay allowed.
        expect(issuesOf({ instance: { env: ["*"] } })).toEqual([]);
        expect(issuesOf({ instance: { env: ["EUDIPLO_*"] } })).toEqual([]);
        expect(issuesOf({ instance: { env: ["EUDIPLO_URL"] } })).toEqual([]);
    });
});
