import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { stubSecretReferences } from "../../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../../test/secrets/tenant-secret-test-store.js";
import { SecretReferences } from "../../../platform/secrets/application/secret-references.js";
import { SecretFieldValues } from "../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { IssuanceConfigurationNotFound } from "./domain/issuance-configuration.js";
import { IssuanceService } from "./issuance.service.js";

describe("IssuanceService.storeIssuanceConfiguration", () => {
    const service = (
        save = vi.fn(async (config) => config),
        unregistered = vi.fn().mockResolvedValue([]),
        allowHttp = false,
    ) => ({
        save,
        unregistered,
        issuance: Object.assign(Object.create(IssuanceService.prototype), {
            federationTrustAnchors: { unregistered },
            issuancePolicies: {
                assertIssuanceConfigMeetsPolicies: vi.fn(),
            },
            walletUnitSource: { assertIssuanceConfigKeepsSource: vi.fn() },
            credentialConfigService: {
                namingAuthorizationServers: vi.fn().mockResolvedValue([]),
            },
            outboundUrlPolicy: { allowHttp: () => allowHttp },
            keyChainService: {
                authorizationServerKeyChainRefusal: vi.fn(
                    async (_tenantId: string, id: string) =>
                        id === "token-key" ? undefined : `${id} refused`,
                ),
                getEntities: vi.fn(async (_tenantId: string, ids: string[]) =>
                    [
                        { id: "attestation-key", usageType: "attestation" },
                        { id: "access-key", usageType: "access" },
                    ].filter(({ id }) => ids.includes(id)),
                ),
            },
            issuanceConfigRepo: {
                getForTenant: vi.fn().mockResolvedValue({
                    tenantId: "tenant-1",
                    authorizationServers: [
                        {
                            type: "built-in",
                            id: "issuer-built-in",
                            token: { signingKeyId: "stored-key" },
                        },
                    ],
                    signedMetadata: { keyChainId: "stored-metadata-key" },
                    authenticSources: [
                        { id: "registry", keyChainId: "attestation-key" },
                    ],
                }),
                save,
            },
        }) as IssuanceService,
    });

    it("refuses a token.signingKeyId that names no authorization server key chain", async () => {
        const { issuance, save } = service();

        await expect(
            issuance.storeIssuanceConfiguration("tenant-1", {
                authorizationServers: [
                    {
                        type: "chained",
                        id: "chained",
                        token: { signingKeyId: "credential-key" },
                    },
                ] as any,
            }),
        ).rejects.toThrow(
            "Authorization server 'chained': credential-key refused",
        );
        expect(save).not.toHaveBeenCalled();

        await issuance.storeIssuanceConfiguration("tenant-1", {
            authorizationServers: [
                {
                    type: "chained",
                    id: "chained",
                    token: { signingKeyId: "token-key" },
                },
            ] as any,
        });
        expect(save).toHaveBeenCalled();
    });

    it("refuses a signedMetadata.keyChainId that names no usable access key chain", async () => {
        const { issuance, save } = service();

        await expect(
            issuance.storeIssuanceConfiguration("tenant-1", {
                signedMetadata: { keyChainId: "attestation-key" },
            }),
        ).rejects.toThrow(
            'Key chain "attestation-key" has usage type "attestation"; signedMetadata.keyChainId needs a key chain with usage type "access".',
        );
        await expect(
            issuance.storeIssuanceConfiguration("tenant-1", {
                signedMetadata: { keyChainId: "gone" },
            }),
        ).rejects.toThrow('Key chain "gone" does not exist in this tenant.');
        expect(save).not.toHaveBeenCalled();
    });

    it("keeps a stored signedMetadata.keyChainId and accepts clearing it", async () => {
        const { issuance, save } = service();

        await issuance.storeIssuanceConfiguration("tenant-1", {
            signedMetadata: {
                keyChainId: "stored-metadata-key",
                lifetimeSeconds: 600,
            },
        });
        await issuance.storeIssuanceConfiguration("tenant-1", {
            signedMetadata: null,
        });
        // Turning signing off or only changing the lifetime names no key chain.
        await issuance.storeIssuanceConfiguration("tenant-1", {
            signedMetadata: { enabled: false },
        });
        await issuance.storeIssuanceConfiguration("tenant-1", {
            signedMetadata: { lifetimeSeconds: 600 },
        });
        await issuance.storeIssuanceConfiguration("tenant-1", {
            signedMetadata: null,
        });
        expect(save).toHaveBeenCalledTimes(5);
        expect(save).toHaveBeenLastCalledWith(
            expect.objectContaining({ signedMetadata: null }),
        );
    });

    it("refuses an authentic source whose keyChainId names no access key chain", async () => {
        const { issuance, save } = service();
        const store = (id: string, keyChainId: string) =>
            issuance.storeIssuanceConfiguration("tenant-1", {
                authenticSources: [
                    { id: "good", keyChainId: "access-key" },
                    { id, keyChainId },
                ] as any,
            });

        await expect(store("tax", "attestation-key")).rejects.toThrow(
            `Authentic source 'tax': Key chain "attestation-key" has usage type "attestation"; authenticSources[].keyChainId needs a key chain with usage type "access".`,
        );
        await expect(store("tax", "gone")).rejects.toThrow(
            `Authentic source 'tax': Key chain "gone" does not exist in this tenant.`,
        );
        expect(save).not.toHaveBeenCalled();

        await store("tax", "access-key");
        // Stored before the check: kept, but another source cannot take it.
        await store("registry", "attestation-key");
        await issuance.storeIssuanceConfiguration("tenant-1", {
            authenticSources: null,
        });
        expect(save).toHaveBeenCalledTimes(3);
    });

    it("checks the configuration as stored after the change against the issuance policies in use, except for an import", async () => {
        const { issuance, save } = service();
        const assert = (
            issuance as unknown as {
                issuancePolicies: {
                    assertIssuanceConfigMeetsPolicies: ReturnType<typeof vi.fn>;
                };
            }
        ).issuancePolicies.assertIssuanceConfigMeetsPolicies;
        assert.mockRejectedValueOnce(new Error("contradicts"));

        await expect(
            issuance.storeIssuanceConfiguration("tenant-1", {
                walletAttestationRequired: false,
            }),
        ).rejects.toThrow("contradicts");
        expect(save).not.toHaveBeenCalled();
        expect(assert).toHaveBeenCalledWith(
            "tenant-1",
            expect.objectContaining({
                walletAttestationRequired: false,
                // Fields the change leaves are checked as stored.
                authorizationServers: [
                    expect.objectContaining({ id: "issuer-built-in" }),
                ],
            }),
        );

        assert.mockClear();
        await issuance.storeIssuanceConfiguration(
            "tenant-1",
            { walletAttestationRequired: false },
            undefined,
            undefined,
            { checkCredentialConfigs: false },
        );
        expect(assert).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalled();
        expect(
            (
                issuance as unknown as {
                    walletUnitSource: {
                        assertIssuanceConfigKeepsSource: ReturnType<
                            typeof vi.fn
                        >;
                    };
                }
            ).walletUnitSource.assertIssuanceConfigKeepsSource,
        ).not.toHaveBeenCalled();
    });

    const serviceWithoutReferences = service;

    describe("an authorization server a credential configuration names", () => {
        const renamed = {
            authorizationServers: [{ type: "built-in", id: "renamed" }],
        };
        const service = () => {
            const built = serviceWithoutReferences();
            (
                built.issuance as unknown as {
                    credentialConfigService: {
                        namingAuthorizationServers: ReturnType<typeof vi.fn>;
                    };
                }
            ).credentialConfigService.namingAuthorizationServers.mockResolvedValue(
                [{ id: "pid", authorizationServers: ["issuer-built-in"] }],
            );
            return built;
        };

        it("is not removed or renamed", async () => {
            const { issuance, save } = service();

            await expect(
                issuance.storeIssuanceConfiguration("tenant-1", renamed),
            ).rejects.toThrow(
                "Authorization servers that credential configurations name in authorizationServers cannot be removed or renamed: 'issuer-built-in' (named by 'pid').",
            );
            expect(save).not.toHaveBeenCalled();
            expect(
                (
                    issuance as unknown as {
                        credentialConfigService: {
                            namingAuthorizationServers: ReturnType<
                                typeof vi.fn
                            >;
                        };
                    }
                ).credentialConfigService.namingAuthorizationServers,
            ).toHaveBeenCalledWith("tenant-1", ["issuer-built-in"]);
        });

        it("is not removed by the first save of a tenant that has only the default", async () => {
            const { issuance, save } = service();
            (
                issuance as unknown as {
                    issuanceConfigRepo: {
                        getForTenant: ReturnType<typeof vi.fn>;
                    };
                }
            ).issuanceConfigRepo.getForTenant.mockRejectedValue(
                new IssuanceConfigurationNotFound("tenant-1"),
            );

            await expect(
                issuance.storeIssuanceConfiguration("tenant-1", renamed),
            ).rejects.toThrow("'issuer-built-in' (named by 'pid')");
            expect(save).not.toHaveBeenCalled();
        });

        it("is kept by an ID sent with surrounding spaces", async () => {
            const { issuance, save } = service();

            await issuance.storeIssuanceConfiguration("tenant-1", {
                authorizationServers: [
                    { type: "built-in", id: " issuer-built-in " },
                ],
            } as never);
            expect(save).toHaveBeenCalled();
        });

        it("can be disabled, and other fields changed", async () => {
            const { issuance, save } = service();

            await issuance.storeIssuanceConfiguration("tenant-1", {
                authorizationServers: [
                    {
                        type: "built-in",
                        id: "issuer-built-in",
                        enabled: false,
                    },
                ],
            } as never);
            await issuance.storeIssuanceConfiguration("tenant-1", {
                batchSize: 2,
            });
            expect(save).toHaveBeenCalledTimes(2);
        });

        it("is removed by a file import, which may change the credential configurations too", async () => {
            const { issuance, save } = service();

            await issuance.storeIssuanceConfiguration(
                "tenant-1",
                renamed,
                undefined,
                undefined,
                { keepNamedAuthorizationServers: false },
            );
            expect(save).toHaveBeenCalled();
        });

        it("is removed by a bundle import, which checks neither direction", async () => {
            const { issuance, save } = service();

            await issuance.storeIssuanceConfiguration(
                "tenant-1",
                renamed,
                undefined,
                undefined,
                {
                    checkCredentialConfigs: false,
                    keepNamedAuthorizationServers: false,
                },
            );
            expect(save).toHaveBeenCalled();
        });
    });

    it("keeps accepting a stored token.signingKeyId from before the check", async () => {
        const { issuance, save } = service();

        await issuance.storeIssuanceConfiguration("tenant-1", {
            authorizationServers: [
                {
                    type: "built-in",
                    id: "issuer-built-in",
                    token: { signingKeyId: "stored-key" },
                },
            ] as any,
        });

        expect(save).toHaveBeenCalled();
    });

    it("rejects the removed 'vp' option of chained authorization servers", async () => {
        const { issuance, save } = service();

        const result = issuance.storeIssuanceConfiguration("tenant-1", {
            authorizationServers: [
                {
                    type: "chained",
                    id: "legacy-vp",
                    vp: { enabled: true, presentationConfigId: "pid" },
                },
            ] as any,
        });

        await expect(result).rejects.toBeInstanceOf(BadRequestException);
        await expect(result).rejects.toThrow(
            /'legacy-vp'.*removed in EUDIPLO 9\.0.*'oid4vp'/,
        );
        expect(save).not.toHaveBeenCalled();
    });

    it("stores other authorization servers", async () => {
        const { issuance, save } = service();

        await issuance.storeIssuanceConfiguration("tenant-1", {
            authorizationServers: [
                { type: "oid4vp", id: "pid-auth", presentationConfigId: "pid" },
            ] as any,
        });

        expect(save).toHaveBeenCalledWith(
            expect.objectContaining({
                authorizationServers: [
                    {
                        type: "oid4vp",
                        id: "pid-auth",
                        presentationConfigId: "pid",
                    },
                ],
            }),
        );
    });

    it.each([
        [{ role: "trust_anchor" }, /role 'leaf'/],
        [{ role: "intermediate" }, /role 'leaf'/],
        [{ enforceSigningPolicy: false }, /always enforced/],
    ])(
        "rejects the unsupported federation option %o",
        async (option, message) => {
            const { issuance, save } = service();

            const result = issuance.storeIssuanceConfiguration("tenant-1", {
                federation: {
                    trustAnchors: [
                        {
                            entityId: "https://ta.example.org",
                            entityConfigurationUri:
                                "https://ta.example.org/.well-known/openid-federation",
                        },
                    ],
                    ...option,
                },
            } as any);

            await expect(result).rejects.toBeInstanceOf(BadRequestException);
            await expect(result).rejects.toThrow(message);
            expect(save).not.toHaveBeenCalled();
        },
    );

    const withEntityId = (entityId: string) =>
        ({
            authorizationServers: [{ type: "built-in", id: "issuer-built-in" }],
            federation: {
                entityId,
                trustAnchors: [
                    {
                        entityId: "https://ta.example.org",
                        entityConfigurationUri:
                            "https://ta.example.org/.well-known/openid-federation",
                    },
                ],
            },
        }) as any;

    it("rejects an http entity id without OUTBOUND_URL_ALLOW_HTTP", async () => {
        const { issuance, save } = service();

        const result = issuance.storeIssuanceConfiguration(
            "tenant-1",
            withEntityId("http://localhost:3000/issuers/tenant-1"),
        );

        await expect(result).rejects.toBeInstanceOf(BadRequestException);
        await expect(result).rejects.toThrow(/OUTBOUND_URL_ALLOW_HTTP/);
        expect(save).not.toHaveBeenCalled();
    });

    it("accepts an http entity id with OUTBOUND_URL_ALLOW_HTTP", async () => {
        const { issuance, save } = service(undefined, undefined, true);

        await issuance.storeIssuanceConfiguration(
            "tenant-1",
            withEntityId("http://localhost:3000/issuers/tenant-1"),
        );

        expect(save).toHaveBeenCalledOnce();
    });

    it("keeps an empty entity id as not set", async () => {
        const { issuance, save } = service();

        await issuance.storeIssuanceConfiguration("tenant-1", withEntityId(""));

        expect(save).toHaveBeenCalledOnce();
    });

    it("rejects an entity id that is no URL even with OUTBOUND_URL_ALLOW_HTTP", async () => {
        const { issuance, save } = service(undefined, undefined, true);

        await expect(
            issuance.storeIssuanceConfiguration(
                "tenant-1",
                withEntityId("tenant-1"),
            ),
        ).rejects.toThrow(/is not a URL/);
        expect(save).not.toHaveBeenCalled();
    });

    it("accepts the supported federation options", async () => {
        const { issuance, save } = service();

        await issuance.storeIssuanceConfiguration("tenant-1", {
            authorizationServers: [{ type: "built-in", id: "issuer-built-in" }],
            federation: {
                role: "leaf",
                enforceSigningPolicy: true,
                trustAnchors: [
                    {
                        entityId: "https://ta.example.org",
                        entityConfigurationUri:
                            "https://ta.example.org/.well-known/openid-federation",
                    },
                ],
            },
        } as any);

        expect(save).toHaveBeenCalledOnce();
    });

    it("rejects federation trust anchors the tenant has not registered with pinned keys", async () => {
        const { issuance, save, unregistered } = service(
            undefined,
            vi.fn().mockResolvedValue(["https://ta.example.org"]),
        );

        const result = issuance.storeIssuanceConfiguration("tenant-1", {
            authorizationServers: [{ type: "built-in", id: "issuer-built-in" }],
            federation: {
                trustAnchors: [
                    {
                        entityId: "https://ta.example.org",
                        entityConfigurationUri:
                            "https://ta.example.org/.well-known/openid-federation",
                    },
                ],
            },
        } as any);

        await expect(result).rejects.toBeInstanceOf(BadRequestException);
        await expect(result).rejects.toThrow(
            "OpenID Federation trust anchors without pinned keys: https://ta.example.org",
        );
        expect(unregistered).toHaveBeenCalledWith("tenant-1", [
            "https://ta.example.org",
        ]);
        expect(save).not.toHaveBeenCalled();
    });

    it("keeps accepting changes that leave stored, unregistered trust anchors alone", async () => {
        const { issuance, save, unregistered } = service(
            undefined,
            vi.fn().mockResolvedValue([]),
        );
        (issuance as any).issuanceConfigRepo.getForTenant.mockResolvedValue({
            tenantId: "tenant-1",
            authorizationServers: [{ type: "built-in", id: "built-in" }],
            federation: {
                trustAnchors: [{ entityId: "https://ta.example.org" }],
            },
        });

        // The Web Client always sends `federation`, also when unchanged.
        await issuance.storeIssuanceConfiguration("tenant-1", {
            authorizationServers: [{ type: "built-in", id: "issuer-built-in" }],
            federation: {
                trustAnchors: [
                    { entityId: "https://ta.example.org" },
                    { entityId: "https://new-ta.example.org" },
                ],
            },
        } as any);

        expect(unregistered).toHaveBeenCalledWith("tenant-1", [
            "https://new-ta.example.org",
        ]);
        expect(save).toHaveBeenCalledOnce();
    });

    it("does not check the stored trust anchors when federation is cleared", async () => {
        const { issuance, unregistered } = service();

        await issuance.storeIssuanceConfiguration("tenant-1", {
            authorizationServers: [{ type: "built-in", id: "issuer-built-in" }],
            federation: null,
        } as any);

        expect(unregistered).toHaveBeenCalledWith("tenant-1", []);
    });
});

describe("IssuanceService audit log", () => {
    const upstream = (clientSecret: string) => ({
        issuer: "https://idp.example",
        clientId: "c",
        clientSecret,
    });
    const chained = (clientSecret: string) => ({
        type: "chained",
        id: "chained",
        upstream: upstream(clientSecret),
    });

    function service(
        secrets = new SecretReferences(),
        secretStore = memorySecretStore(),
    ) {
        const record = vi.fn();
        const save = vi.fn(async (config) => config);
        const issuance = Object.assign(
            Object.create(IssuanceService.prototype),
            {
                issuanceConfigRepo: {
                    getForTenant: vi.fn().mockResolvedValue({
                        tenantId: "tenant-1",
                        authorizationServers: [chained("old-secret")],
                    }),
                    save,
                },
                tenantActionLogService: { record },
                issuancePolicies: {
                    assertIssuanceConfigMeetsPolicies: vi.fn(),
                },
                walletUnitSource: { assertIssuanceConfigKeepsSource: vi.fn() },
                federationTrustAnchors: {
                    unregistered: vi.fn().mockResolvedValue([]),
                },
                secrets,
                secretValues: new SecretFieldValues(secretStore.repo, secrets),
            },
        ) as IssuanceService;
        return { issuance, record, save };
    }

    /**
     * References under a policy that gives tenant-1 the operator secret
     * `kv/operator/idp#secret` for the upstream client secret: the tenant's
     * own references reach the field only through a secret of the tenant.
     */
    const grantedIdpSecret = () =>
        stubSecretReferences({
            tenants: {
                "tenant-1": {
                    bound: [
                        {
                            ref: "${vault:kv/operator/idp#secret}",
                            fields: [
                                "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
                            ],
                            destinations: ["https://idp.example"],
                        },
                    ],
                },
            },
        }).secrets;

    it("shows a secret reference as the upstream client secret in the audit log", async () => {
        const { issuance, record } = service(grantedIdpSecret());
        const reference = "${vault:kv/operator/idp#secret}";

        await issuance.storeIssuanceConfiguration(
            "tenant-1",
            { authorizationServers: [chained(reference)] } as any,
            { client: { clientId: "admin" } } as any,
        );

        const [entry] = record.mock.calls[0];
        expect(entry.before.authorizationServers[0].upstream).toEqual(
            upstream("[REDACTED]"),
        );
        expect(entry.after.authorizationServers[0].upstream).toEqual(
            upstream(reference),
        );
    });

    describe("an upstream client secret that names a secret of the tenant", () => {
        const FIELD =
            "IssuanceConfig:authorizationServers.*.upstream.clientSecret" as const;
        const named = { secretRef: "idp" };
        const withSecret = (destinations: string[]) => {
            const store = memorySecretStore();
            store.put(
                "tenant-1",
                "idp",
                { source: { type: "stored" }, uses: [FIELD], destinations },
                "s3cret",
            );
            return service(new SecretReferences(), store);
        };

        it("stores the ID and shows it in the audit log", async () => {
            const { issuance, record, save } = withSecret([
                "https://idp.example",
            ]);

            await issuance.storeIssuanceConfiguration(
                "tenant-1",
                { authorizationServers: [chained(named as never)] } as any,
                { client: { clientId: "admin" } } as any,
            );

            expect(
                save.mock.calls[0][0].authorizationServers[0].upstream
                    .clientSecret,
            ).toEqual(named);
            const [entry] = record.mock.calls[0];
            expect(entry.after.authorizationServers[0].upstream).toEqual(
                upstream(named as never),
            );
        });

        it("tells which authorization servers name a secret, and none for a tenant without a configuration", async () => {
            const getForTenant = vi.fn(async (tenantId: string) => {
                if (tenantId !== "tenant-1")
                    throw new IssuanceConfigurationNotFound(tenantId);
                return {
                    tenantId,
                    authorizationServers: [
                        chained(named as never),
                        { ...chained("literal"), id: "other" },
                    ],
                };
            });
            const issuance = Object.assign(
                Object.create(IssuanceService.prototype),
                { issuanceConfigRepo: { getForTenant } },
            ) as IssuanceService;

            expect(
                await issuance.authorizationServersNaming("tenant-1", "idp"),
            ).toEqual([
                {
                    kind: "IssuanceConfig",
                    id: "chained",
                    description:
                        "authorization server 'chained' of the issuance configuration",
                },
            ]);
            expect(
                await issuance.authorizationServersNaming("tenant-1", "nope"),
            ).toEqual([]);
            expect(
                await issuance.authorizationServersNaming("tenant-2", "idp"),
            ).toEqual([]);

            // Any other failure is no "not in use": the secret is kept.
            getForTenant.mockRejectedValueOnce(new Error("db"));
            await expect(
                issuance.authorizationServersNaming("tenant-1", "idp"),
            ).rejects.toThrow("db");
        });

        it("lists the upstream client secrets written into the field", async () => {
            const getForTenant = vi.fn(async (tenantId: string) => {
                if (tenantId !== "tenant-1")
                    throw new IssuanceConfigurationNotFound(tenantId);
                return {
                    tenantId,
                    authorizationServers: [
                        chained(named as never),
                        { ...chained("${env:EUDIPLO_T1__IDP}"), id: "env" },
                        { type: "built-in", id: "own" },
                    ],
                };
            });
            const issuance = Object.assign(
                Object.create(IssuanceService.prototype),
                { issuanceConfigRepo: { getForTenant } },
            ) as IssuanceService;

            expect(await issuance.upstreamClientSecrets("tenant-1")).toEqual([
                {
                    kind: "IssuanceConfig",
                    id: "env",
                    property: "authorizationServers",
                    description:
                        "authorization server 'env' of the issuance configuration (upstream.clientSecret)",
                    value: "${env:EUDIPLO_T1__IDP}",
                },
            ]);
            expect(await issuance.upstreamClientSecrets("tenant-2")).toEqual(
                [],
            );
            // Any other failure is no "names nothing": the secret is refused.
            getForTenant.mockRejectedValueOnce(new Error("db"));
            await expect(
                issuance.upstreamClientSecrets("tenant-1"),
            ).rejects.toThrow("db");
        });

        it("refuses a secret the tenant does not have and one not meant for the upstream issuer, storing nothing", async () => {
            const unknown = service();
            await expect(
                unknown.issuance.storeIssuanceConfiguration("tenant-1", {
                    authorizationServers: [chained(named as never)],
                } as any),
            ).rejects.toThrow(
                "authorizationServers[0].upstream.clientSecret: the tenant has no secret 'idp'",
            );
            expect(unknown.save).not.toHaveBeenCalled();

            const elsewhere = withSecret(["https://other.example"]);
            await expect(
                elsewhere.issuance.storeIssuanceConfiguration("tenant-1", {
                    authorizationServers: [chained(named as never)],
                } as any),
            ).rejects.toThrow(
                /it may be sent only to https:\/\/other\.example/,
            );
            expect(elsewhere.save).not.toHaveBeenCalled();
        });
    });

    it("refuses an upstream client secret reference outside the tenant's grant, storing nothing", async () => {
        const { issuance, save } = service(stubSecretReferences().secrets);

        await expect(
            issuance.storeIssuanceConfiguration("tenant-1", {
                authorizationServers: [
                    { type: "built-in", id: "own" },
                    chained("${vault:kv/eudiplo/other/idp#secret}"),
                ],
            } as any),
        ).rejects.toThrow(
            /authorizationServers\[1\]\.upstream\.clientSecret: .*no grant of tenant 'tenant-1'/,
        );
        expect(save).not.toHaveBeenCalled();
    });

    it("checks a bound reference against the upstream issuer and refuses a malformed one", async () => {
        const bound = "${vault:kv/operator/idp#secret}";
        const { issuance, save } = service(
            stubSecretReferences({
                tenants: {
                    "tenant-1": {
                        bound: [
                            {
                                ref: bound,
                                fields: [
                                    "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
                                ],
                                destinations: ["https://idp.example"],
                            },
                        ],
                    },
                },
            }).secrets,
        );
        const store = (server: unknown) =>
            issuance.storeIssuanceConfiguration("tenant-1", {
                authorizationServers: [{ type: "built-in", id: "own" }, server],
            } as any);

        await expect(store(chained(bound))).resolves.toBeDefined();
        save.mockClear();
        await expect(
            store({
                ...chained(bound),
                upstream: {
                    ...upstream(bound),
                    issuer: "https://elsewhere.example",
                },
            }),
        ).rejects.toThrow(/authorizationServers\[1\]\.upstream\.clientSecret/);
        await expect(store(chained("${vault:kv}"))).rejects.toThrow(
            /authorizationServers\[1\]\.upstream\.clientSecret/,
        );
        expect(save).not.toHaveBeenCalled();
    });

    it("refuses only a change that sets authorizationServers for a reference no longer granted", async () => {
        const { issuance, save } = service(stubSecretReferences().secrets);
        (
            issuance as unknown as {
                issuanceConfigRepo: { getForTenant: ReturnType<typeof vi.fn> };
            }
        ).issuanceConfigRepo.getForTenant.mockResolvedValue({
            tenantId: "tenant-1",
            authorizationServers: [
                chained("${vault:kv/eudiplo/other/idp#secret}"),
            ],
        });

        await expect(
            issuance.storeIssuanceConfiguration("tenant-1", {
                offerLifetimeSeconds: 60,
            } as any),
        ).resolves.toBeDefined();
        expect(save).toHaveBeenCalledTimes(1);
        await expect(
            issuance.storeIssuanceConfiguration("tenant-1", {
                authorizationServers: [
                    chained("${vault:kv/eudiplo/other/idp#secret}"),
                ],
            } as any),
        ).rejects.toThrow(/authorizationServers\[0\]\.upstream\.clientSecret/);
        expect(save).toHaveBeenCalledTimes(1);
    });

    it("stores a folder file without keeping servers that credential configurations name", async () => {
        const { issuance } = service(grantedIdpSecret());
        const importConfigsForTenant = vi.fn();
        const store = vi.fn();
        Object.assign(issuance, {
            configImportService: { importConfigsForTenant },
            storeIssuanceConfiguration: store,
        });
        await (
            issuance as unknown as {
                importForTenant(tenantId: string): Promise<void>;
            }
        ).importForTenant("tenant-1");
        const { processItem } = importConfigsForTenant.mock.calls[0][1];
        const file = { display: [], authorizationServers: [] };

        // The stored configuration is deleted before, so a refusal here
        // would leave the tenant with the default.
        await processItem("tenant-1", file);

        expect(store).toHaveBeenCalledWith(
            "tenant-1",
            file,
            undefined,
            undefined,
            { keepNamedAuthorizationServers: false },
        );
    });

    it("keeps the stored configuration when a folder file names a refused reference", async () => {
        const { issuance } = service(grantedIdpSecret());
        const importConfigsForTenant = vi.fn();
        const deleteForTenant = vi.fn();
        Object.assign(issuance, {
            configImportService: { importConfigsForTenant },
        });
        Object.assign(
            (issuance as unknown as { issuanceConfigRepo: object })
                .issuanceConfigRepo,
            { deleteForTenant },
        );
        await (
            issuance as unknown as {
                importForTenant(tenantId: string): Promise<void>;
            }
        ).importForTenant("tenant-1");
        const { deleteExisting } = importConfigsForTenant.mock.calls[0][1];

        await expect(
            deleteExisting("tenant-1", {
                authorizationServers: [
                    chained("${vault:kv/eudiplo/other/idp#secret}"),
                ],
            }),
        ).rejects.toThrow(/authorizationServers\[0\]\.upstream\.clientSecret/);
        // The tenant's own reference: only through a secret of the tenant.
        await expect(
            deleteExisting("tenant-1", {
                authorizationServers: [
                    chained("${vault:kv/eudiplo/tenant-1/idp#secret}"),
                ],
            }),
        ).rejects.toThrow(/only through a secret of the tenant/);
        expect(deleteForTenant).not.toHaveBeenCalled();

        await deleteExisting("tenant-1", {
            authorizationServers: [chained("${vault:kv/operator/idp#secret}")],
        });
        expect(deleteForTenant).toHaveBeenCalledWith("tenant-1");
    });

    it("lists a new upstream client secret as a changed field without storing it", async () => {
        const { issuance, record } = service();

        await issuance.storeIssuanceConfiguration(
            "tenant-1",
            { authorizationServers: [chained("new-secret")] } as any,
            { client: { clientId: "admin" } } as any,
        );

        const [entry] = record.mock.calls[0];
        expect(entry.changedFields).toEqual(["authorizationServers"]);
        expect(entry.before.authorizationServers[0].upstream).toEqual(
            upstream("[REDACTED]"),
        );
        expect(entry.after.authorizationServers[0].upstream).toEqual(
            upstream("[REDACTED]"),
        );
        expect(JSON.stringify(entry)).not.toMatch(/old-secret|new-secret/);
    });
});

describe("IssuanceService.getIssuanceConfigurationOrDefault", () => {
    function service(getForTenant: () => Promise<unknown>) {
        const issuance = Object.assign(
            Object.create(IssuanceService.prototype),
            { issuanceConfigRepo: { getForTenant: vi.fn(getForTenant) } },
        ) as IssuanceService;
        const store = vi
            .spyOn(issuance, "storeIssuanceConfiguration")
            .mockResolvedValue({ tenantId: "tenant-1" } as never);
        return { issuance, store };
    }

    it("returns the default without storing it when the caller only reads", async () => {
        const { issuance, store } = service(() =>
            Promise.reject(new IssuanceConfigurationNotFound("tenant-1")),
        );

        const config = await issuance.getIssuanceConfigurationOrDefault(
            "tenant-1",
            { store: false },
        );

        expect(store).not.toHaveBeenCalled();
        expect(config.authorizationServers).toEqual([
            { type: "built-in", id: "issuer-built-in", enabled: true },
        ]);
    });

    it("stores the default for a caller that may change it", async () => {
        const { issuance, store } = service(() =>
            Promise.reject(new IssuanceConfigurationNotFound("tenant-1")),
        );

        await issuance.getIssuanceConfigurationOrDefault("tenant-1", {
            store: true,
        });

        expect(store).toHaveBeenCalledWith("tenant-1", {});
    });

    it("passes on other failures instead of answering with a default", async () => {
        const { issuance, store } = service(() =>
            Promise.reject(new Error("database down")),
        );

        await expect(
            issuance.getIssuanceConfigurationOrDefault("tenant-1", {
                store: false,
            }),
        ).rejects.toThrow("database down");
        expect(store).not.toHaveBeenCalled();
    });
});
