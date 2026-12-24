import { describe, expect, it } from "vitest";
import { parseSecretReference, type SecretReference } from "./config-values.js";
import {
    isOutboundSecretField,
    OUTBOUND_SECRET_FIELDS,
    outboundReferenceRefusal,
    SecretPolicy,
    type SecretUse,
    TENANT_VAULT_ROOT,
    tenantVaultPath,
    secretIdentity,
    secretSourceIdentity,
} from "./secret-policy.js";
import {
    EnvSecretRules,
    parseVaultMounts,
    VaultSecretRules,
} from "./secret-sources.js";

/*
 * The policy rules as the CLI uses them: without the settings of EUDIPLO
 * itself and without a read. The backend's specs cover the same rules
 * through its sources (apps/backend/src/platform/secrets).
 */
const sources = [
    new EnvSecretRules(new Map()),
    new VaultSecretRules({ kv: { version: 2 }, old: { version: 1 } }),
];

const reference = (text: string): SecretReference => {
    const parsed = parseSecretReference(text);
    if (!parsed?.ok) throw new Error(`no reference: ${text}`);
    return parsed.reference;
};

/** A field of a tenant that may name the tenant's own references. */
const kmsCredential = (tenantId: string): SecretUse => ({
    scope: { type: "tenant", tenantId },
    field: "KmsConfig:providers.*.clientSecret",
    destination: "https://csc.example/token",
});

/** A field that sends its value to an address the resource names. */
const webhook = (tenantId: string): SecretUse => ({
    scope: { type: "tenant", tenantId },
    field: "WebhookEndpoint:auth.config.value",
    destination: "https://shop.example/hook",
});

const instance: SecretUse = {
    scope: { type: "instance" },
    field: "KmsConfig:providers.*.clientSecret",
    destination: "https://csc.example/token",
};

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
            tenants: {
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
                kmsCredential("acme"),
            ),
        ).toBeUndefined();
        expect(
            SecretPolicy.empty(sources).refusal(
                reference("${env:EUDIPLO_ACME_SHOP__KEY}"),
                kmsCredential("acme-shop"),
            ),
        ).toBeUndefined();
    });

    it("refuses other variables and points to the tenant's prefix", () => {
        expect(
            policy.refusal(reference("${env:ACME_SHOP}"), kmsCredential("acme")),
        ).toBe(
            "no grant of tenant 'acme' covers it; name a variable starting with EUDIPLO_ACME__, which is the tenant's own",
        );
        // Another tenant's prefix, also one that starts with this one's ID.
        expect(
            policy.refusal(
                reference("${env:EUDIPLO_ACME_SHOP__KEY}"),
                kmsCredential("acme"),
            ),
        ).toContain("no grant of tenant 'acme' covers it");
        expect(
            policy.refusal(
                reference("${env:EUDIPLO_ACME__KEY}"),
                kmsCredential("acme-shop"),
            ),
        ).toContain("no grant of tenant 'acme-shop' covers it");
    });

    it("gives no prefix to a tenant whose namespaces withhold it", () => {
        const shared = SecretPolicy.empty(sources, { prefix: () => undefined });
        expect(
            shared.refusal(
                reference("${env:EUDIPLO_ACME__SHOP}"),
                kmsCredential("acme"),
            ),
        ).toBe("no grant of tenant 'acme' covers it");
    });

    it("allows the tenant's own Vault path of every listed mount", () => {
        expect(
            policy.refusal(
                reference("${vault:kv/eudiplo/acme/shop#key}"),
                kmsCredential("acme"),
            ),
        ).toBeUndefined();
        expect(
            policy.refusal(
                reference("${vault:kv/eudiplo/acme/a/b#key@3}"),
                kmsCredential("acme"),
            ),
        ).toBeUndefined();
        expect(
            policy.refusal(
                reference("${vault:old/eudiplo/acme/shop#key}"),
                kmsCredential("acme"),
            ),
        ).toBeUndefined();
    });

    it("tells a tenant's own references from every other", () => {
        for (const own of [
            "${env:EUDIPLO_ACME__SHOP_TOKEN}",
            // Also the part kept to private keys, which no other field names.
            "${env:EUDIPLO_ACME__KEY_ROOT}",
            "${vault:kv/eudiplo/acme/shop#key}",
            "${vault:old/eudiplo/acme/a/b#key}",
        ])
            expect(policy.isTenantsOwn(reference(own), "acme")).toBe(true);
        for (const other of [
            "${env:EUDIPLO_BETA__SHOP_TOKEN}",
            "${env:EUDIPLO_ACME_SHOP_TOKEN}",
            "${env:SHOP_TOKEN}",
            "${vault:kv/eudiplo/beta/shop#key}",
            "${vault:kv/eudiplo/acme2/shop#key}",
            "${vault:kv/operator/kms#token}",
        ])
            expect(policy.isTenantsOwn(reference(other), "acme")).toBe(false);
        // A tenant whose ID is no path segment has no Vault secrets.
        expect(
            policy.isTenantsOwn(
                reference("${vault:kv/eudiplo/a/b/shop#key}"),
                "a/b",
            ),
        ).toBe(false);
    });

    it("refuses another tenant's Vault path and other paths with the hint", () => {
        const hint =
            "no grant of tenant 'acme' covers it; name a secret below kv/eudiplo/acme/, which is the tenant's own";
        expect(
            policy.refusal(
                reference("${vault:kv/eudiplo/beta/shop#key}"),
                kmsCredential("acme"),
            ),
        ).toBe(hint);
        // A tenant whose ID starts with this one's.
        expect(
            policy.refusal(
                reference("${vault:kv/eudiplo/acme-shop/x#key}"),
                kmsCredential("acme"),
            ),
        ).toBe(hint);
        expect(
            policy.refusal(reference("${vault:kv/shop#key}"), kmsCredential("acme")),
        ).toBe(hint);
        expect(
            policy.refusal(
                reference("${vault:kv/acme/eudiplo/acme/x#key}"),
                kmsCredential("acme"),
            ),
        ).toBe(hint);
    });

    it("refuses unlisted mounts and versions of a KV v1 mount", () => {
        expect(
            policy.refusal(
                reference("${vault:sys/eudiplo/acme/x#key}"),
                kmsCredential("acme"),
            ),
        ).toBe("'sys' is no KV mount this instance lists for references");
        expect(
            policy.refusal(
                reference("${vault:old/eudiplo/acme/b#c@2}"),
                kmsCredential("acme"),
            ),
        ).toBe("'old' is a KV version 1 mount, which keeps no versions");
    });

    it("refuses a source the instance does not configure", () => {
        expect(
            SecretPolicy.empty([new EnvSecretRules(new Map())]).refusal(
                reference("${vault:kv/eudiplo/acme/x#key}"),
                kmsCredential("acme"),
            ),
        ).toBe("the source 'vault' is not configured on this instance");
    });

    it("lets the instance name any variable and any key of a listed mount outside the tenants' space", () => {
        const empty = SecretPolicy.empty(sources);
        for (const text of [
            "${env:OPERATOR_CSC}",
            "${env:EUDIPLO_CSC}",
            "${vault:kv/operator/csc#secret}",
            "${vault:kv/eudiplo#secret}",
            "${vault:old/anything#key}",
        ])
            expect(empty.refusal(reference(text), instance)).toBeUndefined();
        expect(empty.refusal(reference("${vault:sys/a#b}"), instance)).toBe(
            "'sys' is no KV mount this instance lists for references",
        );
    });

    it("refuses the instance a reference in the space of a tenant, even one that does not exist yet", () => {
        const empty = SecretPolicy.empty(sources);
        for (const text of [
            "${env:EUDIPLO_ACME__CSC}",
            "${env:EUDIPLO_GLOBAL__KEY_D}",
        ])
            expect(empty.refusal(reference(text), instance)).toBe(
                "lies among the references of a tenant (EUDIPLO_<TENANT>__…), which a tenant created with that ID could name; keep the instance's secrets outside them",
            );
        for (const text of [
            "${vault:kv/eudiplo/acme/csc#secret@2}",
            "${vault:kv/eudiplo/global/csc#secret}",
        ])
            expect(empty.refusal(reference(text), instance)).toBe(
                "lies among the references of a tenant (kv/eudiplo/<tenant>/), which a tenant created with that ID could name; keep the instance's secrets outside them",
            );
    });

    it("refuses the settings of EUDIPLO to the instance as to tenants", () => {
        const withSettings = SecretPolicy.empty([
            new EnvSecretRules(
                new Map([
                    ["MASTER_SECRET", "none"],
                    ["S3_SECRET", "global"],
                ]),
            ),
        ]);
        expect(
            withSettings.refusal(reference("${env:MASTER_SECRET}"), instance),
        ).toBe(
            "MASTER_SECRET is a setting of EUDIPLO itself, which no reference can name",
        );
        expect(
            withSettings.refusal(reference("${env:S3_SECRET}"), instance),
        ).toBeUndefined();
        expect(
            withSettings.refusal(reference("${env:S3_SECRET}"), kmsCredential("acme")),
        ).toBe(
            "S3_SECRET is a setting of EUDIPLO itself, which only the instance can name",
        );
    });

    it("limits a bound grant to its fields and destinations", () => {
        const csc = reference("${env:SHARED_CSC}");
        const kmsUse = (destination: string): SecretUse => ({
            scope: { type: "tenant", tenantId: "beta" },
            field: "KmsConfig:providers.*.clientSecret",
            destination,
        });
        expect(
            policy.refusal(csc, kmsUse("https://csc.example/token")),
        ).toBeUndefined();
        expect(policy.refusal(csc, kmsUse("https://evil.example/token"))).toBe(
            "tenant 'beta' may send it only to https://csc.example, not to https://evil.example",
        );
        expect(policy.refusal(csc, webhook("beta"))).toBe(
            "tenant 'beta' may use it only in KmsConfig:providers.*.clientSecret, not in WebhookEndpoint:auth.config.value",
        );
        // Another tenant has no grant for it.
        expect(policy.refusal(csc, kmsCredential("acme"))).toContain(
            "no grant of tenant 'acme' covers it",
        );
    });

    it("reads a grant's destinations as origins, as a tenant's secret does", () => {
        const grant = (destinations: string[]) =>
            SecretPolicy.create(
                {
                    tenants: {
                        beta: {
                            bound: [
                                {
                                    ref: "${env:SHARED_CSC}",
                                    fields: ["KmsConfig:providers.*.clientSecret"],
                                    destinations,
                                },
                            ],
                        },
                    },
                },
                sources,
            );
        const use: SecretUse = {
            scope: { type: "tenant", tenantId: "beta" },
            field: "KmsConfig:providers.*.clientSecret",
            destination: "https://csc.example/token",
        };
        // Written with capitals, the default port or a trailing slash.
        for (const destination of [
            "https://CSC.example",
            "https://csc.example:443",
            "https://csc.example/",
        ])
            expect(
                grant([destination]).refusal(
                    reference("${env:SHARED_CSC}"),
                    use,
                ),
                destination,
            ).toBeUndefined();
        expect(
            grant(["https://csc.example:8443"]).refusal(
                reference("${env:SHARED_CSC}"),
                use,
            ),
        ).toBe(
            "tenant 'beta' may send it only to https://csc.example:8443, not to https://csc.example",
        );
        // More than an origin is refused, as for a tenant's secret.
        expect(
            issuesOf({
                tenants: {
                    beta: {
                        bound: [
                            {
                                ref: "${env:SHARED_CSC}",
                                fields: ["KmsConfig:providers.*.clientSecret"],
                                destinations: [
                                    "https://user@csc.example",
                                    "https://csc.example?",
                                ],
                            },
                        ],
                    },
                },
            }),
        ).toEqual([
            "tenants.beta.bound.0.destinations: 'https://user@csc.example' is no origin; write scheme, host and port only, for example https://crm.example",
            "tenants.beta.bound.0.destinations: 'https://csc.example?' is no origin; write scheme, host and port only, for example https://crm.example",
        ]);
    });

    it("refuses ${required:…} in every scope", () => {
        expect(
            policy.refusal(reference("${required:shop-key}"), instance),
        ).toBe(
            "${required:…} marks a value that must be supplied and has none",
        );
    });
});

describe("references in fields that send their value out", () => {
    const outbound = (field: string, destination?: string): SecretUse => ({
        scope: { type: "tenant", tenantId: "acme" },
        field,
        ...(destination ? { destination } : {}),
    });
    const granted = SecretPolicy.create(
        {
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: "${env:SHARED_HOOK_KEY}",
                            fields: ["WebhookEndpoint:auth.config.value"],
                            destinations: ["https://shop.example"],
                        },
                    ],
                },
            },
        },
        sources,
    );

    it.each(OUTBOUND_SECRET_FIELDS)(
        "refuses the tenant's own references in %s and points to a secret",
        (field) => {
            for (const text of [
                "${env:EUDIPLO_ACME__HOOK_KEY}",
                "${vault:kv/eudiplo/acme/hook#key}",
            ]) {
                const reason = granted.refusal(
                    reference(text),
                    outbound(field, "https://shop.example/hook"),
                );
                expect(reason).toBe(outboundReferenceRefusal(field));
                expect(reason).toContain('{ "secretRef": "<id>" }');
            }
        },
    );

    it("keeps an operator secret a bound grant gives the tenant", () => {
        expect(
            granted.refusal(
                reference("${env:SHARED_HOOK_KEY}"),
                outbound(
                    "WebhookEndpoint:auth.config.value",
                    "https://shop.example/hook",
                ),
            ),
        ).toBeUndefined();
    });

    it("points to a secret, not to the tenant's variables, for an ungranted reference", () => {
        expect(
            granted.refusal(
                reference("${env:OTHER_KEY}"),
                outbound("AttributeProvider:auth.config.value"),
            ),
        ).toBe(
            'no grant of tenant \'acme\' covers it; name a secret of the tenant instead: { "secretRef": "<id>" }',
        );
    });

    it("lets a secret of the tenant read the same source for the field", () => {
        for (const field of OUTBOUND_SECRET_FIELDS)
            expect(
                granted.ownRefusal(
                    reference("${env:EUDIPLO_ACME__HOOK_KEY}"),
                    "acme",
                    [field],
                ),
            ).toBeUndefined();
    });

    it("leaves the fields that send nothing to the resource's address as they are", () => {
        expect(isOutboundSecretField("Client:secret")).toBe(false);
        expect(isOutboundSecretField("Secret:source.value")).toBe(false);
        expect(
            isOutboundSecretField("KmsConfig:providers.*.clientSecret"),
        ).toBe(false);
        expect(
            granted.refusal(
                reference("${env:EUDIPLO_ACME__CLIENT}"),
                outbound("Client:secret"),
            ),
        ).toBeUndefined();
    });
});

describe("SecretPolicy file content", () => {
    it("accepts a file with bound grants only", () => {
        expect(
            issuesOf({
                $schema: "https://example/secret-policy.json",
                tenants: {
                    beta: {
                        bound: [
                            {
                                ref: "${vault:kv/operator/csc#secret}",
                                fields: ["KmsConfig:providers.*.clientSecret"],
                                destinations: ["https://csc.example"],
                            },
                        ],
                    },
                },
            }),
        ).toEqual([]);
        expect(issuesOf({})).toEqual([]);
    });

    it("refuses bound references inside a tenant's own space", () => {
        const bound = (ref: string) => ({
            tenants: {
                beta: {
                    bound: [
                        {
                            ref,
                            fields: ["KmsConfig:providers.*.clientSecret"],
                            destinations: ["https://csc.example"],
                        },
                    ],
                },
            },
        });
        expect(issuesOf(bound("${env:EUDIPLO_ACME__CSC}"))).toEqual([
            "tenants.beta.bound.0.ref: lies inside the variables of a tenant (EUDIPLO_<TENANT>__), which that tenant can name; use a name outside them",
        ]);
        expect(issuesOf(bound("${vault:kv/eudiplo/acme/csc#secret}"))).toEqual(
            [
                "tenants.beta.bound.0.ref: lies below kv/eudiplo/, where the tenants' own Vault secrets are; keep operator secrets outside it",
            ],
        );
        // Names that hold no tenant's namespace stay allowed.
        expect(issuesOf(bound("${env:EUDIPLO_CSC}"))).toEqual([]);
        expect(issuesOf(bound("${vault:kv/operator/eudiplo#csc}"))).toEqual([]);
    });

    it("refuses what the sources refuse and malformed grants", () => {
        expect(
            issuesOf({
                tenants: {
                    beta: {
                        bound: [
                            {
                                ref: "${vault:sys/csc#secret}",
                                fields: ["KmsConfig:providers.0.clientSecret"],
                                destinations: ["https://csc.example/token"],
                            },
                        ],
                    },
                },
            }),
        ).toEqual([
            "tenants.beta.bound.0.ref: 'sys' is no KV mount this instance lists for references",
        ]);
        expect(
            issuesOf({
                tenants: {
                    beta: {
                        bound: [
                            {
                                ref: "${env:SHARED_CSC}",
                                fields: ["KmsConfig:providers.0.clientSecret"],
                                destinations: ["https://csc.example/token"],
                            },
                        ],
                    },
                },
            }),
        ).toEqual([
            "tenants.beta.bound.0.fields: 'KmsConfig:providers.0.clientSecret' names a position in a list, which changes when the list is reordered and which a tenant chooses; write * in its place",
            "tenants.beta.bound.0.destinations: 'https://csc.example/token' is no origin; write scheme, host and port only, for example https://crm.example",
        ]);
    });

    it.each([
        [{ instance: { env: ["OPERATOR_*"] } }, "(root): instance was removed"],
        [
            { sources: { vault: { address: "https://vault.example" } } },
            "(root): sources was removed: configure Vault with the SECRET_VAULT_* environment variables",
        ],
        [
            { tenants: { acme: { env: ["ACME_*"] } } },
            "tenants.acme: env grants were removed: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant",
        ],
        [
            { tenants: { acme: { vault: ["kv/acme/"] } } },
            "tenants.acme: vault grants were removed: a tenant's Vault secrets are those below <mount>/eudiplo/<tenant>/ and need no grant",
        ],
        [
            { templates: { tenant: ["SHOP_*"] } },
            "(root): templates.tenant was removed",
        ],
    ])("names what replaced a removed key (%j)", (input, message) => {
        const issues = issuesOf(input);
        expect(issues).toHaveLength(1);
        expect(issues[0]).toContain(message);
    });

    it("reports other unknown keys as unknown", () => {
        const issues = issuesOf({ tenants: { acme: { other: true } } });
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatch(/^tenants\.acme: .*other/);
    });
});

describe("tenantVaultPath", () => {
    it("is eudiplo/<tenant>/ for a tenant ID of the pattern", () => {
        expect(TENANT_VAULT_ROOT).toBe("eudiplo/");
        expect(tenantVaultPath("acme")).toBe("eudiplo/acme/");
        expect(tenantVaultPath("acme-shop_1")).toBe("eudiplo/acme-shop_1/");
    });

    it("is undefined for an ID that is no single path segment", () => {
        for (const id of ["", "Acme", "acme/beta", "..", "-acme"])
            expect(tenantVaultPath(id)).toBeUndefined();
    });

    it("gives a tenant with such an ID no Vault secrets of its own", () => {
        expect(
            SecretPolicy.empty(sources).refusal(
                reference("${vault:kv/eudiplo/Acme/x#key}"),
                kmsCredential("Acme"),
            ),
        ).toBe("no grant of tenant 'Acme' covers it");
    });
});

describe("grants for every tenant", () => {
    it("refuses tenants[\"*\"], which earlier previews used for every tenant", () => {
        expect(
            issuesOf({
                tenants: {
                    "*": {
                        bound: [
                            {
                                ref: "${env:OPERATOR_TOKEN}",
                                fields: ["WebhookEndpoint:auth.config.value"],
                                destinations: ["https://crm.example"],
                            },
                        ],
                    },
                },
            }),
        ).toEqual([
            "tenants.*: grants for every tenant were removed: each tenant's own references need no grant; give bound grants per tenant",
        ]);
    });
});

describe("parseVaultMounts", () => {
    it("reads <mount>:<version> entries separated by commas", () => {
        expect(parseVaultMounts("kv:2")).toEqual({ kv: { version: 2 } });
        expect(parseVaultMounts(" kv:2, legacy:1 ,")).toEqual({
            kv: { version: 2 },
            legacy: { version: 1 },
        });
    });

    it.each(["kv", "kv:3", "kv/a:2", ":2"])("refuses the entry %s", (text) => {
        expect(() => parseVaultMounts(text)).toThrow(
            `'${text}' is no KV mount; write <mount>:<version> with version 1 or 2, for example kv:2`,
        );
    });

    it("refuses an empty list", () => {
        expect(() => parseVaultMounts(" , ")).toThrow(
            "list at least one KV mount, for example kv:2",
        );
    });
});

describe("the tenant's key namespace", () => {
    const policy = SecretPolicy.create(
        {
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: "${env:OPERATOR_D}",
                            fields: ["WebhookEndpoint:auth.config.value"],
                            destinations: ["https://shop.example"],
                        },
                    ],
                },
            },
        },
        sources,
    );
    const use = (field: string): SecretUse => ({
        scope: { type: "tenant", tenantId: "acme" },
        field,
        destination: "https://shop.example/hook",
    });
    const jwkD = use("KeyChain:keySource.jwk.d");
    const activeD = use("KeyChain:keySource.activeJwk.d");
    const otherFields = [
        "WebhookEndpoint:auth.config.value",
        "Client:secret",
        "KmsConfig:providers.*.clientSecret",
    ];

    it("keeps the key variables and Vault paths to a key chain's d", () => {
        for (const ref of [
            "${env:EUDIPLO_ACME__KEY_D}",
            "${vault:kv/eudiplo/acme/keys/signing#d}",
        ]) {
            for (const field of otherFields) {
                expect(policy.refusal(reference(ref), use(field))).toBe(
                    `tenant 'acme' keeps it to the private keys of key chains (KeyChain:keySource.*.d), not ${field}`,
                );
            }
        }
    });

    it("lets a key chain's d name the key variables and Vault paths", () => {
        for (const ref of [
            "${env:EUDIPLO_ACME__KEY_D}",
            "${vault:kv/eudiplo/acme/keys/signing#d}",
            "${vault:old/eudiplo/acme/keys#d}",
        ]) {
            expect(policy.refusal(reference(ref), jwkD)).toBeUndefined();
            expect(policy.refusal(reference(ref), activeD)).toBeUndefined();
        }
    });

    it("refuses a d that names anything outside the key namespace, with the hint", () => {
        const envHint =
            "a key chain's private key is kept among the tenant's keys: name a variable starting with EUDIPLO_ACME__KEY_";
        // A non-key own variable.
        expect(
            policy.refusal(reference("${env:EUDIPLO_ACME__SHOP}"), jwkD),
        ).toBe(envHint);
        // A bound reference, which no grant can give to d.
        expect(policy.refusal(reference("${env:OPERATOR_D}"), jwkD)).toBe(
            envHint,
        );
        // Another tenant's key variable.
        expect(
            policy.refusal(reference("${env:EUDIPLO_BETA__KEY_D}"), activeD),
        ).toBe(envHint);
        // A Vault path of the tenant outside keys/.
        expect(
            policy.refusal(
                reference("${vault:kv/eudiplo/acme/shop#d}"),
                jwkD,
            ),
        ).toBe(
            "a key chain's private key is kept among the tenant's keys: name a secret below kv/eudiplo/acme/keys/",
        );
        expect(
            policy.refusal(
                reference("${vault:kv/eudiplo/acme/keysafe#d}"),
                activeD,
            ),
        ).toBe(
            "a key chain's private key is kept among the tenant's keys: name a secret below kv/eudiplo/acme/keys/",
        );
    });

    it("gives the instance no key namespace", () => {
        const instanceUse = (field: string): SecretUse => ({
            scope: { type: "instance" },
            field,
            destination: "https://csc.example/token",
        });
        for (const field of [
            "KmsConfig:providers.*.clientSecret",
            "KeyChain:keySource.jwk.d",
        ])
            expect(
                policy.refusal(reference("${env:OPERATOR_D}"), instanceUse(field)),
            ).toBeUndefined();
    });

    it("refuses a bound grant of a key chain's private key", () => {
        const grantOf = (field: string) => ({
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: "${env:OPERATOR_D}",
                            fields: [field],
                            destinations: ["https://acme.example"],
                        },
                    ],
                },
            },
        });
        for (const field of [
            "KeyChain:keySource.*.d",
            "KeyChain:keySource.jwk.d",
            "KeyChain:keySource.activeJwk.d",
            "KeyChain:*.*.d",
            "KeyChain:keySource.jwk.*",
        ])
            expect(issuesOf(grantOf(field))).toEqual([
                `tenants.acme.bound.0.fields: '${field}': a key chain's private key cannot be granted; name one of the tenant's keys, EUDIPLO_<TENANT>__KEY_… or <mount>/eudiplo/<tenant>/keys/`,
            ]);
        for (const field of [
            "KeyChain:keySource.jwk.x",
            "KeyChain:keySource.jwk.d.x",
            "WebhookEndpoint:auth.config.value",
        ])
            expect(issuesOf(grantOf(field))).toEqual([]);
    });
});

describe("secretSourceIdentity", () => {
    const identityOf = (text: string) => {
        const parsed = parseSecretReference(text);
        if (!parsed?.ok) throw new Error(text);
        return secretIdentity(parsed.reference);
    };

    it("matches the identity of the reference the source reads", () => {
        expect(
            secretSourceIdentity({ type: "env", name: "EUDIPLO_ACME__TOKEN" }),
        ).toBe(identityOf("${env:EUDIPLO_ACME__TOKEN}"));
        expect(
            secretSourceIdentity({
                type: "vault",
                mount: "kv",
                path: "eudiplo/acme/crm",
                key: "token",
                version: 3,
            }),
        ).toBe(identityOf("${vault:kv/eudiplo/acme/crm#token@1}"));
    });

    it("is undefined for a stored secret and a source of another shape", () => {
        expect(secretSourceIdentity({ type: "stored" })).toBeUndefined();
        expect(secretSourceIdentity({ type: "env" })).toBeUndefined();
        expect(secretSourceIdentity(undefined)).toBeUndefined();
    });
});
