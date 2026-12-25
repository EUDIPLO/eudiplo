import { BadRequestException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryKmsTenantProviderStore } from "../../../../test/key/kms-tenant-provider.store.fake.js";
import { stubSecretReferences } from "../../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../../test/secrets/tenant-secret-test-store.js";
import { SecretFieldValues } from "../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { SecretUsage } from "../../../platform/secrets/tenant-secrets/application/secret-usage.js";
import type { KmsConfig } from "../schemas/kms-config.schema.js";
import { parseRawKmsConfig } from "../schemas/kms-config.schema.js";
import { KMS_REDACTED_SECRET } from "./kms-config-secrets.js";
import {
    KmsTenantConfigService,
    kmsProvidersNaming,
} from "./kms-tenant-config.service.js";
import type { KmsTenantProviderStore } from "./kms-tenant-provider.store.js";

const TOKEN_FIELD = "KmsConfig:providers.*.vaultToken" as const;

/** A tenant provider whose token names the secret `vault-token`. */
const named = (vaultUrl = "https://vault.acme.example"): KmsConfig => ({
    providers: [
        {
            id: "vault",
            type: "vault",
            vaultUrl,
            vaultToken: { secretRef: "vault-token" },
        },
    ],
});

describe("KMS credentials that name a secret of the tenant", () => {
    let store: InMemoryKmsTenantProviderStore;
    let secrets: ReturnType<typeof memorySecretStore>;
    let usage: SecretUsage;
    let service: KmsTenantConfigService;

    beforeEach(() => {
        store = new InMemoryKmsTenantProviderStore();
        secrets = memorySecretStore();
        usage = new SecretUsage();
        const { secrets: references } = stubSecretReferences();
        service = new KmsTenantConfigService(
            store as unknown as KmsTenantProviderStore,
            {
                getTenantFile: async (tenantId: string) =>
                    (await store.read(tenantId)).config,
                getConfig: async () => ({ providers: [] }),
                getCatalogue: () => ({ providers: [] }),
                invalidateTenantCache: vi.fn(),
                // Placeholders resolved: the configuration as written.
                resolveTenantConfig: (config: unknown) => config,
            } as never,
            { invalidateTenant: vi.fn() } as never,
            references,
            new SecretFieldValues(secrets.repo, references),
            usage,
        );
    });

    const putSecret = (overrides: Record<string, unknown> = {}) =>
        secrets.put(
            "acme",
            "vault-token",
            {
                source: { type: "stored" },
                uses: [TOKEN_FIELD],
                destinations: ["https://vault.acme.example"],
                ...overrides,
            },
            "s.token",
        );

    it("accepts the schema's secretRef form in every credential field", () => {
        const parsed = parseRawKmsConfig({
            providers: [
                {
                    id: "http",
                    type: "http",
                    baseUrl: "https://kms.example",
                    auth: { type: "bearer", token: { secretRef: "kms-key" } },
                },
                {
                    id: "csc",
                    type: "csc",
                    baseUrl: "https://csc.example",
                    tokenUrl: "https://csc.example/token",
                    clientId: "eudiplo",
                    clientSecret: { secretRef: "csc-secret" },
                    sad: { secretRef: "csc-sad" },
                },
            ],
        });
        expect(parsed.providers[0]).toMatchObject({
            auth: { token: { secretRef: "kms-key" } },
        });
        expect(() =>
            parseRawKmsConfig({
                providers: [
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl: "https://vault.example",
                        vaultToken: { secretRef: "Not An Id" },
                    },
                ],
            }),
        ).toThrow(BadRequestException);
    });

    it("stores a provider whose credential names a secret meant for its field and address", async () => {
        putSecret();

        await service.saveTenantConfig("acme", named());

        expect((await store.read("acme")).config).toEqual(named());
    });

    it.each([
        ["the tenant has no such secret", () => undefined, "has no secret"],
        [
            "its uses do not list the field",
            () => putSecret({ uses: ["KmsConfig:providers.*.sad"] }),
            "refused",
        ],
        [
            "its destinations do not list the address",
            () => putSecret({ destinations: ["https://other.example"] }),
            "refused",
        ],
    ])(
        "refuses the write when %s, also from the operator's file",
        async (_, arrange, reason) => {
            arrange();

            for (const writer of [{}, { operator: true }]) {
                await expect(
                    service.saveTenantConfig("acme", named(), writer),
                ).rejects.toThrow(
                    new RegExp(
                        `providers\\[0\\] \\('vault'\\)\\.vaultToken: .*${reason}`,
                    ),
                );
            }
            expect((await store.read("acme")).config).toBeNull();
        },
    );

    it("returns the credential as written, not as <redacted>", async () => {
        putSecret();
        await service.saveTenantConfig("acme", named());

        const view = await service.getTenantConfigView("acme");

        expect(view?.providers[0]).toMatchObject({
            vaultToken: { secretRef: "vault-token" },
        });
        expect(JSON.stringify(view)).not.toContain(KMS_REDACTED_SECRET);
    });

    it("lets the address change when the secret allows the new one, without <redacted>", async () => {
        putSecret({
            destinations: [
                "https://vault.acme.example",
                "https://vault2.acme.example",
            ],
        });
        await service.saveTenantConfig("acme", named());

        await service.updateTenantConfig(
            "acme",
            named("https://vault2.acme.example"),
        );

        expect((await store.read("acme")).config).toEqual(
            named("https://vault2.acme.example"),
        );
        await expect(
            service.updateTenantConfig(
                "acme",
                named("https://vault3.acme.example"),
            ),
        ).rejects.toThrow(/vaultToken: secret 'vault-token' is refused/);
    });

    it("lists the providers that name a secret as its users", async () => {
        putSecret();
        await service.saveTenantConfig("acme", named());

        expect(await usage.usedBy("acme", "vault-token")).toEqual([
            {
                kind: "KmsConfig",
                id: "vault",
                description: "KMS provider 'vault'",
            },
        ]);
        expect(await usage.usedBy("acme", "other")).toEqual([]);
        expect(await usage.usedBy("globex", "vault-token")).toEqual([]);
    });

    it("finds a secret named in a nested credential", () => {
        expect(
            kmsProvidersNaming(
                {
                    providers: [
                        {
                            id: "csc",
                            type: "csc",
                            baseUrl: "https://csc.example",
                            tokenUrl: "https://csc.example/token",
                            clientId: "eudiplo",
                            clientSecret: "plain",
                            useAuthorizeEndpoint: true,
                            authorizeAuthData: [
                                { id: "PIN", value: { secretRef: "pin" } },
                            ],
                        },
                    ],
                } as KmsConfig,
                "pin",
            ).map((user) => user.id),
        ).toEqual(["csc"]);
    });

    it("keeps a named secret sent back as <redacted> only for an address the secret allows", async () => {
        putSecret();
        await service.saveTenantConfig("acme", named());
        const redacted = (vaultUrl: string) =>
            ({
                providers: [
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl,
                        vaultToken: KMS_REDACTED_SECRET,
                    },
                ],
            }) as KmsConfig;

        await expect(
            service.updateTenantConfig(
                "acme",
                redacted("https://vault2.acme.example"),
            ),
        ).rejects.toThrow(/vaultToken: secret 'vault-token' is refused/);
        expect((await store.read("acme")).config).toEqual(named());
    });

    it("refuses a PKCS#11 provider, also one whose PIN names a secret: only the global kms.json holds pkcs11", async () => {
        const hsm = {
            providers: [
                {
                    id: "hsm",
                    type: "pkcs11",
                    library: "/usr/lib/softhsm/libsofthsm2.so",
                    slot: "0",
                    pin: { secretRef: "hsm-pin" },
                },
            ],
        } as KmsConfig;
        await expect(
            service.saveTenantConfig("acme", hsm, { operator: true }),
        ).rejects.toThrow(/providers\[0\] \('hsm'\) is a pkcs11 provider/);
        expect((await store.read("acme")).config).toBeNull();
    });

    describe("the address that receives the token of a client secret", () => {
        const SECRET_FIELD = "KmsConfig:providers.*.auth.clientSecret" as const;
        /** A provider whose OAuth client secret names `kms-oauth`. */
        const oauth = (baseUrl: string, id = "remote"): KmsConfig =>
            ({
                providers: [
                    {
                        id,
                        type: "http",
                        baseUrl,
                        auth: {
                            type: "oauth2-client-credentials",
                            tokenUrl: "https://idp.acme.example/token",
                            clientId: "eudiplo",
                            clientSecret: { secretRef: "kms-oauth" },
                        },
                    },
                ],
            }) as unknown as KmsConfig;
        const putOauthSecret = (destinations: string[]) =>
            secrets.put(
                "acme",
                "kms-oauth",
                {
                    source: { type: "stored" },
                    uses: [SECRET_FIELD],
                    destinations,
                },
                "oauth-secret",
            );

        it("refuses a provider that sends the token to an address the secret does not allow", async () => {
            putOauthSecret(["https://idp.acme.example"]);

            await expect(
                service.saveTenantConfig(
                    "acme",
                    oauth("https://attacker.example"),
                ),
            ).rejects.toThrow(
                /providers\[0\] \('remote'\)\.auth\.clientSecret: the token obtained with it is sent to baseUrl, and secret 'kms-oauth' is refused: it may be sent only to https:\/\/idp\.acme\.example, not to https:\/\/attacker\.example/,
            );
            expect((await store.read("acme")).config).toBeNull();
        });

        it("leaves the address to a writer that manages the tenant's secrets", async () => {
            putOauthSecret(["https://idp.acme.example"]);

            // secrets:manage decides where a secret is sent, and a bundle
            // that tenant:admin imports applies as its plan showed.
            await service.saveTenantConfig(
                "acme",
                oauth("https://kms.acme.example"),
                { managesSecrets: true },
            );

            expect((await store.read("acme")).config).toEqual(
                oauth("https://kms.acme.example"),
            );
        });

        it("stores the provider when the secret allows both addresses", async () => {
            putOauthSecret([
                "https://idp.acme.example",
                "https://kms.acme.example",
            ]);

            await service.saveTenantConfig(
                "acme",
                oauth("https://kms.acme.example"),
            );

            expect((await store.read("acme")).config).toEqual(
                oauth("https://kms.acme.example"),
            );
        });

        it("keeps a stored provider as it is, and refuses to move it or to copy its secret", async () => {
            // Stored before the token's address was checked.
            putOauthSecret(["https://idp.acme.example"]);
            await service.saveTenantConfig(
                "acme",
                oauth("https://kms.acme.example"),
                { operator: true },
            );

            await service.saveTenantConfig(
                "acme",
                oauth("https://kms.acme.example"),
            );
            await expect(
                service.saveTenantConfig(
                    "acme",
                    oauth("https://attacker.example"),
                ),
            ).rejects.toThrow(/sent to baseUrl/);
            await expect(
                service.saveTenantConfig("acme", {
                    providers: [
                        ...oauth("https://kms.acme.example").providers,
                        ...oauth("https://attacker.example", "copy").providers,
                    ],
                }),
            ).rejects.toThrow(
                /providers\[1\] \('copy'\)\.auth\.clientSecret: the token obtained with it is sent to baseUrl/,
            );
        });
    });
});

describe("KmsTenantConfigService named secrets of an operator's file", () => {
    const build = (assertAllowed?: () => Promise<void>) => {
        const store = new InMemoryKmsTenantProviderStore();
        const secrets = memorySecretStore();
        secrets.put(
            "acme",
            "vault-token",
            {
                source: { type: "stored" },
                uses: [TOKEN_FIELD],
                destinations: ["https://vault.acme.example"],
            },
            "s.token",
        );
        const { secrets: references } = stubSecretReferences();
        const values = new SecretFieldValues(secrets.repo, references);
        if (assertAllowed) values.assertAllowed = assertAllowed;
        const service = new KmsTenantConfigService(
            store as unknown as KmsTenantProviderStore,
            {
                getTenantFile: async (tenantId: string) =>
                    (await store.read(tenantId)).config,
                getConfig: async () => ({ providers: [] }),
                getCatalogue: () => ({ providers: [] }),
                invalidateTenantCache: vi.fn(),
                // As loading resolves the operator's placeholder.
                resolveTenantConfig: (config: unknown) =>
                    JSON.parse(
                        JSON.stringify(config).replace(
                            "${VAULT_URL}",
                            "https://vault.acme.example",
                        ),
                    ),
            } as never,
            { invalidateTenant: vi.fn() } as never,
            references,
            values,
        );
        return { store, service };
    };

    it("judges the secret by the resolved address and stores the placeholder", async () => {
        const { store, service } = build();

        await service.saveTenantConfig("acme", named("${VAULT_URL}"), {
            operator: true,
        });

        expect((await store.read("acme")).config).toEqual(
            named("${VAULT_URL}"),
        );
    });

    it("lets an error other than a refused secret through, storing nothing", async () => {
        const { store, service } = build(async () => {
            throw new Error("database unavailable");
        });

        await expect(
            service.saveTenantConfig("acme", named(), { operator: true }),
        ).rejects.toThrow("database unavailable");
        expect((await store.read("acme")).config).toBeNull();
    });
});

describe("KmsTenantConfigService.resolvedForPlan", () => {
    const service = (resolveTenantConfig: (config: unknown) => unknown) =>
        new KmsTenantConfigService(
            new InMemoryKmsTenantProviderStore() as unknown as KmsTenantProviderStore,
            { resolveTenantConfig } as never,
            {} as never,
        );
    const written = { providers: [{ id: "vault", vaultUrl: "${VAULT_URL}" }] };

    it("resolves the operator's placeholders as loading the providers would", () => {
        const resolved = {
            providers: [{ id: "vault", vaultUrl: "https://vault.example" }],
        };
        expect(service(() => resolved).resolvedForPlan("acme", written)).toBe(
            resolved,
        );
    });

    it("gives the configuration as written when it does not resolve, and lets other errors through", () => {
        expect(
            service(() => {
                throw new BadRequestException("VAULT_URL is not set");
            }).resolvedForPlan("acme", written),
        ).toBe(written);
        expect(() =>
            service(() => {
                throw new Error("database unavailable");
            }).resolvedForPlan("acme", written),
        ).toThrow("database unavailable");
    });
});
