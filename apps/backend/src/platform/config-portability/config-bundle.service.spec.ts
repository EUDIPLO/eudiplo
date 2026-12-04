import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { describe, expect, it } from "vitest";
import type { AuthSettings } from "../../auth/auth-settings.js";
import { SecretReferences } from "../secrets/application/secret-references.js";
import { ConfigBundleService } from "./config-bundle.service.js";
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

describe("ConfigBundleService plan of secret fields", () => {
    /**
     * A plan of one new WebhookEndpoint, with the steps that read the
     * database replaced: the tenant has no resources yet.
     */
    const plan = async (value: string) => {
        const registry = new ConfigResourceRegistry();
        const validated: ConfigDocument[] = [];
        const service = Object.create(
            ConfigBundleService.prototype,
        ) as ConfigBundleService;
        const members: Record<string, unknown> = {
            registry,
            migrationService: new ConfigMigrationService(registry),
            secrets: new SecretReferences({ check: () => undefined } as any),
            authSettings: { mode: "builtin" },
            documentValidationService: {
                validate: (document: ConfigDocument) => {
                    validated.push(document);
                    return [];
                },
                validateRegistrationCertificate: () => [],
            },
            ownershipService: {
                get: async () => ({ ownership: "file-managed", generation: 0 }),
            },
            assertBundle: () => undefined,
            configurationRevision: async () => "revision",
            planAssets: async () => [],
            systemOwnedKeyChainIds: async () => new Set(),
            exists: async () => false,
            keyChainAlgorithmIssue: () => undefined,
            storedAccessCertificate: async () => undefined,
            validateReferences: async () => [],
            blockKmsProviderInUse: async () => [],
            blockTrustListProfileChangesInUse: async () => [],
            trustAnchorEntityIdsAfter: async () => ({ registered: [] }),
            blockUnregisteredTrustAnchors: async () => [],
            blockChangingTrustAnchorsInUse: async () => [],
            blockIssuancePolicyConflicts: async () => [],
        };
        for (const [name, member] of Object.entries(members))
            Reflect.set(service, name, member);
        const document = {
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
        };
        const result = await service.plan(
            "acme",
            {
                manifest: {
                    tenant: "acme",
                    resources: [{ kind: "WebhookEndpoint", id: "crm" }],
                },
                documents: [document],
                assets: [],
            } as any,
            "create",
        );
        return { item: result.items[0], document: validated[0] };
    };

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
});
