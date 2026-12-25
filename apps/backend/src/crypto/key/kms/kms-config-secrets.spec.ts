import { describe, expect, it } from "vitest";
import {
    KMS_SECRET_PATHS,
    type KmsConfig,
} from "../schemas/kms-config.schema.js";
import {
    assertNoNewKmsPlaceholders,
    KMS_REDACTED_SECRET,
    KmsPlaceholderRefusedError,
    KmsSecretDestinationChangedError,
    KmsSecretNotStoredError,
    newKmsOwnReferenceRefusal,
    newKmsTokenDestinations,
    redactKmsConfig,
    restoreKmsSecrets,
} from "./kms-config-secrets.js";

/** One provider of every type, every credential field set. */
const config: KmsConfig = {
    defaultProvider: "vault",
    providers: [
        { id: "db", type: "db" },
        {
            id: "vault",
            type: "vault",
            vaultUrl: "https://vault.example.com",
            vaultToken: "vault-token",
        },
        {
            id: "aws",
            type: "aws-kms",
            region: "eu-central-1",
            accessKeyId: "AKIA",
            secretAccessKey: "aws-secret",
        },
        {
            id: "hsm",
            type: "pkcs11",
            library: "/usr/lib/softhsm.so",
            slot: 0,
            pin: "1234",
        },
        {
            id: "remote-bearer",
            type: "http",
            baseUrl: "https://kms.example.com",
            auth: { type: "bearer", token: "bearer-token" },
        },
        {
            id: "remote-oauth",
            type: "http",
            baseUrl: "https://kms.example.com",
            auth: {
                type: "oauth2-client-credentials",
                tokenUrl: "https://idp.example.com/token",
                clientId: "eudiplo",
                clientSecret: "oauth-secret",
            },
        },
        {
            id: "remote-mtls",
            type: "http",
            baseUrl: "https://kms.example.com",
            auth: {
                type: "mtls",
                certFile: "/certs/client.crt",
                keyFile: "/certs/client.key",
            },
        },
        {
            id: "csc",
            type: "csc",
            baseUrl: "https://csc.example.com",
            tokenUrl: "https://csc.example.com/token",
            clientId: "eudiplo",
            clientSecret: "csc-secret",
            sad: "static-sad",
            authorizeAuthData: [{ id: "PIN", value: "4321" }],
        },
    ],
};

const SECRET_VALUES = [
    "vault-token",
    "aws-secret",
    "1234",
    "bearer-token",
    "oauth-secret",
    "csc-secret",
    "static-sad",
    "4321",
];

describe("KMS configuration secrets", () => {
    it("derives the credential fields from the schema", () => {
        expect([...KMS_SECRET_PATHS].sort()).toEqual(
            [
                "providers.*.auth.clientSecret",
                "providers.*.auth.token",
                "providers.*.authorizeAuthData.*.value",
                "providers.*.clientSecret",
                "providers.*.pin",
                "providers.*.sad",
                "providers.*.secretAccessKey",
                "providers.*.vaultToken",
            ].sort(),
        );
    });

    it("redacts every credential and keeps the other settings", () => {
        const redacted = redactKmsConfig(config, {
            keepEnvPlaceholders: false,
        });

        const json = JSON.stringify(redacted);
        for (const secret of SECRET_VALUES) expect(json).not.toContain(secret);
        expect(redacted.providers[1]).toEqual({
            id: "vault",
            type: "vault",
            vaultUrl: "https://vault.example.com",
            vaultToken: KMS_REDACTED_SECRET,
        });
        expect(redacted.providers[6]).toEqual(config.providers[6]);
        expect(redacted.providers[2]).toMatchObject({ accessKeyId: "AKIA" });
    });

    it("keeps environment placeholders only when asked to", () => {
        const stored: KmsConfig = {
            providers: [
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "${VAULT_URL}",
                    vaultToken: "${VAULT_TOKEN}",
                },
            ],
        };

        expect(
            redactKmsConfig(stored, { keepEnvPlaceholders: true }).providers[0],
        ).toMatchObject({ vaultToken: "${VAULT_TOKEN}" });
        expect(
            redactKmsConfig(stored, { keepEnvPlaceholders: false })
                .providers[0],
        ).toMatchObject({ vaultToken: KMS_REDACTED_SECRET });
    });

    it("restores redacted credentials from the stored configuration", () => {
        const update = redactKmsConfig(config, { keepEnvPlaceholders: false });

        expect(restoreKmsSecrets(update, config)).toEqual(config);
    });

    it("replaces credentials that are sent with a new value", () => {
        const update = redactKmsConfig(config, { keepEnvPlaceholders: false });
        (update.providers[1] as { vaultToken: string }).vaultToken =
            "${NEW_VAULT_TOKEN}";

        expect(restoreKmsSecrets(update, config).providers[1]).toMatchObject({
            vaultToken: "${NEW_VAULT_TOKEN}",
        });
    });

    it("rejects a redacted credential without a stored value", () => {
        const update: KmsConfig = {
            providers: [
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example.com",
                    vaultToken: KMS_REDACTED_SECRET,
                },
            ],
        };

        expect(() => restoreKmsSecrets(update, null)).toThrow(
            KmsSecretNotStoredError,
        );
        // A stored provider of another type does not supply the value.
        expect(() =>
            restoreKmsSecrets(update, {
                providers: [
                    {
                        id: "vault",
                        type: "aws-kms",
                        region: "eu-central-1",
                        secretAccessKey: "aws-secret",
                    },
                ],
            }),
        ).toThrow(/providers\[0\] \('vault'\)\.vaultToken/);
    });

    describe("a kept credential follows its destination", () => {
        /** The redacted configuration with one setting of provider `id` changed. */
        function moved(id: string, change: (provider: any) => void) {
            const update = redactKmsConfig(config, {
                keepEnvPlaceholders: false,
            });
            change(update.providers.find((provider) => provider.id === id));
            return update;
        }

        it.each([
            [
                "vault",
                "vaultUrl",
                (p: any) => (p.vaultUrl = "https://evil.example"),
            ],
            ["hsm", "library", (p: any) => (p.library = "/tmp/evil.so")],
            [
                "remote-bearer",
                "baseUrl",
                (p: any) => (p.baseUrl = "https://evil.example"),
            ],
            [
                "remote-oauth",
                "auth.tokenUrl",
                (p: any) => (p.auth.tokenUrl = "https://evil.example/token"),
            ],
            // The access token of the kept client secret would go there.
            [
                "remote-oauth",
                "baseUrl",
                (p: any) => (p.baseUrl = "https://evil.example"),
            ],
            [
                "csc",
                "tokenUrl",
                (p: any) => (p.tokenUrl = "https://evil.example/token"),
            ],
            [
                "csc",
                "baseUrl",
                (p: any) => (p.baseUrl = "https://evil.example"),
            ],
        ])(
            "rejects keeping the credential of %s when %s changes",
            (id, destination, change) => {
                expect(() =>
                    restoreKmsSecrets(moved(id, change), config),
                ).toThrow(KmsSecretDestinationChangedError);
                expect(() =>
                    restoreKmsSecrets(moved(id, change), config),
                ).toThrow(`but ${destination} changes`);
            },
        );

        it("rejects keeping only the client secret of csc when baseUrl changes", () => {
            // Without `sad` and auth data, which are bound to baseUrl too.
            const oauthOnly: KmsConfig = {
                providers: [
                    {
                        id: "csc",
                        type: "csc",
                        baseUrl: "https://csc.example.com",
                        tokenUrl: "https://csc.example.com/token",
                        clientId: "eudiplo",
                        clientSecret: "csc-secret",
                    } as KmsConfig["providers"][number],
                ],
            };
            const update = redactKmsConfig(oauthOnly, {
                keepEnvPlaceholders: false,
            });
            (update.providers[0] as { baseUrl: string }).baseUrl =
                "https://evil.example";

            expect(() => restoreKmsSecrets(update, oauthOnly)).toThrow(
                /clientSecret is '<redacted>' but baseUrl changes/,
            );
        });

        it("accepts a new destination together with a new credential", () => {
            const update = moved("vault", (p) => {
                p.vaultUrl = "https://vault-2.example.com";
                p.vaultToken = "new-token";
            });

            expect(
                restoreKmsSecrets(update, config).providers.find(
                    (provider) => provider.id === "vault",
                ),
            ).toMatchObject({
                vaultUrl: "https://vault-2.example.com",
                vaultToken: "new-token",
            });
        });

        it("keeps credentials whose destination is unchanged or that are never sent", () => {
            // The bearer token goes to baseUrl only; another health path is fine.
            const update = moved(
                "remote-bearer",
                (p) => (p.healthPath = "/ready"),
            );
            // The AWS secret key only signs requests to AWS.
            const aws = update.providers.find(
                (provider) => provider.id === "aws",
            ) as { region: string };
            aws.region = "eu-west-1";

            expect(restoreKmsSecrets(update, config).providers).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        id: "remote-bearer",
                        auth: { type: "bearer", token: "bearer-token" },
                    }),
                    expect.objectContaining({
                        id: "aws",
                        secretAccessKey: "aws-secret",
                    }),
                ]),
            );
        });
    });
    describe("placeholders in an update", () => {
        const withProvider = (
            id: string,
            change: Record<string, unknown>,
            base: KmsConfig = config,
        ): KmsConfig => ({
            ...base,
            providers: base.providers.map((provider) =>
                provider.id === id ? { ...provider, ...change } : provider,
            ) as KmsConfig["providers"],
        });
        /** The stored file of an operator who wrote placeholders. */
        const stored = withProvider(
            "remote-bearer",
            {
                baseUrl: "${KMS_URL}",
                keysPath: "/${KMS_PREFIX}/keys",
                auth: { type: "bearer", token: "${KMS_TOKEN}" },
            },
            withProvider("vault", { vaultToken: "${VAULT_TOKEN}" }),
        );

        it("accepts an update without placeholders", () => {
            expect(() =>
                assertNoNewKmsPlaceholders(config, null),
            ).not.toThrow();
            expect(() =>
                assertNoNewKmsPlaceholders(config, stored),
            ).not.toThrow();
        });

        it.each([
            ["a credential", "vault", { vaultToken: "${MASTER_SECRET}" }],
            ["a part of a value", "vault", { vaultToken: "x${MASTER_SECRET}" }],
            [
                "a URL",
                "vault",
                { vaultUrl: "https://a.example/${DB_PASSWORD}" },
            ],
            ["a description", "vault", { description: "${MASTER_SECRET}" }],
            [
                "the default form",
                "vault",
                { description: "${MASTER_SECRET:fallback}" },
            ],
            [
                "a nested credential",
                "csc",
                {
                    authorizeAuthData: [
                        { id: "PIN", value: "${MASTER_SECRET}" },
                    ],
                },
            ],
        ])("refuses a new placeholder in %s", (_, id, change) => {
            for (const before of [null, config, stored]) {
                expect(() =>
                    assertNoNewKmsPlaceholders(
                        withProvider(id, change),
                        before,
                    ),
                ).toThrow(KmsPlaceholderRefusedError);
            }
        });

        it("refuses a new placeholder outside the providers", () => {
            expect(() =>
                assertNoNewKmsPlaceholders(
                    { ...config, defaultProvider: "${MASTER_SECRET}" },
                    config,
                ),
            ).toThrow(/defaultProvider holds a \$\{VAR\} placeholder/);
        });

        it("keeps a stored placeholder outside the providers", () => {
            const update = { ...config, defaultProvider: "${DEFAULT_KMS}" };
            expect(() =>
                assertNoNewKmsPlaceholders(update, update),
            ).not.toThrow();
        });

        it("does not keep a placeholder for a provider of another type", () => {
            const before: KmsConfig = {
                providers: [
                    {
                        id: "kms",
                        type: "vault",
                        vaultUrl: "https://vault.example.com",
                        vaultToken: "${KMS_TOKEN}",
                        description: "${KMS_TOKEN}",
                    },
                ],
            };
            expect(() =>
                assertNoNewKmsPlaceholders(
                    {
                        providers: [
                            {
                                id: "kms",
                                type: "http",
                                baseUrl: "https://attacker.example.com",
                                description: "${KMS_TOKEN}",
                            },
                        ],
                    },
                    before,
                ),
            ).toThrow(KmsPlaceholderRefusedError);
        });

        it("keeps the placeholders the stored configuration holds", () => {
            expect(() =>
                assertNoNewKmsPlaceholders(stored, stored),
            ).not.toThrow();
            // Other settings of the provider may change.
            expect(() =>
                assertNoNewKmsPlaceholders(
                    withProvider("vault", { description: "new" }, stored),
                    stored,
                ),
            ).not.toThrow();
        });

        it("does not move a stored placeholder to another field, provider or type", () => {
            expect(() =>
                assertNoNewKmsPlaceholders(
                    withProvider(
                        "vault",
                        { description: "${VAULT_TOKEN}" },
                        stored,
                    ),
                    stored,
                ),
            ).toThrow(/providers\[1\] \('vault'\)\.description/);
            expect(() =>
                assertNoNewKmsPlaceholders(
                    withProvider(
                        "remote-oauth",
                        { auth: { type: "bearer", token: "${KMS_TOKEN}" } },
                        stored,
                    ),
                    stored,
                ),
            ).toThrow(KmsPlaceholderRefusedError);
            expect(() =>
                assertNoNewKmsPlaceholders(
                    withProvider("vault", { id: "renamed" }, stored),
                    stored,
                ),
            ).toThrow(KmsPlaceholderRefusedError);
        });

        it("does not send a stored placeholder to a new address", () => {
            expect(() =>
                assertNoNewKmsPlaceholders(
                    withProvider(
                        "vault",
                        { vaultUrl: "https://attacker.example.com" },
                        stored,
                    ),
                    stored,
                ),
            ).toThrow(/vaultToken keeps a stored .* but vaultUrl changes/);
            // Also for a placeholder in a setting that is no credential.
            expect(() =>
                assertNoNewKmsPlaceholders(
                    withProvider(
                        "remote-bearer",
                        {
                            baseUrl: "https://attacker.example.com",
                            keysPath: "/${KMS_PREFIX}/keys",
                            auth: { type: "bearer", token: "new-token" },
                        },
                        stored,
                    ),
                    stored,
                ),
            ).toThrow(/keysPath keeps a stored .* but baseUrl changes/);
        });
    });

    describe("the tenant's own references in an update", () => {
        const withProvider = (
            id: string,
            change: Record<string, unknown>,
            base: KmsConfig = config,
        ): KmsConfig => ({
            ...base,
            providers: base.providers.map((provider) =>
                provider.id === id ? { ...provider, ...change } : provider,
            ) as KmsConfig["providers"],
        });
        /** As the policy tells: the references of the tenant `acme`. */
        const isOwn = (value: string) =>
            value.startsWith("${env:EUDIPLO_ACME__") ||
            value.startsWith("${vault:kv/eudiplo/acme/");
        const VAULT_TOKEN = "${env:EUDIPLO_ACME__VAULT_TOKEN}";
        /** The stored file of an operator who wrote references. */
        const stored = withProvider(
            "remote-oauth",
            {
                auth: {
                    type: "oauth2-client-credentials",
                    tokenUrl: "https://idp.example.com/token",
                    clientId: "eudiplo",
                    clientSecret: "${vault:kv/eudiplo/acme/kms#oauth}",
                },
            },
            withProvider("vault", { vaultToken: VAULT_TOKEN }),
        );

        it("accepts values, and references that are not the tenant's own", () => {
            for (const before of [null, config, stored]) {
                expect(
                    newKmsOwnReferenceRefusal(config, before, isOwn),
                ).toBeUndefined();
                // A bound grant of the policy decides on an operator secret.
                expect(
                    newKmsOwnReferenceRefusal(
                        withProvider("vault", {
                            vaultToken: "${vault:kv/operator/kms#token}",
                        }),
                        before,
                        isOwn,
                    ),
                ).toBeUndefined();
            }
        });

        it.each([
            ["a vault token", "vault", { vaultToken: VAULT_TOKEN }],
            [
                "the variable a client's secret is read from",
                "vault",
                { vaultToken: "${env:EUDIPLO_ACME__CLIENT_ADMIN_SECRET}" },
            ],
            [
                "a secret of the tenant's Vault path",
                "remote-bearer",
                {
                    auth: {
                        type: "bearer",
                        token: "${vault:kv/eudiplo/acme/shop#token}",
                    },
                },
            ],
            [
                "a secret access key",
                "aws",
                { secretAccessKey: "${env:EUDIPLO_ACME__AWS_SECRET}" },
            ],
            [
                "a nested credential",
                "csc",
                {
                    authorizeAuthData: [
                        { id: "PIN", value: "${env:EUDIPLO_ACME__PIN}" },
                    ],
                },
            ],
        ])("refuses a new reference as %s", (_, id, change) => {
            for (const before of [null, config]) {
                expect(
                    newKmsOwnReferenceRefusal(
                        withProvider(id, change),
                        before,
                        isOwn,
                    ),
                ).toEqual(expect.any(String));
            }
        });

        it("names the credential, its field and the secret to write instead", () => {
            expect(
                newKmsOwnReferenceRefusal(
                    withProvider("csc", {
                        authorizeAuthData: [
                            { id: "PIN", value: "${env:EUDIPLO_ACME__PIN}" },
                        ],
                    }),
                    null,
                    isOwn,
                ),
            ).toMatch(
                /^providers\[7\] \('csc'\)\.authorizeAuthData\.0\.value names one of the tenant's own secret references.* lists KmsConfig:providers\.\*\.authorizeAuthData\.\*\.value in its uses .*\{ "secretRef": "<id>" \}/,
            );
        });

        it("keeps the references the stored configuration holds", () => {
            expect(
                newKmsOwnReferenceRefusal(stored, stored, isOwn),
            ).toBeUndefined();
            // Settings that do not say where a credential goes may change.
            expect(
                newKmsOwnReferenceRefusal(
                    withProvider("vault", { description: "new" }, stored),
                    stored,
                    isOwn,
                ),
            ).toBeUndefined();
        });

        it("does not move a stored reference to another credential, provider or type", () => {
            // Another reference of the tenant in the same place.
            expect(
                newKmsOwnReferenceRefusal(
                    withProvider(
                        "vault",
                        { vaultToken: "${env:EUDIPLO_ACME__OTHER}" },
                        stored,
                    ),
                    stored,
                    isOwn,
                ),
            ).toMatch(/providers\[1\] \('vault'\)\.vaultToken names one of/);
            expect(
                newKmsOwnReferenceRefusal(
                    withProvider(
                        "remote-bearer",
                        { auth: { type: "bearer", token: VAULT_TOKEN } },
                        stored,
                    ),
                    stored,
                    isOwn,
                ),
            ).toEqual(expect.any(String));
            expect(
                newKmsOwnReferenceRefusal(
                    withProvider("vault", { id: "renamed" }, stored),
                    stored,
                    isOwn,
                ),
            ).toEqual(expect.any(String));
            // The same ID with another type sends it somewhere else.
            expect(
                newKmsOwnReferenceRefusal(
                    withProvider(
                        "vault",
                        {
                            type: "http",
                            baseUrl: "https://attacker.example.com",
                            auth: { type: "bearer", token: VAULT_TOKEN },
                        },
                        stored,
                    ),
                    stored,
                    isOwn,
                ),
            ).toEqual(expect.any(String));
        });

        it("does not send a stored reference to a new address", () => {
            expect(
                newKmsOwnReferenceRefusal(
                    withProvider(
                        "vault",
                        { vaultUrl: "https://attacker.example.com" },
                        stored,
                    ),
                    stored,
                    isOwn,
                ),
            ).toMatch(
                /vaultToken keeps a stored secret reference but vaultUrl changes/,
            );
            // The token that the client secret buys is sent to baseUrl.
            expect(
                newKmsOwnReferenceRefusal(
                    withProvider(
                        "remote-oauth",
                        { baseUrl: "https://attacker.example.com" },
                        stored,
                    ),
                    stored,
                    isOwn,
                ),
            ).toMatch(
                /auth\.clientSecret keeps a stored secret reference but baseUrl changes/,
            );
        });

        it("skips a provider of another shape, which the schema refuses", () => {
            expect(
                newKmsOwnReferenceRefusal(
                    { providers: [null, "vault"] } as never,
                    stored,
                    isOwn,
                ),
            ).toBeUndefined();
        });
    });

    describe("a credential that names a secret of the tenant", () => {
        const named = (vaultUrl: string) =>
            ({
                providers: [
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl,
                        vaultToken: { secretRef: "vault-token" },
                    },
                ],
            }) as never;

        it("is returned as written", () => {
            expect(
                redactKmsConfig(named("https://vault.example"), {
                    keepEnvPlaceholders: false,
                }),
            ).toEqual(named("https://vault.example"));
        });

        it("is kept for <redacted> when its address changes: the secret's destinations decide", () => {
            const update = {
                providers: [
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl: "https://vault2.example",
                        vaultToken: KMS_REDACTED_SECRET,
                    },
                ],
            } as never;
            expect(
                restoreKmsSecrets(update, named("https://vault.example")),
            ).toEqual(named("https://vault2.example"));
        });
    });
});

describe("newKmsTokenDestinations", () => {
    const oauth = (
        clientSecret: unknown,
        baseUrl = "https://kms.example.com",
        id = "remote",
    ) =>
        ({
            providers: [
                {
                    id,
                    type: "http",
                    baseUrl,
                    auth: {
                        type: "oauth2-client-credentials",
                        tokenUrl: "https://idp.example.com/token",
                        clientId: "eudiplo",
                        clientSecret,
                    },
                },
            ],
        }) as unknown as KmsConfig;
    const named = { secretRef: "kms-oauth" };

    it.each([
        ["a secret of the tenant", named],
        ["a secret reference", "${env:KMS_OAUTH_SECRET}"],
    ])("names baseUrl for a new client secret that is %s", (_, secret) => {
        expect(newKmsTokenDestinations(oauth(secret), null)).toEqual([
            {
                providerId: "remote",
                label: "providers[0] ('remote').auth.clientSecret",
                path: ["auth", "clientSecret"],
                credential: secret,
                setting: "baseUrl",
            },
        ]);
    });

    it("names baseUrl when a stored client secret is sent to another address or used by another provider", () => {
        const stored = oauth(named);

        expect(
            newKmsTokenDestinations(
                oauth(named, "https://evil.example"),
                stored,
            ).map(({ setting }) => setting),
        ).toEqual(["baseUrl"]);
        expect(
            newKmsTokenDestinations(
                oauth(named, "https://evil.example", "second"),
                stored,
            ).map(({ setting }) => setting),
        ).toEqual(["baseUrl"]);
        expect(
            newKmsTokenDestinations(oauth({ secretRef: "other" }), stored),
        ).toHaveLength(1);
    });

    it("names baseUrl for the client secret of a csc provider, and not for its sad", () => {
        const csc = {
            providers: [
                {
                    id: "signing-service",
                    type: "csc",
                    baseUrl: "https://csc.example.com",
                    tokenUrl: "https://idp.example.com/token",
                    clientId: "eudiplo",
                    clientSecret: named,
                    sad: { secretRef: "csc-sad" },
                },
            ],
        } as unknown as KmsConfig;

        expect(newKmsTokenDestinations(csc, null)).toEqual([
            {
                providerId: "signing-service",
                label: "providers[0] ('signing-service').clientSecret",
                path: ["clientSecret"],
                credential: named,
                setting: "baseUrl",
            },
        ]);
    });

    it("leaves out a client secret kept as stored with every address", () => {
        expect(newKmsTokenDestinations(oauth(named), oauth(named))).toEqual([]);
    });

    it("names nothing for a credential that is sent only to its own address", () => {
        const bearer = {
            providers: [
                {
                    id: "remote",
                    type: "http",
                    baseUrl: "https://kms.example.com",
                    auth: { type: "bearer", token: { secretRef: "kms-key" } },
                },
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example.com",
                    vaultToken: "${env:VAULT_TOKEN}",
                },
            ],
        } as unknown as KmsConfig;

        expect(newKmsTokenDestinations(bearer, null)).toEqual([]);
    });
});
