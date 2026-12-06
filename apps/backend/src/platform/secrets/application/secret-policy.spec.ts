import { describe, expect, it } from "vitest";
import {
    envSource,
    reference,
    StubVaultSource,
} from "../../../../test/secrets/secret-test-sources.js";
import { SecretPolicyError } from "../domain/secret-errors.js";
import type { SecretUse } from "../domain/secret-use.js";
import { SecretPolicy } from "./secret-policy.js";

const sources = [envSource({}), new StubVaultSource()];

const tenant = (
    tenantId: string,
    field = "WebhookEndpoint:auth.config.value",
    destination?: string,
): SecretUse => ({ scope: { type: "tenant", tenantId }, field, destination });

const instance = (field = "KmsConfig:providers.*.vaultToken"): SecretUse => ({
    scope: { type: "instance" },
    field,
});

const issuesOf = (input: unknown): string[] => {
    try {
        SecretPolicy.create(input, sources);
    } catch (error) {
        if (error instanceof SecretPolicyError) return error.issues;
        throw error;
    }
    return [];
};

const CSC = "${vault:kv/operator/csc#clientSecret}";
const SHARED_HUB = "${vault:kv/operator/hub#token}";

describe("SecretPolicy", () => {
    const policy = SecretPolicy.create(
        {
            $schema: "https://eudiplo.dev/schemas/SecretPolicyFile.schema.json",
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: CSC,
                            fields: ["KmsConfig:providers.*.clientSecret"],
                            destinations: ["https://csc.example.eu"],
                        },
                        {
                            ref: CSC,
                            fields: ["KmsConfig:providers.*.sad"],
                            destinations: ["https://sad.example.eu"],
                        },
                        {
                            ref: SHARED_HUB,
                            fields: ["WebhookEndpoint:auth.config.value"],
                            destinations: ["https://hub.example"],
                        },
                    ],
                },
                "acme-2": {
                    bound: [
                        {
                            ref: SHARED_HUB,
                            fields: ["WebhookEndpoint:auth.config.value"],
                            destinations: ["https://hub.example"],
                        },
                    ],
                },
            },
        },
        sources,
    );

    it("lets a tenant name what its own namespaces hold", () => {
        for (const text of [
            "${env:EUDIPLO_ACME__SHOP_TOKEN}",
            "${env:EUDIPLO_ACME__KMS}",
            "${vault:kv/eudiplo/acme/shop#token}",
            "${vault:kv/eudiplo/acme/deep/path#token@2}",
            "${vault:other/eudiplo/acme/shop#token}",
            // The secret named like the tenant's folder is the tenant's too.
            "${vault:kv/eudiplo/acme#token}",
        ])
            expect(policy.refusal(reference(text), tenant("acme")), text).toBe(
                undefined,
            );
    });

    it("keeps a reference a kind reserves to that kind's fields", () => {
        const kms = "${vault:kv/eudiplo/acme/kms#token}";
        const reservations = {
            reservedFor: (ref: ReturnType<typeof reference>) =>
                ref.source === "vault" && ref.path === "eudiplo/acme/kms"
                    ? "KmsConfig"
                    : undefined,
        };

        expect(
            policy.refusal(
                reference(kms),
                tenant("acme", "WebhookEndpoint:auth.config.value"),
                reservations,
            ),
        ).toBe(
            "tenant 'acme' keeps it to the fields of KmsConfig, not WebhookEndpoint:auth.config.value",
        );
        expect(
            policy.refusal(
                reference(kms),
                tenant("acme", "KmsConfig:providers.*.sad"),
                reservations,
            ),
        ).toBeUndefined();
        expect(
            policy.refusal(
                reference("${vault:kv/eudiplo/acme/shop#token}"),
                tenant("acme"),
                reservations,
            ),
        ).toBeUndefined();
    });

    it("leaves bound grants to their own fields, not to reservations", () => {
        const reservations = { reservedFor: () => "KmsConfig" };
        expect(
            policy.refusal(
                reference(SHARED_HUB),
                tenant(
                    "acme",
                    "WebhookEndpoint:auth.config.value",
                    "https://hub.example",
                ),
                reservations,
            ),
        ).toBeUndefined();
    });

    describe("a secret a tenant defines itself (ownRefusal)", () => {
        const webhook = ["WebhookEndpoint:auth.config.value"];

        it("accepts one of the tenant's own references", () => {
            for (const text of [
                "${env:EUDIPLO_ACME__SHOP_TOKEN}",
                "${vault:kv/eudiplo/acme/shop#token}",
            ])
                expect(
                    policy.ownRefusal(reference(text), "acme", webhook),
                    text,
                ).toBeUndefined();
        });

        it("refuses a bound secret, also for its field", () => {
            expect(
                policy.ownRefusal(reference(SHARED_HUB), "acme", webhook),
            ).toBe(
                "it is no reference of tenant 'acme' itself; name a secret below kv/eudiplo/acme/, which is the tenant's own",
            );
        });

        it("refuses a reference of another tenant, a private key and one without a source", () => {
            expect(
                policy.ownRefusal(
                    reference("${env:EUDIPLO_ACME_2__TOKEN}"),
                    "acme",
                    webhook,
                ),
            ).toBe(
                "it is no reference of tenant 'acme' itself; name a variable starting with EUDIPLO_ACME__, which is the tenant's own",
            );
            expect(
                policy.ownRefusal(
                    reference("${vault:kv/eudiplo/acme/keys/issuer#d}"),
                    "acme",
                    webhook,
                ),
            ).toBe(
                "tenant 'acme' keeps it to the private keys of key chains (KeyChain:keySource.*.d)",
            );
            expect(
                SecretPolicy.empty([]).ownRefusal(
                    reference("${env:EUDIPLO_ACME__TOKEN}"),
                    "acme",
                    webhook,
                ),
            ).toBe("the source 'env' is not configured on this instance");
        });

        it("refuses a field that a kind's reservation keeps the reference from", () => {
            const kms = reference("${vault:kv/eudiplo/acme/kms#token}");
            const reservations = { reservedFor: () => "KmsConfig" };
            expect(
                policy.ownRefusal(
                    kms,
                    "acme",
                    ["KmsConfig:providers.*.vaultToken", ...webhook],
                    reservations,
                ),
            ).toBe(
                "tenant 'acme' keeps it to the fields of KmsConfig, not WebhookEndpoint:auth.config.value",
            );
            expect(
                policy.ownRefusal(
                    kms,
                    "acme",
                    ["KmsConfig:providers.*.vaultToken"],
                    reservations,
                ),
            ).toBeUndefined();
        });
    });

    it("keeps tenants out of each other's namespaces", () => {
        const refused: Array<[string, string]> = [
            ["${env:EUDIPLO_ACME_2__TOKEN}", "acme"],
            ["${env:EUDIPLO_ACME__TOKEN}", "acme-2"],
            // Without the two underscores no variable is the tenant's.
            ["${env:EUDIPLO_ACME_TOKEN}", "acme"],
            ["${env:ACME_TOKEN}", "acme"],
            ["${vault:kv/eudiplo/acme-2/shop#token}", "acme"],
            ["${vault:kv/eudiplo/acme/shop#token}", "acme-2"],
            // A prefix of another ID is no namespace of its own.
            ["${vault:kv/eudiplo/acme-2x/shop#token}", "acme-2"],
            ["${vault:kv/instance/db#password}", "acme"],
            ["${env:OPERATOR_TOKEN}", "acme"],
            ["${env:ACME_TOKEN}", "other"],
        ];
        for (const [text, tenantId] of refused)
            expect(
                policy.refusal(reference(text), tenant(tenantId)),
                `${text} for ${tenantId}`,
            ).toMatch(/no grant of tenant/);
        expect(
            policy.refusal(reference("${env:OPERATOR_TOKEN}"), tenant("acme")),
        ).toBe(
            "no grant of tenant 'acme' covers it; name a variable starting with EUDIPLO_ACME__, which is the tenant's own",
        );
        expect(
            policy.refusal(
                reference("${vault:kv/instance/db#password}"),
                tenant("acme"),
            ),
        ).toBe(
            "no grant of tenant 'acme' covers it; name a secret below kv/eudiplo/acme/, which is the tenant's own",
        );
    });

    it("gives a tenant the variables of the prefix its namespaces give it", () => {
        // A tenant whose prefix is withheld, such as one of two tenants whose
        // IDs map to the same prefix, names no variable of it.
        const withheld = SecretPolicy.create({}, sources, {
            prefix: (tenantId) =>
                tenantId === "acme-shop" ? undefined : "EUDIPLO_X__",
        });
        expect(
            withheld.refusal(
                reference("${env:EUDIPLO_ACME_SHOP__TOKEN}"),
                tenant("acme-shop"),
            ),
        ).toBe("no grant of tenant 'acme-shop' covers it");
        // Its Vault path does not depend on the prefix.
        expect(
            withheld.refusal(
                reference("${vault:kv/eudiplo/acme-shop/x#t}"),
                tenant("acme-shop"),
            ),
        ).toBeUndefined();
        expect(
            withheld.refusal(
                reference("${env:EUDIPLO_X__TOKEN}"),
                tenant("other"),
            ),
        ).toBeUndefined();
        // Also for an ID from before the tenant ID pattern of 10.0.
        expect(
            SecretPolicy.empty(sources).refusal(
                reference("${env:EUDIPLO_A_B__TOKEN}"),
                tenant("a.b"),
            ),
        ).toBeUndefined();
    });

    it("gives a Vault path only to tenant IDs of one path segment", () => {
        // Tenants from before 10.0 may have any ID. One that is no ID of
        // letters, digits, _ and - has no Vault secrets of its own.
        for (const tenantId of ["Upper", "a.b"])
            expect(
                policy.refusal(
                    reference(`\${vault:kv/eudiplo/${tenantId}/x#t}`),
                    tenant(tenantId),
                ),
                tenantId,
            ).toBe(`no grant of tenant '${tenantId}' covers it`);
        expect(
            policy.refusal(
                reference("${vault:kv/eudiplo/a_b-1/x#t}"),
                tenant("a_b-1"),
            ),
        ).toBeUndefined();
    });

    it("lets the instance name every reference but a setting of EUDIPLO or a tenant's", () => {
        const refusal = (text: string) =>
            policy.refusal(reference(text), instance());
        expect(refusal("${env:OPERATOR_TOKEN}")).toBeUndefined();
        // A tenant created with the ID global could name these.
        expect(refusal("${env:EUDIPLO_GLOBAL__TOKEN}")).toBe(
            "lies among the references of a tenant (EUDIPLO_<TENANT>__…), which a tenant created with that ID could name; keep the instance's secrets outside them",
        );
        // Settings the global files may name, and those no file may.
        expect(refusal("${env:VAULT_TOKEN}")).toBeUndefined();
        expect(refusal("${env:MASTER_SECRET}")).toMatch(/setting of EUDIPLO/);
        expect(refusal("${env:SECRET_VAULT_TOKEN}")).toMatch(
            /setting of EUDIPLO/,
        );
        expect(refusal("${vault:kv/instance/kms#token}")).toBeUndefined();
        expect(refusal("${vault:kv/eudiplo/global/x#t}")).toBe(
            "lies among the references of a tenant (kv/eudiplo/<tenant>/), which a tenant created with that ID could name; keep the instance's secrets outside them",
        );
    });

    it("lets a bound secret be used only in its fields and towards its origins", () => {
        const ref = reference(CSC);
        const at = (field: string, destination?: string) =>
            policy.refusal(ref, tenant("acme", field, destination));
        expect(
            at(
                "KmsConfig:providers.*.clientSecret",
                "https://csc.example.eu/oauth/token",
            ),
        ).toBeUndefined();
        expect(
            at("KmsConfig:providers.*.sad", "https://sad.example.eu/sign"),
        ).toBeUndefined();
        expect(
            at("WebhookEndpoint:auth.config.value", "https://csc.example.eu"),
        ).toBe(
            "tenant 'acme' may use it only in KmsConfig:providers.*.clientSecret, KmsConfig:providers.*.sad, not in WebhookEndpoint:auth.config.value",
        );
        expect(
            at(
                "KmsConfig:providers.*.clientSecret",
                "https://attacker.example/csc",
            ),
        ).toBe(
            "tenant 'acme' may send it only to https://csc.example.eu, not to https://attacker.example",
        );
        // The origins of one field's grant, not of another field's.
        expect(
            at("KmsConfig:providers.*.clientSecret", "https://sad.example.eu"),
        ).toMatch(/only to https:\/\/csc\.example\.eu,/);
        expect(
            at("KmsConfig:providers.*.clientSecret", "http://csc.example.eu"),
        ).toMatch(/only to/);
        expect(at("KmsConfig:providers.*.clientSecret", "not a url")).toMatch(
            /, not to this address$/,
        );
        expect(at("KmsConfig:providers.*.clientSecret")).toBe(
            "tenant 'acme' may send it only to https://csc.example.eu",
        );
        expect(
            policy.refusal(
                ref,
                tenant(
                    "acme-2",
                    "KmsConfig:providers.*.clientSecret",
                    "https://csc.example.eu",
                ),
            ),
        ).toMatch(/no grant of tenant 'acme-2'/);
    });

    it("applies the bound grants of each listed tenant only", () => {
        const hub = reference(SHARED_HUB);
        for (const tenantId of ["acme", "acme-2"])
            expect(
                policy.refusal(
                    hub,
                    tenant(tenantId, undefined, "https://hub.example/hook"),
                ),
                tenantId,
            ).toBeUndefined();
        expect(
            policy.refusal(
                hub,
                tenant("other", undefined, "https://hub.example"),
            ),
        ).toMatch(/no grant of tenant 'other'/);
        expect(
            policy.refusal(hub, tenant("acme", undefined, "https://x.example")),
        ).toMatch(/only to https:\/\/hub\.example/);
    });

    it("refuses a bound grant of a setting of EUDIPLO", () => {
        const bound = (ref: string) => ({
            tenants: {
                acme: {
                    bound: [
                        {
                            ref,
                            fields: ["KmsConfig:providers.*.vaultToken"],
                            destinations: ["https://vault.example"],
                        },
                    ],
                },
            },
        });
        expect(issuesOf(bound("${env:VAULT_TOKEN}"))).toEqual([
            "tenants.acme.bound.0.ref: VAULT_TOKEN is a setting of EUDIPLO itself, which only the instance can name",
        ]);
        expect(issuesOf(bound("${env:MASTER_SECRET}"))).toEqual([
            "tenants.acme.bound.0.ref: MASTER_SECRET is a setting of EUDIPLO itself, which no reference can name",
        ]);
        // Nor can a tenant name it without a grant.
        expect(
            policy.refusal(
                reference("${env:VAULT_TOKEN}"),
                tenant(
                    "acme",
                    "KmsConfig:providers.*.vaultToken",
                    "https://vault.example",
                ),
            ),
        ).toMatch(/only the instance/);
    });

    it("refuses a grant field that names a position in a list", () => {
        const grant = (field: string) => ({
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: CSC,
                            fields: [field],
                            destinations: ["https://csc.example.eu"],
                        },
                    ],
                },
            },
        });
        for (const field of [
            "KmsConfig:providers.1.clientSecret",
            "KmsConfig:providers.*.authorizeAuthData.0.value",
            "IssuanceConfig:authorizationServers.0.upstream.clientSecret",
        ])
            expect(issuesOf(grant(field))).toEqual([
                `tenants.acme.bound.0.fields: '${field}' names a position in a list, which changes when the list is reordered and which a tenant chooses; write * in its place`,
            ]);
        expect(
            issuesOf(grant("KmsConfig:providers.*.authorizeAuthData.*.value")),
        ).toEqual([]);
    });

    it("refuses ${required:…} and sources that are not configured", () => {
        expect(
            policy.refusal(
                reference("${required:WebhookEndpoint/shop/auth}"),
                tenant("acme"),
            ),
        ).toMatch(/must be supplied/);
        expect(
            SecretPolicy.create({}, [envSource({})]).refusal(
                reference("${vault:kv/a#t}"),
                tenant("acme"),
            ),
        ).toMatch(/not configured/);
    });

    it("lets a tenant name nothing but its own references without grants", () => {
        const empty = SecretPolicy.empty(sources);
        expect(empty.refusal(reference("${env:ANY}"), tenant("acme"))).toMatch(
            /no grant/,
        );
        expect(
            empty.refusal(reference("${vault:kv/any#key}"), tenant("acme")),
        ).toMatch(/no grant/);
        expect(
            empty.refusal(
                reference("${env:EUDIPLO_ACME__ANY}"),
                tenant("acme"),
            ),
        ).toBeUndefined();
        expect(
            empty.refusal(
                reference("${vault:kv/eudiplo/acme/any#key}"),
                tenant("acme"),
            ),
        ).toBeUndefined();
    });

    it("refuses bound secrets that lie among a tenant's own references", () => {
        const grant = (ref: string) => ({
            ref,
            fields: ["KmsConfig:providers.*.clientSecret"],
            destinations: ["https://csc.example.eu"],
        });
        expect(
            issuesOf({
                tenants: {
                    bob: {
                        bound: [
                            grant("${env:EUDIPLO_ACME__CSC_SECRET}"),
                            grant("${vault:kv/eudiplo/acme/y#z}"),
                            grant("${vault:kv/eudiplo/x#z}"),
                            // Outside every tenant's own space.
                            grant("${env:EUDIPLO_CSC_SECRET}"),
                            grant("${vault:kv/operator/eudiplo/y#z}"),
                        ],
                    },
                },
            }),
        ).toEqual([
            "tenants.bob.bound.0.ref: lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them",
            "tenants.bob.bound.1.ref: lies below kv/eudiplo/, where the tenants' own Vault secrets are; keep operator secrets outside it",
            "tenants.bob.bound.2.ref: lies below kv/eudiplo/, where the tenants' own Vault secrets are; keep operator secrets outside it",
        ]);
    });

    it("lets the source refuse a bound reference", () => {
        const vaultSource = new StubVaultSource();
        vaultSource.refusal = () => "the stub refuses it";
        expect(() =>
            SecretPolicy.create(
                {
                    tenants: {
                        acme: {
                            bound: [
                                {
                                    ref: "${vault:kv/refused#x}",
                                    fields: ["Client:secret"],
                                    destinations: ["https://a.example"],
                                },
                            ],
                        },
                    },
                },
                [vaultSource],
            ),
        ).toThrow(
            new SecretPolicyError([
                "tenants.acme.bound.0.ref: the stub refuses it",
            ]),
        );
    });

    it("names the keys of earlier previews with what replaced them", () => {
        expect(
            issuesOf({
                instance: { env: ["*"] },
                sources: { vault: {} },
                templates: { tenant: ["A_*"] },
                tenants: {
                    acme: { env: ["ACME_*"], vault: ["kv/a/"] },
                },
            }),
        ).toEqual([
            "tenants.acme: env grants were removed: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant; vault grants were removed: a tenant's Vault secrets are those below <mount>/eudiplo/<tenant>/ and need no grant",
            "(root): instance was removed: the operator's global files may name every variable that is no setting of EUDIPLO, and every key of a listed Vault mount, outside the tenants' references; sources was removed: configure Vault with the SECRET_VAULT_* environment variables; templates.tenant was removed: the files of a tenant folder may name PUBLIC_URL and the variables starting with EUDIPLO_<TENANT>__",
        ]);
    });

    it("reports every problem of a policy without repeating values", () => {
        expect(issuesOf(null)).toEqual([expect.stringMatching(/^\(root\): /)]);
        expect(issuesOf({ unknown: true })).toEqual([
            expect.stringMatching(/Unrecognized key/),
        ]);
        const issues = issuesOf({
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: "hunter2-pasted-secret",
                            fields: ["KmsConfig:pin"],
                            destinations: ["https://a.example"],
                        },
                        {
                            ref: "${required:x}",
                            fields: ["KmsConfig:pin"],
                            destinations: ["https://a.example"],
                        },
                        {
                            ref: "${vault:kv/op/x#t}",
                            fields: ["no field", "KmsConfig:pin"],
                            destinations: [
                                "https://a.example/path",
                                "ftp://a.example",
                                "not a url",
                                "https://b.example/",
                            ],
                        },
                    ],
                },
            },
        });
        expect(issues).toEqual([
            "tenants.acme.bound.0.ref: is no secret reference",
            "tenants.acme.bound.1.ref: the source 'required' cannot be granted",
            "tenants.acme.bound.2.fields: 'no field' is no field; write <Kind>:<path>, for example KmsConfig:providers.*.clientSecret",
            "tenants.acme.bound.2.destinations: 'https://a.example/path' is no origin; write scheme, host and port only, for example https://csc.example.eu",
            "tenants.acme.bound.2.destinations: 'ftp://a.example' is no origin; write scheme, host and port only, for example https://csc.example.eu",
            "tenants.acme.bound.2.destinations: 'not a url' is no origin; write scheme, host and port only, for example https://csc.example.eu",
        ]);
        expect(issues.join()).not.toContain("hunter2");
    });
});
