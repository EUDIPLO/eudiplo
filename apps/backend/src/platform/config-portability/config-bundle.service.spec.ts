import { generateKeyPairSync } from "node:crypto";
import { resourceId, schemaUrl } from "@eudiplo/config-format/config-format.js";
import * as x509 from "@peculiar/x509";
import { describe, expect, it, vi } from "vitest";
import { envSource } from "../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../test/secrets/tenant-secret-test-store.js";
import type { AuditLogService } from "../../audit-log/audit-log.service.js";
import type { AuthSettings } from "../../auth/auth-settings.js";
import { KEY_CHAIN_PRIVATE_KEY_EXPORT } from "../../crypto/key/domain/private-key-export.js";
import {
    KeyChainEntity,
    KeyUsage,
} from "../../crypto/key/entities/key-chain.entity.js";
import { KeyUsageType } from "../../crypto/key/types/key-usage-type.js";
import { SecretPolicy } from "../secrets/application/secret-policy.js";
import { SecretReferences } from "../secrets/application/secret-references.js";
import {
    DEFAULT_SECRET_RESOLVER_OPTIONS,
    SecretResolver,
} from "../secrets/application/secret-resolver.js";
import { SecretUsage } from "../secrets/tenant-secrets/application/secret-usage.js";
import type { StoredSecretField } from "../secrets/tenant-secrets/domain/secret-user.js";
import type { TenantSecretSource } from "../secrets/tenant-secrets/domain/tenant-secret.js";
import {
    TenantSecretRefused,
    TenantSecretUnknown,
} from "../secrets/tenant-secrets/domain/tenant-secret.js";
import { TenantSecretService } from "../secrets/tenant-secrets/tenant-secret.service.js";
import { ConfigBundleService } from "./config-bundle.service.js";
import { ConfigDocumentValidationService } from "./config-document-validation.service.js";
import { ConfigMigrationService } from "./config-migration.service.js";
import { ConfigResourceRegistry } from "./config-resource.registry.js";
import type {
    ConfigBundleRequirement,
    ConfigDocument,
    ConfigResourceKind,
} from "./config-resource.types.js";
import { documentSourceHash } from "./config-source-hash.js";

describe("ConfigBundleService secret handling", () => {
    /** A service with a secret policy set or not, fresh for each test. */
    const createService = (policy = false) => {
        const service = Object.create(
            ConfigBundleService.prototype,
        ) as ConfigBundleService;
        Reflect.set(service, "registry", new ConfigResourceRegistry());
        Reflect.set(
            service,
            "secrets",
            new SecretReferences(policy ? ({} as any) : undefined),
        );
        return service;
    };
    const service = createService();

    it("replaces every registered KMS credential with a requirement", () => {
        const requirements: ConfigBundleRequirement[] = [];
        const redact = Reflect.get(service, "redact") as (
            tenantId: string,
            kind: ConfigResourceKind,
            id: string,
            value: unknown,
            requirements: ConfigBundleRequirement[],
        ) => unknown;
        const output = redact.call(
            service,
            "acme",
            "KmsConfig",
            "kms",
            {
                providers: [
                    {
                        id: "vault",
                        vaultToken: "vault-secret",
                        secretAccessKey: "aws-secret",
                        pin: "pkcs11-secret",
                        clientSecret: "csc-client-secret",
                        sad: "csc-sad",
                        authorizeAuthData: [{ name: "otp", value: "123456" }],
                        auth: {
                            token: "bearer-secret",
                            clientSecret: "oauth-secret",
                        },
                    },
                ],
            },
            requirements,
        ) as Record<string, unknown>;

        expect(JSON.stringify(output)).not.toContain("vault-secret");
        expect(JSON.stringify(output)).not.toContain("aws-secret");
        expect(JSON.stringify(output)).not.toContain("pkcs11-secret");
        expect(JSON.stringify(output)).not.toContain("csc-client-secret");
        expect(JSON.stringify(output)).not.toContain("csc-sad");
        expect(JSON.stringify(output)).not.toContain("123456");
        expect(JSON.stringify(output)).not.toContain("bearer-secret");
        expect(JSON.stringify(output)).not.toContain("oauth-secret");
        expect(requirements).toHaveLength(8);
        expect(
            requirements.every(({ code }) => code === "SECRET_REQUIRED"),
        ).toBe(true);
        const provider = (output as any).providers[0];
        expect(provider.vaultToken).toBe(
            "${env:EUDIPLO_ACME__KMSCONFIG_KMS_PROVIDERS_0_VAULTTOKEN}",
        );
        expect(provider.authorizeAuthData[0].value).toBe(
            "${env:EUDIPLO_ACME__KMSCONFIG_KMS_PROVIDERS_0_AUTHORIZEAUTHDATA_0_VALUE}",
        );
        expect(provider.auth.clientSecret).toBe(
            "${env:EUDIPLO_ACME__KMSCONFIG_KMS_PROVIDERS_0_AUTH_CLIENTSECRET}",
        );
        for (const requirement of requirements) {
            expect(requirement.reference).toBe(
                `\${env:${requirement.placeholder}}`,
            );
            expect(requirement.placeholder).toMatch(
                /^EUDIPLO_ACME__KMSCONFIG_KMS_/,
            );
        }
    });

    it("replaces upstream client secrets of chained authorization servers with a requirement", () => {
        const requirements: ConfigBundleRequirement[] = [];
        const redact = Reflect.get(service, "redact") as (
            tenantId: string,
            kind: ConfigResourceKind,
            id: string,
            value: unknown,
            requirements: ConfigBundleRequirement[],
        ) => unknown;

        const output = redact.call(
            service,
            "acme",
            "IssuanceConfig",
            "issuance",
            {
                authorizationServers: [
                    { type: "built-in", id: "built-in" },
                    {
                        type: "chained",
                        id: "chained",
                        upstream: {
                            issuer: "https://idp.example",
                            clientId: "c",
                            clientSecret: "upstream-secret",
                        },
                    },
                ],
            },
            requirements,
        ) as { authorizationServers: { upstream?: unknown }[] };

        expect(output.authorizationServers[1].upstream).toEqual({
            issuer: "https://idp.example",
            clientId: "c",
            clientSecret:
                "${env:EUDIPLO_ACME__ISSUANCECONFIG_ISSUANCE_AUTHORIZATIONSERVERS_1_UPSTREAM_CLIENTSECRET}",
        });
        expect(requirements).toMatchObject([
            {
                code: "SECRET_REQUIRED",
                path: "/spec/authorizationServers/1/upstream/clientSecret",
                placeholder:
                    "EUDIPLO_ACME__ISSUANCECONFIG_ISSUANCE_AUTHORIZATIONSERVERS_1_UPSTREAM_CLIENTSECRET",
                reference:
                    "${env:EUDIPLO_ACME__ISSUANCECONFIG_ISSUANCE_AUTHORIZATIONSERVERS_1_UPSTREAM_CLIENTSECRET}",
                message:
                    "Set EUDIPLO_ACME__ISSUANCECONFIG_ISSUANCE_AUTHORIZATIONSERVERS_1_UPSTREAM_CLIENTSECRET in the backend's environment, or replace the reference with the value.",
            },
        ]);
    });

    it.each([
        [
            "with a secret policy",
            true,
            "${vault:kv/eudiplo/acme/crm#token}",
            "${vault:kv/eudiplo/acme/crm#token}",
        ],
        [
            "without a secret policy, where its text is the secret",
            false,
            "${vault:kv/eudiplo/acme/crm#token}",
            "${env:EUDIPLO_ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE}",
        ],
        [
            "with a policy, for a malformed reference, which may be a literal",
            true,
            "${vault:kv/eudiplo/acme/crm}",
            "${env:EUDIPLO_ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE}",
        ],
    ])(
        "exports a stored reference %s as expected",
        (_case, policy, stored, exported) => {
            const policyService = createService(policy);
            const redact = Reflect.get(policyService, "redact") as (
                tenantId: string,
                kind: ConfigResourceKind,
                id: string,
                value: unknown,
                requirements: ConfigBundleRequirement[],
            ) => unknown;
            const hook = (value: string) => ({
                auth: { type: "apiKey", config: { headerName: "X", value } },
            });
            const requirements: ConfigBundleRequirement[] = [];
            expect(
                redact.call(
                    policyService,
                    "acme",
                    "WebhookEndpoint",
                    "crm",
                    hook(stored),
                    requirements,
                ),
            ).toEqual(hook(exported));
            // A reference written as it is needs no input; one in its place does.
            expect(
                requirements.map((requirement) => requirement.reference),
            ).toEqual(stored === exported ? [] : [exported]);
        },
    );

    it("removes private parameters from exported public JWKs", () => {
        const toPublicJwk = Reflect.get(service, "toPublicJwk") as (
            value: unknown,
        ) => Record<string, unknown>;

        expect(
            toPublicJwk.call(service, {
                kty: "EC",
                crv: "P-256",
                x: "public-x",
                y: "public-y",
                d: "private-d",
                k: "private-k",
            }),
        ).toEqual({
            kty: "EC",
            crv: "P-256",
            x: "public-x",
            y: "public-y",
        });
    });
});

describe("ConfigBundleService issuance export", () => {
    const service = Object.create(
        ConfigBundleService.prototype,
    ) as ConfigBundleService;

    it("does not export the removed 'vp' option of chained authorization servers", () => {
        const canonicalEntitySpec = Reflect.get(
            service,
            "canonicalEntitySpec",
        ) as (
            kind: ConfigResourceKind,
            entity: Record<string, unknown>,
        ) => Record<string, unknown>;
        const upstream = { issuer: "https://idp.example", clientId: "c" };

        const spec = canonicalEntitySpec.call(service, "IssuanceConfig", {
            authorizationServers: [
                { type: "built-in", id: "built-in" },
                {
                    type: "chained",
                    id: "legacy-vp",
                    vp: { enabled: true, presentationConfigId: "pid" },
                },
                {
                    type: "chained",
                    id: "chained",
                    upstream,
                    vp: { enabled: false, presentationConfigId: "pid" },
                },
            ],
        });

        expect(spec.authorizationServers).toEqual([
            { type: "built-in", id: "built-in" },
            { type: "chained", id: "chained", upstream },
        ]);
    });

    it("leaves out unset fields whose schema does not accept null", () => {
        const canonicalEntitySpec = Reflect.get(
            service,
            "canonicalEntitySpec",
        ) as (
            kind: ConfigResourceKind,
            entity: Record<string, unknown>,
        ) => Record<string, unknown>;

        const spec = canonicalEntitySpec.call(service, "IssuanceConfig", {
            authorizationServers: [{ type: "built-in", id: "built-in" }],
            walletProviderTrustLists: null,
            federation: null,
            registrationCertificate: null,
            display: null,
            txCodeMaxAttempts: null,
            walletAttestationStatusCheckMode: null,
            signedMetadata: null,
        });

        for (const field of ["walletProviderTrustLists", "display"]) {
            expect(spec[field], field).toBeUndefined();
        }
        // Their schema accepts null, and applying null clears them.
        expect(spec).toMatchObject({
            federation: null,
            registrationCertificate: null,
            txCodeMaxAttempts: null,
            walletAttestationStatusCheckMode: null,
            signedMetadata: null,
        });
        expect(
            canonicalEntitySpec.call(service, "IssuanceConfig", {
                authorizationServers: [{ type: "built-in", id: "built-in" }],
                signedMetadata: { keyChainId: "access", lifetimeSeconds: 600 },
            }).signedMetadata,
        ).toEqual({ keyChainId: "access", lifetimeSeconds: 600 });
        expect(
            canonicalEntitySpec.call(service, "IssuanceConfig", {
                authorizationServers: [],
                walletAttestationStatusCheckMode: "strict",
            }).walletAttestationStatusCheckMode,
        ).toBe("strict");
    });

    it("exports the subject-binding rule of a credential configuration only when set", () => {
        const canonicalEntitySpec = Reflect.get(
            service,
            "canonicalEntitySpec",
        ) as (
            kind: ConfigResourceKind,
            entity: Record<string, unknown>,
        ) => Record<string, unknown>;
        const credentialConfig = {
            id: "membership",
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
        };
        const subjectBinding = {
            credentialQueryId: "pid",
            fields: [{ presented: ["family_name"], source: ["surname"] }],
            onMismatch: "defer",
        };

        expect(
            canonicalEntitySpec.call(service, "CredentialConfig", {
                ...credentialConfig,
                subjectBinding,
            }).subjectBinding,
        ).toEqual(subjectBinding);
        expect(
            canonicalEntitySpec.call(service, "CredentialConfig", {
                ...credentialConfig,
                subjectBinding: null,
            }),
        ).not.toHaveProperty("subjectBinding", null);
        // The granularity survives an export too, and is left out when unset.
        for (const [stored, exported] of [
            [60, 60],
            [null, undefined],
        ]) {
            expect(
                canonicalEntitySpec.call(service, "CredentialConfig", {
                    ...credentialConfig,
                    timeGranularity: stored,
                }).timeGranularity,
            ).toBe(exported);
        }
        // The approval rule survives an export, so a re-import keeps it.
        expect(
            canonicalEntitySpec.call(service, "CredentialConfig", {
                ...credentialConfig,
                approval: { fourEyes: true },
            }).approval,
        ).toEqual({ fourEyes: true });
        expect(
            canonicalEntitySpec.call(service, "CredentialConfig", {
                ...credentialConfig,
                approval: null,
            }).approval,
        ).toBeUndefined();
        // The allowed authorization servers survive an export too.
        for (const [stored, exported] of [
            [["keycloak"], ["keycloak"]],
            [null, undefined],
        ]) {
            expect(
                canonicalEntitySpec.call(service, "CredentialConfig", {
                    ...credentialConfig,
                    authorizationServers: stored,
                }).authorizationServers,
            ).toEqual(exported);
        }
        // disabled only when true; the version is instance state.
        expect(
            canonicalEntitySpec.call(service, "CredentialConfig", {
                ...credentialConfig,
                disabled: true,
                version: 3,
            }),
        ).toMatchObject({ disabled: true });
        const enabled = canonicalEntitySpec.call(service, "CredentialConfig", {
            ...credentialConfig,
            disabled: false,
            version: 3,
        });
        expect(enabled.disabled).toBeUndefined();
        expect(enabled).not.toHaveProperty("version");
    });
});

describe("ConfigBundleService status list export", () => {
    const service = Object.create(
        ConfigBundleService.prototype,
    ) as ConfigBundleService;
    const statusListSpec = Reflect.get(service, "statusListSpec") as (
        statusList: Record<string, unknown>,
    ) => Record<string, unknown>;
    const list = {
        id: "list",
        credentialConfigurationId: null,
        elements: [0, 1, 2],
        bits: 1,
    };

    it("exports the key chain of a list that has its own", () => {
        expect(
            statusListSpec.call(service, { ...list, keyChainId: "signer" }),
        ).toMatchObject({ keyChainId: "signer", capacity: 3 });
    });

    it("leaves out the key chain of a list without its own", () => {
        expect(
            statusListSpec.call(service, { ...list, keyChainId: null })
                .keyChainId,
        ).toBeUndefined();
    });
});

describe("ConfigBundleService plans for documents applied as they are", () => {
    const client: ConfigDocument = {
        $schema: schemaUrl("Client"),
        kind: "Client",
        metadata: { generation: 1 },
        spec: { clientId: "app", secret: "!generate" },
    };
    const metadata = {
        ownership: "file-managed" as const,
        source: "folder:/config/demo",
        sourceHash: documentSourceHash(client),
    };
    const skipsComparison = (mode: AuthSettings["mode"] = "builtin") => {
        const service = Object.create(
            ConfigBundleService.prototype,
        ) as ConfigBundleService;
        Reflect.set(service, "authSettings", { mode });
        return (
            Reflect.get(service, "skipsComparison") as (
                document: ConfigDocument,
                applied: typeof metadata,
                source: string,
            ) => boolean
        ).call(service, client, metadata, "folder:/config/demo");
    };

    it("keeps a generated-secret client applied as it is", () => {
        expect(skipsComparison()).toBe(true);
    });

    it("applies it again with Keycloak, which the plan cannot compare", () => {
        expect(skipsComparison("keycloak")).toBe(false);
    });
});

describe("ConfigBundleService client export", () => {
    const clientSpec = (mode: AuthSettings["mode"], secret?: string) => {
        const service = Object.create(
            ConfigBundleService.prototype,
        ) as ConfigBundleService;
        Reflect.set(service, "authSettings", { mode });
        const requirements: ConfigBundleRequirement[] = [];
        const spec = (
            Reflect.get(service, "clientSpec") as (
                client: Record<string, unknown>,
                requirements: ConfigBundleRequirement[],
            ) => Record<string, unknown>
        ).call(
            service,
            {
                tenantId: "acme-shop",
                clientId: "app",
                roles: ["clients:manage"],
                secret,
            },
            requirements,
        );
        return { spec, requirements };
    };

    it("asks for the secret of a Keycloak client, whose secret EUDIPLO does not hold", () => {
        const { spec, requirements } = clientSpec("keycloak");
        expect(spec.secret).toBe("${env:EUDIPLO_ACME_SHOP__CLIENT_APP_SECRET}");
        expect(requirements).toEqual([
            expect.objectContaining({
                code: "CLIENT_SECRET_REQUIRED",
                resource: { kind: "Client", id: "app" },
                path: "/spec/secret",
                message:
                    "Client secrets are one-way hashed. Set EUDIPLO_ACME_SHOP__CLIENT_APP_SECRET in the backend's environment, replace the reference with a secret, or set secret to !generate during import.",
            }),
        ]);
    });

    it("asks for the secret of a built-in client, which is stored as a hash", () => {
        const { spec, requirements } = clientSpec("builtin", "$2b$04$hash");
        expect(spec.secret).toBe("${env:EUDIPLO_ACME_SHOP__CLIENT_APP_SECRET}");
        expect(requirements).toEqual([
            expect.objectContaining({ code: "CLIENT_SECRET_REQUIRED" }),
        ]);
    });

    it("exports no secret for a built-in client without one", () => {
        const { spec, requirements } = clientSpec("builtin");
        expect(spec).not.toHaveProperty("secret");
        expect(requirements).toEqual([]);
    });
});

describe("ConfigBundleService key chain document export", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = {
        ...privateKey.export({ format: "jwk" }),
        kid: "key",
        alg: "ES256",
    };

    /** The `keySource` of the exported document of a database-held key chain. */
    const exportedKeySource = async (
        privateKeyExport: unknown,
        internal: Partial<KeyChainEntity> = {},
    ) => {
        const service = Object.create(
            ConfigBundleService.prototype,
        ) as ConfigBundleService;
        Reflect.set(service, "repos", {
            keyChains: {
                findOneBy: async () =>
                    Object.assign(new KeyChainEntity(), {
                        id: "key",
                        tenantId: "tenant",
                        usage: KeyUsage.Sign,
                        usageType: KeyUsageType.Attestation,
                        kmsProvider: "db",
                        activeJwk: jwk,
                        activeCertificate: "",
                        rotationEnabled: false,
                        ...internal,
                    }),
            },
        });
        Reflect.set(service, "configService", {
            get: (name: string) =>
                name === KEY_CHAIN_PRIVATE_KEY_EXPORT
                    ? privateKeyExport
                    : undefined,
        });
        const spec = (await (
            Reflect.get(service, "exportSpec") as (
                tenantId: string,
                kind: ConfigResourceKind,
                id: string,
            ) => Promise<Record<string, unknown> | undefined>
        ).call(service, "tenant", "KeyChain", "key")) as Record<
            string,
            unknown
        >;
        return spec.keySource as Record<string, unknown>;
    };

    it("asks for the private key without KEY_CHAIN_PRIVATE_KEY_EXPORT, as a bundle does", async () => {
        const keySource = await exportedKeySource(false);
        expect(keySource).toEqual({
            type: "required",
            publicJwk: expect.objectContaining({ x: jwk.x, y: jwk.y }),
        });
        expect(keySource.publicJwk).not.toHaveProperty("d");
    });

    it("asks only for the root key of an internal chain without KEY_CHAIN_PRIVATE_KEY_EXPORT", async () => {
        const rootJwk = {
            ...generateKeyPairSync("ec", {
                namedCurve: "P-256",
            }).privateKey.export({ format: "jwk" }),
            kid: "root",
        };
        const keySource = await exportedKeySource(false, {
            rootJwk,
            rootCertificate: "root",
        } as Partial<KeyChainEntity>);
        expect(keySource).toEqual({
            type: "required",
            publicJwk: expect.objectContaining({ x: rootJwk.x, y: rootJwk.y }),
        });
        expect(JSON.stringify(keySource)).not.toMatch(/"d":|activeJwk/);
    });

    it("keeps the private key with KEY_CHAIN_PRIVATE_KEY_EXPORT", async () => {
        const keySource = await exportedKeySource(true);
        expect(keySource).toEqual({ type: "private-jwk", jwk });
    });
});

describe("ConfigBundleService plan of secret fields", () => {
    /**
     * A plan of one new WebhookEndpoint, with the steps that read the
     * database replaced: the tenant has no resources yet.
     */
    const planDocument = async (
        kind: string,
        document: Record<string, unknown>,
        options: {
            secrets?: SecretReferences;
            /** Validate as the backend does, instead of accepting all. */
            validate?: boolean;
            exists?: boolean;
            mode?: "create" | "replace";
            compareDocument?: () => Promise<{
                unchanged: boolean;
                changes: unknown[];
            }>;
        } = {},
    ) => {
        const registry = new ConfigResourceRegistry();
        const migrationService = new ConfigMigrationService(registry);
        const validated: ConfigDocument[] = [];
        const wholePlaceholders: (ReadonlySet<string> | undefined)[] = [];
        /** The upgraded documents the plan hands to its later checks. */
        const upgraded: ConfigDocument[] = [];
        const realValidation = new ConfigDocumentValidationService(
            migrationService,
            { getOrThrow: () => "https://eudiplo.example" } as any,
        );
        const service = Object.create(
            ConfigBundleService.prototype,
        ) as ConfigBundleService;
        const members: Record<string, unknown> = {
            registry,
            migrationService,
            secrets:
                options.secrets ??
                new SecretReferences({ check: () => undefined } as any),
            authSettings: { mode: "builtin" },
            documentValidationService: {
                validate: (
                    document: ConfigDocument,
                    whole: ReadonlySet<string> | undefined,
                ) => {
                    validated.push(document);
                    wholePlaceholders.push(whole);
                    return options.validate
                        ? realValidation.validate(document, whole)
                        : [];
                },
                validateRegistrationCertificate: () => [],
            },
            ownershipService: {
                get: async () => ({ ownership: "file-managed", generation: 0 }),
                listManagedBySourceScope: async () => [],
            },
            skipsComparison: () => false,
            blockDeletingTrustListsInUse: async () => [],
            blockDeletingKeyChainsInUse: async () => [],
            assertBundle: () => undefined,
            configurationRevision: async () => "revision",
            planAssets: async () => [],
            systemOwnedKeyChainIds: async () => new Set(),
            exists: async () => options.exists ?? false,
            ...(options.compareDocument
                ? { compareDocument: options.compareDocument }
                : {}),
            keyChainAlgorithmIssue: () => undefined,
            storedAccessCertificate: async () => undefined,
            validateReferences: async (
                _tenantId: string,
                documents: ConfigDocument[],
            ) => {
                upgraded.push(...documents);
                return [];
            },
            blockSecretSourceConflicts: async () => [],
            blockKmsProviderInUse: async () => [],
            blockTrustListProfileChangesInUse: async () => [],
            trustAnchorEntityIdsAfter: async () => ({ registered: [] }),
            blockUnregisteredTrustAnchors: async () => [],
            blockChangingTrustAnchorsInUse: async () => [],
            blockIssuancePolicyConflicts: async () => [],
        };
        for (const [name, member] of Object.entries(members))
            Reflect.set(service, name, member);
        const spec = document.spec as { id: string };
        const result = await service.plan(
            "acme",
            {
                manifest: {
                    tenant: "acme",
                    resources: [{ kind, id: spec.id }],
                },
                documents: [document],
                assets: [],
            } as any,
            options.mode ?? "create",
        );
        return {
            item: result.items[0],
            document: validated[0],
            upgraded: upgraded[0],
            wholePlaceholders: wholePlaceholders[0],
        };
    };

    const plan = (value: string) =>
        planDocument("WebhookEndpoint", {
            $schema: schemaUrl("WebhookEndpoint"),
            metadata: { generation: 1 },
            spec: {
                id: "crm",
                name: "crm",
                url: "https://crm.example.com/hook",
                auth: {
                    type: "apiKey",
                    config: { headerName: "x-api-key", value },
                },
            },
        });

    const privateJwk = () =>
        generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
            format: "jwk",
        }) as Record<string, string>;

    const keyChainDocument = (jwk: Record<string, string>) => ({
        $schema: schemaUrl("KeyChain"),
        metadata: { generation: 1 },
        spec: {
            id: "signing",
            usageType: "attestation",
            keySource: { type: "private-jwk", jwk },
        },
    });

    /** References to the variables of `env`, under the policy without a file. */
    const envSecrets = (env: Record<string, string>) =>
        new SecretReferences(
            new SecretResolver(
                SecretPolicy.empty([envSource(env)]),
                DEFAULT_SECRET_RESOLVER_OPTIONS,
            ),
        );

    it("reads a whole ${NAME} in a secret field as the reference ${env:NAME}", async () => {
        const { item, document } = await plan("${EUDIPLO_ACME__CRM_KEY}");
        expect(document.spec).toMatchObject({
            auth: { config: { value: "${env:EUDIPLO_ACME__CRM_KEY}" } },
        });
        // A reference is read when it is used: no input is required now.
        expect(item.issues).toEqual([]);
        expect(item.action).toBe("create");
    });

    it("refuses ${NAME:default} in a secret field, which has no default", async () => {
        const { item, document } = await plan(
            "${EUDIPLO_ACME__CRM_KEY:fallback}",
        );
        expect(document.spec).toMatchObject({
            auth: { config: { value: "${EUDIPLO_ACME__CRM_KEY:fallback}" } },
        });
        expect(item.action).toBe("blocked");
        expect(item.issues).toContainEqual({
            severity: "error",
            code: "SECRET_FIELD_DEFAULT",
            path: "/spec/auth/config/value",
            message:
                "${EUDIPLO_ACME__CRM_KEY} in a secret field is read when it is used and has no default; set EUDIPLO_ACME__CRM_KEY instead of a default, or write the value",
            resource: { kind: "WebhookEndpoint", id: "crm" },
        });
    });

    it("reads a key chain's private key d that is a reference and validates the key it reads", async () => {
        const jwk = privateJwk();
        const input = keyChainDocument({
            ...jwk,
            d: "${EUDIPLO_ACME__KEY_SIGNING_D}",
        });
        const { item, document, upgraded } = await planDocument(
            "KeyChain",
            input,
            {
                secrets: envSecrets({ EUDIPLO_ACME__KEY_SIGNING_D: jwk.d }),
                validate: true,
            },
        );
        // Validated as the key it reads.
        expect(document.spec).toMatchObject({
            keySource: { jwk: { d: jwk.d } },
        });
        expect(item.issues).toEqual([]);
        expect(item.action).toBe("create");
        // The upgraded document, as apply reads it, keeps the reference:
        // the value is read again on apply and is in no plan output.
        expect(upgraded.spec).toMatchObject({
            keySource: { jwk: { d: "${env:EUDIPLO_ACME__KEY_SIGNING_D}" } },
        });
        expect(JSON.stringify(upgraded)).not.toContain(jwk.d);
        expect(JSON.stringify(item)).not.toContain(jwk.d);
        expect(input.spec.keySource.jwk.d).toBe(
            "${EUDIPLO_ACME__KEY_SIGNING_D}",
        );
    });

    it.each([
        [
            "${env:OPERATOR_D}",
            /a key chain's private key is kept among the tenant's keys: name a variable starting with EUDIPLO_ACME__KEY_/,
        ],
        [
            "${EUDIPLO_ACME__SHOP_D}",
            /a key chain's private key is kept among the tenant's keys/,
        ],
        ["${EUDIPLO_ACME__KEY_UNSET_D}", /EUDIPLO_ACME__KEY_UNSET_D/],
    ])(
        "refuses a key chain whose private key d %s cannot be read, and reports no invalid key",
        async (d, reason) => {
            const jwk = privateJwk();
            const { item, wholePlaceholders } = await planDocument(
                "KeyChain",
                keyChainDocument({ ...jwk, d }),
                {
                    secrets: envSecrets({
                        OPERATOR_D: jwk.d,
                        EUDIPLO_ACME__SHOP_D: jwk.d,
                    }),
                    validate: true,
                },
            );
            expect(item.action).toBe("blocked");
            expect(item.issues).toEqual([
                {
                    severity: "error",
                    code: "SECRET_REFERENCE_REFUSED",
                    path: "/spec/keySource/jwk/d",
                    message: expect.stringMatching(reason),
                    resource: { kind: "KeyChain", id: "signing" },
                },
            ]);
            expect(wholePlaceholders?.has("/keySource/jwk/d")).toBe(true);
            expect(JSON.stringify(item)).not.toContain(jwk.d);
        },
    );

    it("does not refuse an unreadable private key d of a key chain the plan leaves as it is", async () => {
        const jwk = privateJwk();
        const { item } = await planDocument(
            "KeyChain",
            keyChainDocument({ ...jwk, d: "${env:OPERATOR_D}" }),
            {
                secrets: envSecrets({}),
                exists: true,
                mode: "replace",
                compareDocument: async () => ({ unchanged: true, changes: [] }),
            },
        );
        expect(item.action).toBe("unchanged");
        expect(item.issues).not.toContainEqual(
            expect.objectContaining({ code: "SECRET_REFERENCE_REFUSED" }),
        );
    });

    it("refuses an unreadable private key d of a key chain the plan changes", async () => {
        const jwk = privateJwk();
        const { item } = await planDocument(
            "KeyChain",
            keyChainDocument({ ...jwk, d: "${env:EUDIPLO_ACME__KEY_UNSET_D}" }),
            {
                secrets: envSecrets({}),
                exists: true,
                mode: "replace",
                compareDocument: async () => ({
                    unchanged: false,
                    changes: [],
                }),
            },
        );
        expect(item.action).toBe("blocked");
        expect(item.issues).toContainEqual(
            expect.objectContaining({
                code: "SECRET_REFERENCE_REFUSED",
                path: "/spec/keySource/jwk/d",
            }),
        );
    });

    it("does not refuse or block an unreadable private key d of a key chain create mode skips", async () => {
        const jwk = privateJwk();
        const { item } = await planDocument(
            "KeyChain",
            keyChainDocument({ ...jwk, d: "${env:EUDIPLO_ACME__KEY_UNSET_D}" }),
            { secrets: envSecrets({}), exists: true, validate: true },
        );
        expect(item.action).toBe("skip");
        expect(item.issues).not.toContainEqual(
            expect.objectContaining({ code: "SECRET_REFERENCE_REFUSED" }),
        );
        expect(item.issues).toContainEqual(
            expect.objectContaining({ code: "RESOURCE_EXISTS" }),
        );
        expect(
            item.issues.filter((issue) => issue.severity === "error"),
        ).toEqual([]);
    });

    /** A P-256 key with a self-signed certificate, as an internal chain holds. */
    const keyWithCertificate = async (name: string, ca: boolean) => {
        const algorithm = {
            name: "ECDSA",
            namedCurve: "P-256",
            hash: "SHA-256",
        };
        const keys = (await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
        const certificate =
            await x509.X509CertificateGenerator.createSelfSigned(
                {
                    serialNumber: "01",
                    name: `CN=${name}`,
                    notBefore: new Date(Date.now() - 60_000),
                    notAfter: new Date(Date.now() + 3_600_000),
                    keys,
                    signingAlgorithm: algorithm,
                    extensions: ca
                        ? [
                              new x509.BasicConstraintsExtension(
                                  true,
                                  undefined,
                                  true,
                              ),
                          ]
                        : [],
                },
                crypto,
            );
        const { kty, crv, x, y, d } = await crypto.subtle.exportKey(
            "jwk",
            keys.privateKey,
        );
        return {
            jwk: { kty, crv, x, y, d } as Record<string, string>,
            pem: certificate.toString("pem"),
        };
    };

    const internalChain = (
        root: Awaited<ReturnType<typeof keyWithCertificate>>,
        active: Awaited<ReturnType<typeof keyWithCertificate>>,
        activeD: string,
    ) => ({
        $schema: schemaUrl("KeyChain"),
        metadata: { generation: 1 },
        spec: {
            id: "signing",
            usageType: "attestation",
            keySource: {
                type: "private-jwk",
                jwk: root.jwk,
                activeJwk: { ...active.jwk, d: activeD },
            },
            crt: [root.pem],
            activeCertificate: `${active.pem}\n${root.pem}`,
        },
    });

    it("reports only the refusal for an unreadable activeJwk.d of an internal chain", async () => {
        const root = await keyWithCertificate("Root CA", true);
        const active = await keyWithCertificate("Signer", false);
        const { item } = await planDocument(
            "KeyChain",
            internalChain(root, active, "${env:EUDIPLO_ACME__KEY_ACTIVE_D}"),
            { secrets: envSecrets({}), validate: true },
        );
        expect(item.action).toBe("blocked");
        // No INVALID_PRIVATE_KEY at /spec/keySource/activeJwk and no
        // certificate check of a key that was not read.
        expect(item.issues).toEqual([
            {
                severity: "error",
                code: "SECRET_REFERENCE_REFUSED",
                path: "/spec/keySource/activeJwk/d",
                message: expect.stringMatching(/EUDIPLO_ACME__KEY_ACTIVE_D/),
                resource: { kind: "KeyChain", id: "signing" },
            },
        ]);
    });

    it("checks the certificate of an internal chain against the activeJwk.d it reads", async () => {
        const root = await keyWithCertificate("Root CA", true);
        const active = await keyWithCertificate("Signer", false);
        const other = await keyWithCertificate("Other", false);
        const reference = "${env:EUDIPLO_ACME__KEY_ACTIVE_D}";
        const matching = await planDocument(
            "KeyChain",
            internalChain(root, active, reference),
            {
                secrets: envSecrets({
                    EUDIPLO_ACME__KEY_ACTIVE_D: active.jwk.d,
                }),
                validate: true,
            },
        );
        expect(matching.item.issues).toEqual([]);
        expect(matching.item.action).toBe("create");
        // A key that is not the certificate's: x and y are the active key's,
        // so the key the reference reads does not import.
        const mismatched = await planDocument(
            "KeyChain",
            internalChain(root, active, reference),
            {
                secrets: envSecrets({
                    EUDIPLO_ACME__KEY_ACTIVE_D: other.jwk.d,
                }),
                validate: true,
            },
        );
        expect(mismatched.item.action).toBe("blocked");
        expect(mismatched.item.issues).toContainEqual(
            expect.objectContaining({
                code: "INVALID_PRIVATE_KEY",
                path: "/spec/keySource/activeJwk",
            }),
        );
        expect(JSON.stringify(mismatched.item)).not.toContain(other.jwk.d);
    });

    it("reports no invalid key for an unreadable private key d of an internal chain", async () => {
        const root = privateJwk();
        const active = privateJwk();
        const { item } = await planDocument(
            "KeyChain",
            {
                $schema: schemaUrl("KeyChain"),
                metadata: { generation: 1 },
                spec: {
                    id: "signing",
                    usageType: "attestation",
                    keySource: {
                        type: "private-jwk",
                        jwk: { ...root, d: "${env:OPERATOR_D}" },
                        activeJwk: active,
                    },
                },
            },
            { secrets: envSecrets({}), validate: true },
        );
        expect(item.issues).toContainEqual(
            expect.objectContaining({
                code: "SECRET_REFERENCE_REFUSED",
                path: "/spec/keySource/jwk/d",
            }),
        );
        expect(item.issues).not.toContainEqual(
            expect.objectContaining({ code: "INVALID_PRIVATE_KEY" }),
        );
    });
});

describe("ConfigBundleService plan of fields that name a secret", () => {
    const TENANT = "acme";
    /** The service with the check of a stored secret as `assertAllowed`. */
    const createService = (assertAllowed: (...args: any[]) => unknown) => {
        const service = Object.create(
            ConfigBundleService.prototype,
        ) as ConfigBundleService;
        Reflect.set(service, "secretValues", { assertAllowed });
        // The operator's placeholders in a kms.json, resolved.
        Reflect.set(service, "kmsTenantConfigService", {
            resolvedForPlan: (_tenantId: string, spec: unknown) =>
                JSON.parse(
                    JSON.stringify(spec).replace(
                        "${VAULT_URL}",
                        "https://vault.acme.example",
                    ),
                ),
        });
        return service;
    };
    const doc = (
        kind: ConfigResourceKind,
        spec: Record<string, unknown>,
    ): ConfigDocument => ({
        $schema: schemaUrl(kind),
        kind,
        metadata: { generation: 1 },
        spec,
    });
    const item = (
        document: ConfigDocument,
        action: "create" | "update" | "unchanged" | "skip",
    ) => ({
        kind: document.kind,
        id:
            document.kind === "IssuanceConfig"
                ? "issuance"
                : document.kind === "KmsConfig"
                  ? "kms"
                  : String(document.spec.id),
        action,
        sourceVersion: "v1",
        targetVersion: "v1",
        migrations: [],
        issues: [],
    });
    const blockRefusedNamedSecrets = (
        service: ConfigBundleService,
        documents: ConfigDocument[],
        items: ReturnType<typeof item>[],
    ) =>
        (service as any).blockRefusedNamedSecrets(
            TENANT,
            documents,
            items,
        ) as Promise<{ code: string; path: string; message: string }[]>;
    const crm = { secretRef: "crm" };
    const apiKey = {
        type: "apiKey",
        config: { headerName: "x-api-key", value: crm },
    };
    const cases: [string, ConfigDocument, string][] = [
        [
            "WebhookEndpoint",
            doc("WebhookEndpoint", {
                id: "shop",
                url: "https://shop.example/hook",
                auth: apiKey,
            }),
            "/spec/auth/config/value",
        ],
        [
            "AttributeProvider",
            doc("AttributeProvider", {
                id: "crm-claims",
                url: "https://crm.example/claims",
                auth: apiKey,
            }),
            "/spec/auth/config/value",
        ],
        [
            "IssuanceConfig",
            doc("IssuanceConfig", {
                authorizationServers: [
                    { type: "external", issuer: "https://as.example" },
                    {
                        type: "chained",
                        upstream: {
                            issuer: "https://idp.example",
                            clientId: "eudiplo",
                            clientSecret: crm,
                        },
                    },
                ],
            }),
            "/spec/authorizationServers/1/upstream/clientSecret",
        ],
        [
            "KmsConfig",
            doc("KmsConfig", {
                providers: [
                    { id: "db", type: "db" },
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl: "${VAULT_URL}",
                        vaultToken: crm,
                    },
                ],
            }),
            "/spec/providers/1/vaultToken",
        ],
    ];

    it("blocks deleting a secret a stored KMS provider names, unless the bundle's KmsConfig replaces it", async () => {
        const service = createService(vi.fn());
        Reflect.set(service, "tenantSecrets", {
            usedBy: async () => [
                {
                    kind: "KmsConfig",
                    id: "vault",
                    description: "KMS provider 'vault'",
                },
            ],
        });
        const deleted = {
            kind: "Secret",
            id: "crm",
            action: "delete",
            sourceVersion: "stored",
            targetVersion: "deleted",
            migrations: [],
            issues: [],
        };
        const deleting = (documents: ConfigDocument[], items: unknown[]) =>
            (service as any).blockDeletingSecretsInUse(
                TENANT,
                documents,
                items,
            ) as Promise<{ code: string; message: string }[]>;

        expect(await deleting([], [{ ...deleted }])).toEqual([
            expect.objectContaining({
                code: "SECRET_IN_USE",
                message: expect.stringContaining("KMS provider 'vault'"),
            }),
        ]);
        const kms = doc("KmsConfig", { providers: [{ id: "db", type: "db" }] });
        expect(
            await deleting([kms], [{ ...deleted }, item(kms, "update")]),
        ).toEqual([]);
    });

    it("judges a KMS credential by the address its provider resolves to", async () => {
        const [, document] = cases.find(([kind]) => kind === "KmsConfig")!;
        const assertAllowed = vi.fn();

        await blockRefusedNamedSecrets(
            createService(assertAllowed),
            [document],
            [item(document, "create")],
        );

        expect(assertAllowed).toHaveBeenCalledWith(crm, {
            scope: { type: "tenant", tenantId: TENANT },
            field: "KmsConfig:providers.*.vaultToken",
            destination: "https://vault.acme.example",
        });
    });

    it("judges a KMS credential by the secret document of the same bundle", async () => {
        const [, kms] = cases.find(([kind]) => kind === "KmsConfig")!;
        const secret = doc("Secret", {
            id: "crm",
            uses: ["KmsConfig:providers.*.vaultToken"],
            destinations: ["https://other.example"],
            source: { type: "stored", value: "token" },
        });
        const assertAllowed = vi.fn();

        const issues = await blockRefusedNamedSecrets(
            createService(assertAllowed),
            [secret, kms],
            [item(secret, "create"), item(kms, "update")],
        );

        expect(issues).toEqual([
            expect.objectContaining({
                code: "NAMED_SECRET_REFUSED",
                path: "/spec/providers/1/vaultToken",
                message: expect.stringContaining("https://vault.acme.example"),
            }),
        ]);
        expect(assertAllowed).not.toHaveBeenCalled();
    });

    it.each(cases)(
        "blocks a %s whose field names a secret the tenant does not have, at its JSON pointer",
        async (_kind, document, path) => {
            const assertAllowed = vi.fn(async () => {
                throw new TenantSecretUnknown("crm");
            });
            const items = [item(document, "create")];

            const issues = await blockRefusedNamedSecrets(
                createService(assertAllowed),
                [document],
                items,
            );

            expect(issues).toEqual([
                expect.objectContaining({
                    code: "NAMED_SECRET_REFUSED",
                    path,
                    message: expect.stringContaining(
                        "the tenant has no secret 'crm'",
                    ),
                }),
            ]);
            expect(items[0].action).toBe("blocked");
            expect(assertAllowed).toHaveBeenCalledWith(
                crm,
                expect.objectContaining({
                    scope: { type: "tenant", tenantId: TENANT },
                }),
            );
        },
    );

    it("blocks a field that a stored secret refuses, with the secret's reason", async () => {
        const [, document, path] = cases[0];
        const items = [item(document, "update")];

        const issues = await blockRefusedNamedSecrets(
            createService(async () => {
                throw new TenantSecretRefused(
                    "crm",
                    "it may be sent only to https://crm.example",
                );
            }),
            [document],
            items,
        );

        expect(issues).toEqual([
            expect.objectContaining({ code: "NAMED_SECRET_REFUSED", path }),
        ]);
        expect(issues[0].message).toContain("https://crm.example");
    });

    it("judges by the secret document the plan writes, not the stored secret", async () => {
        const [, webhook] = cases[0];
        const secret = doc("Secret", {
            id: "crm",
            uses: ["AttributeProvider:auth.config.value"],
            destinations: ["https://shop.example"],
            source: { type: "stored", value: "key" },
        });
        const assertAllowed = vi.fn();
        const items = [item(secret, "create"), item(webhook, "create")];

        const issues = await blockRefusedNamedSecrets(
            createService(assertAllowed),
            [secret, webhook],
            items,
        );

        expect(issues).toEqual([
            expect.objectContaining({
                code: "NAMED_SECRET_REFUSED",
                message: expect.stringContaining(
                    "its uses do not list WebhookEndpoint:auth.config.value",
                ),
            }),
        ]);
        expect(assertAllowed).not.toHaveBeenCalled();
    });

    it("judges by a secret document the plan leaves unchanged, as the secret it keeps", async () => {
        const [, webhook] = cases[0];
        const secret = doc("Secret", {
            id: "crm",
            uses: ["AttributeProvider:auth.config.value"],
            destinations: ["https://shop.example"],
            source: { type: "stored" },
        });
        const assertAllowed = vi.fn();

        const issues = await blockRefusedNamedSecrets(
            createService(assertAllowed),
            [secret, webhook],
            [item(secret, "unchanged"), item(webhook, "update")],
        );

        expect(issues).toEqual([
            expect.objectContaining({ code: "NAMED_SECRET_REFUSED" }),
        ]);
        expect(assertAllowed).not.toHaveBeenCalled();
    });

    it("lets an error other than an unknown or refused secret propagate", async () => {
        const [, document] = cases[0];
        const failure = new Error("database unavailable");

        await expect(
            blockRefusedNamedSecrets(
                createService(async () => {
                    throw failure;
                }),
                [document],
                [item(document, "create")],
            ),
        ).rejects.toBe(failure);
    });

    it("does not check a document the plan leaves as it is", async () => {
        const [, document] = cases[0];
        const assertAllowed = vi.fn();

        expect(
            await blockRefusedNamedSecrets(
                createService(assertAllowed),
                [document],
                [item(document, "unchanged")],
            ),
        ).toEqual([]);
        expect(assertAllowed).not.toHaveBeenCalled();
    });
});

describe("ConfigBundleService plan of a secret's source", () => {
    const TENANT = "acme";
    const SHOP = "${env:EUDIPLO_ACME__SHOP_TOKEN}";
    const WEBHOOK = "WebhookEndpoint:auth.config.value";
    /**
     * The service with the tenant's stored secrets and the stored fields
     * that hold a string.
     */
    const createService = (
        stored: Array<{ id: string; source: TenantSecretSource }> = [],
        fields: StoredSecretField[] = [],
    ) => {
        const store = memorySecretStore();
        for (const secret of stored)
            store.put(TENANT, secret.id, {
                source: secret.source,
                uses: [WEBHOOK],
                allowAnyDestination: true,
            });
        const usage = new SecretUsage();
        usage.registerFields(async () => fields);
        const service = Object.create(
            ConfigBundleService.prototype,
        ) as ConfigBundleService;
        Reflect.set(
            service,
            "tenantSecrets",
            new TenantSecretService(
                store.repo,
                {} as AuditLogService,
                new SecretReferences(),
                usage,
            ),
        );
        return service;
    };
    const doc = (
        kind: ConfigResourceKind,
        spec: Record<string, unknown>,
    ): ConfigDocument => ({
        $schema: schemaUrl(kind),
        kind,
        metadata: { generation: 1 },
        spec,
    });
    const item = (
        document: ConfigDocument,
        action: "create" | "update" | "unchanged" | "skip" | "blocked",
    ) => ({
        kind: document.kind,
        id: resourceId(document),
        action,
        sourceVersion: "v1",
        targetVersion: "v1",
        migrations: [],
        issues: [] as unknown[],
    });
    const conflicts = (
        service: ConfigBundleService,
        documents: ConfigDocument[],
        items: Array<ReturnType<typeof item> | Record<string, unknown>>,
    ) =>
        (service as any).blockSecretSourceConflicts(
            TENANT,
            documents,
            items,
        ) as Promise<{ code: string; path: string; message: string }[]>;
    const secret = (source: Record<string, unknown>) =>
        doc("Secret", {
            id: "shop",
            uses: [WEBHOOK],
            allowAnyDestination: true,
            source,
        });
    const envShop = { type: "env" as const, name: "EUDIPLO_ACME__SHOP_TOKEN" };
    const webhook = (value: unknown) =>
        doc("WebhookEndpoint", {
            id: "orders",
            url: "https://shop.example/hook",
            auth: {
                type: "apiKey",
                config: { headerName: "x-api-key", value },
            },
        });
    const storedWebhook = {
        kind: "WebhookEndpoint",
        id: "orders",
        property: "auth",
        description: "webhook endpoint 'orders' (auth.config.value)",
        value: SHOP,
    };

    it("blocks a field that names the source of a secret the same bundle creates", async () => {
        const created = secret(envShop);
        const field = webhook(SHOP);
        const items = [item(created, "create"), item(field, "create")];

        const issues = await conflicts(
            createService(),
            [created, field],
            items,
        );

        expect(issues).toEqual([
            expect.objectContaining({
                code: "SECRET_REFERENCE_REFUSED",
                path: "/spec/auth/config/value",
                message: expect.stringContaining(
                    `it reads the source of the tenant's secret 'shop'`,
                ),
            }),
        ]);
        expect(items.map((entry) => entry.action)).toEqual([
            "create",
            "blocked",
        ]);
    });

    it("blocks a field that names the source of a stored secret", async () => {
        const field = webhook(SHOP);

        expect(
            await conflicts(
                createService([{ id: "shop", source: envShop }]),
                [field],
                [item(field, "update")],
            ),
        ).toEqual([
            expect.objectContaining({ code: "SECRET_REFERENCE_REFUSED" }),
        ]);
    });

    it("judges by the stored secret when the plan skips or blocks the bundle's secret", async () => {
        const changed = secret({ type: "env", name: "EUDIPLO_ACME__OTHER" });
        const field = webhook(SHOP);
        for (const action of ["skip", "blocked"] as const)
            expect(
                await conflicts(
                    createService([{ id: "shop", source: envShop }]),
                    [changed, field],
                    [item(changed, action), item(field, "update")],
                ),
            ).toEqual([
                expect.objectContaining({ code: "SECRET_REFERENCE_REFUSED" }),
            ]);
        // Written, the bundle's secret reads another source.
        expect(
            await conflicts(
                createService([{ id: "shop", source: envShop }]),
                [changed, field],
                [item(changed, "update"), item(field, "update")],
            ),
        ).toEqual([]);
        // A blocked secret of the bundle that the tenant lacks defines nothing.
        const created = secret(envShop);
        expect(
            await conflicts(
                createService(),
                [created, field],
                [item(created, "blocked"), item(field, "create")],
            ),
        ).toEqual([]);
    });

    it("lets a field name the source of a secret replace mode deletes", async () => {
        const field = webhook(SHOP);

        expect(
            await conflicts(
                createService([{ id: "shop", source: envShop }]),
                [field],
                [
                    item(field, "update"),
                    {
                        kind: "Secret",
                        id: "shop",
                        action: "delete",
                        sourceVersion: "stored",
                        targetVersion: "deleted",
                        migrations: [],
                        issues: [],
                    },
                ],
            ),
        ).toEqual([]);
    });

    it("blocks a new secret over a source a stored field names, unless the bundle rewrites that field", async () => {
        const created = secret(envShop);

        const items = [item(created, "create")];
        expect(
            await conflicts(
                createService([], [storedWebhook]),
                [created],
                items,
            ),
        ).toEqual([
            expect.objectContaining({
                code: "SECRET_SOURCE_NAMED",
                path: "/spec/source",
                message: expect.stringContaining(
                    `${SHOP} is named directly by webhook endpoint 'orders' (auth.config.value)`,
                ),
            }),
        ]);
        expect(items[0].action).toBe("blocked");

        // The bundle moves the field to the secret: both pass.
        const moved = webhook({ secretRef: "shop" });
        expect(
            await conflicts(
                createService([], [storedWebhook]),
                [created, moved],
                [item(created, "create"), item(moved, "update")],
            ),
        ).toEqual([]);
        // A field the plan leaves as it is still counts.
        expect(
            await conflicts(
                createService([], [storedWebhook]),
                [created, moved],
                [item(created, "create"), item(moved, "skip")],
            ),
        ).toEqual([expect.objectContaining({ code: "SECRET_SOURCE_NAMED" })]);
    });

    it("counts a stored field as rewritten only when the document holds its property", async () => {
        const created = secret(envShop);
        const field: StoredSecretField = {
            kind: "Tenant",
            id: TENANT,
            property: "statusListPublication",
            description: "the tenant's status list publication target",
            value: SHOP,
        };
        const tenant = (spec: Record<string, unknown>) =>
            doc("Tenant", { id: "tenant-doc", name: "Acme", ...spec });

        // The tenant's singleton matches by kind, whatever its ID.
        const moved = tenant({
            statusListPublication: { secretAccessKey: { secretRef: "shop" } },
        });
        expect(
            await conflicts(
                createService([], [field]),
                [created, moved],
                [item(created, "create"), item(moved, "update")],
            ),
        ).toEqual([]);
        // A document without the property keeps the stored key.
        const renamed = tenant({});
        expect(
            await conflicts(
                createService([], [field]),
                [created, renamed],
                [item(created, "create"), item(renamed, "update")],
            ),
        ).toEqual([expect.objectContaining({ code: "SECRET_SOURCE_NAMED" })]);
        // The same for a webhook endpoint without auth.
        const noAuth = doc("WebhookEndpoint", {
            id: "orders",
            url: "https://shop.example/hook",
        });
        expect(
            await conflicts(
                createService([], [storedWebhook]),
                [created, noAuth],
                [item(created, "create"), item(noAuth, "update")],
            ),
        ).toEqual([expect.objectContaining({ code: "SECRET_SOURCE_NAMED" })]);
    });

    it("counts the issuance configuration's servers as rewritten by a document with authorizationServers", async () => {
        const created = secret(envShop);
        const upstream: StoredSecretField = {
            kind: "IssuanceConfig",
            id: "chained-auth",
            property: "authorizationServers",
            description: "authorization server 'chained-auth'",
            value: SHOP,
        };
        const issuance = (spec: Record<string, unknown>) =>
            doc("IssuanceConfig", spec);
        const plan = (document: ConfigDocument) =>
            conflicts(
                createService([], [upstream]),
                [created, document],
                [item(created, "create"), item(document, "update")],
            );

        expect(await plan(issuance({ authorizationServers: [] }))).toEqual([]);
        expect(await plan(issuance({ batchSize: 2 }))).toEqual([
            expect.objectContaining({ code: "SECRET_SOURCE_NAMED" }),
        ]);
    });

    it("blocks changing a stored secret to a source a stored field names", async () => {
        const changed = secret(envShop);

        expect(
            await conflicts(
                createService(
                    [
                        {
                            id: "shop",
                            source: {
                                type: "env",
                                name: "EUDIPLO_ACME__OTHER",
                            },
                        },
                    ],
                    [storedWebhook],
                ),
                [changed],
                [item(changed, "update")],
            ),
        ).toEqual([expect.objectContaining({ code: "SECRET_SOURCE_NAMED" })]);
    });

    it("does not refuse a secret that already reads the source", async () => {
        const unchanged = secret(envShop);

        expect(
            await conflicts(
                createService(
                    [{ id: "shop", source: envShop }],
                    [storedWebhook],
                ),
                [unchanged],
                [item(unchanged, "update")],
            ),
        ).toEqual([]);
    });
});

describe("ConfigBundleService documents as the import leaves them", () => {
    const document = (
        kind: ConfigResourceKind,
        spec: Record<string, unknown>,
    ): ConfigDocument =>
        ({
            $schema: schemaUrl(kind),
            metadata: { generation: 1 },
            kind,
            spec,
        }) as unknown as ConfigDocument;

    /** `withKeptFields` with `stored` as the stored spec of every resource. */
    const keptFields = async (
        given: ConfigDocument,
        stored: Record<string, unknown> | undefined,
        change: { kind: ConfigResourceKind; action: string } = {
            kind: "WebhookEndpoint",
            action: "delete",
        },
    ) => {
        const service = Object.create(
            ConfigBundleService.prototype,
        ) as ConfigBundleService;
        const currentSpec = vi.fn(async () => stored);
        Reflect.set(service, "registry", new ConfigResourceRegistry());
        Reflect.set(service, "currentSpec", currentSpec);
        const [result] = await Reflect.get(service, "withKeptFields").call(
            service,
            "acme",
            [given],
            [{ ...change, id: "changed" }],
        );
        return { spec: result.spec, currentSpec };
    };

    it.each([
        "IssuanceConfig",
        "CredentialConfig",
        "PresentationConfig",
        "StatusList",
    ] as const)(
        "keeps the stored fields a %s document leaves out",
        async (kind) => {
            const { spec } = await keptFields(
                document(kind, { id: "a", cleared: null, unset: undefined }),
                { id: "a", cleared: "old", unset: "stored", omitted: "stored" },
            );

            expect(spec).toEqual({
                id: "a",
                cleared: null,
                unset: "stored",
                omitted: "stored",
            });
        },
    );

    it("keeps only the signing key chain of a trust list, whose profile goes back to the default", async () => {
        const { spec } = await keptFields(document("TrustList", { id: "tl" }), {
            id: "tl",
            keyChainId: "signing",
            profile: "wallet-providers",
        });

        expect(spec).toEqual({ id: "tl", keyChainId: "signing" });
    });

    it.each([
        ["Client", { secret: { secretRef: "app-secret" } }],
        [
            "Tenant",
            {
                statusListPublication: {
                    secretAccessKey: { secretRef: "s3-key" },
                },
            },
        ],
    ] as const)(
        "keeps only the field of a %s that can name a secret",
        async (kind, naming) => {
            const { spec } = await keptFields(document(kind, { name: "a" }), {
                name: "a",
                description: "stored",
                ...naming,
            });

            expect(spec).toEqual({ name: "a", ...naming });
        },
    );

    it("leaves a document of a new resource as it is", async () => {
        const given = document("PresentationConfig", { id: "new" });

        expect((await keptFields(given, undefined)).spec).toEqual(given.spec);
    });

    it("reads nothing for kinds that keep nothing", async () => {
        const { currentSpec } = await keptFields(
            document("WebhookEndpoint", { id: "hook" }),
            { id: "hook" },
        );

        expect(currentSpec).not.toHaveBeenCalled();
    });

    it.each([
        ["reads nothing when", "PresentationConfig", "update", 0],
        ["reads the stored fields when", "FederationTrustAnchor", "update", 1],
        ["reads the stored fields when", "TrustList", "update", 1],
    ] as const)(
        "%s the import changes only a %s (%s)",
        async (_, kind, action, reads) => {
            const { currentSpec } = await keptFields(
                document("PresentationConfig", { id: "p" }),
                { id: "p" },
                { kind, action },
            );

            expect(currentSpec).toHaveBeenCalledTimes(reads);
        },
    );
});
