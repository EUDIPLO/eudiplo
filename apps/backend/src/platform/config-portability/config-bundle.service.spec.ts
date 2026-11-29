import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { describe, expect, it } from "vitest";
import type { AuthSettings } from "../../auth/auth-settings.js";
import { ConfigBundleService } from "./config-bundle.service.js";
import { ConfigResourceRegistry } from "./config-resource.registry.js";
import type {
    ConfigBundleRequirement,
    ConfigDocument,
    ConfigResourceKind,
} from "./config-resource.types.js";
import { documentSourceHash } from "./config-source-hash.js";

describe("ConfigBundleService secret handling", () => {
    const service = Object.create(
        ConfigBundleService.prototype,
    ) as ConfigBundleService;
    Reflect.set(service, "registry", new ConfigResourceRegistry());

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
                "${env:ACME__ISSUANCECONFIG_ISSUANCE_AUTHORIZATIONSERVERS_1_UPSTREAM_CLIENTSECRET}",
        });
        expect(requirements).toMatchObject([
            {
                code: "SECRET_REQUIRED",
                path: "/spec/authorizationServers/1/upstream/clientSecret",
                placeholder:
                    "ACME__ISSUANCECONFIG_ISSUANCE_AUTHORIZATIONSERVERS_1_UPSTREAM_CLIENTSECRET",
                reference:
                    "${env:ACME__ISSUANCECONFIG_ISSUANCE_AUTHORIZATIONSERVERS_1_UPSTREAM_CLIENTSECRET}",
                message: expect.stringContaining(
                    "grant ACME__* to the tenant in the secret policy",
                ),
            },
        ]);
    });

    it("writes a stored secret reference as it is, and a value that only looks like one as a reference of its own", () => {
        const redact = Reflect.get(service, "redact") as (
            tenantId: string,
            kind: ConfigResourceKind,
            id: string,
            value: unknown,
            requirements: ConfigBundleRequirement[],
        ) => unknown;
        const hook = (value: string) => ({
            auth: { type: "apiKey", config: { headerName: "X", value } },
        });
        const stored = "${vault:kv/eudiplo/acme/crm#token}";

        // With a policy, a well-formed reference is no secret.
        Reflect.set(service, "secrets", { isShown: () => true });
        const requirements: ConfigBundleRequirement[] = [];
        expect(
            redact.call(
                service,
                "acme",
                "WebhookEndpoint",
                "crm",
                hook(stored),
                requirements,
            ),
        ).toEqual(hook(stored));
        expect(requirements).toEqual([]);

        // Without one, the text is a literal secret and is not exported.
        Reflect.set(service, "secrets", { isShown: () => false });
        expect(
            redact.call(
                service,
                "acme",
                "WebhookEndpoint",
                "crm",
                hook(stored),
                requirements,
            ),
        ).toEqual(hook("${env:ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE}"));
        Reflect.set(service, "secrets", undefined);
    });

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
        });
        expect(
            canonicalEntitySpec.call(service, "IssuanceConfig", {
                authorizationServers: [],
                walletAttestationStatusCheckMode: "strict",
            }).walletAttestationStatusCheckMode,
        ).toBe("strict");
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
        expect(spec.secret).toBe("${env:ACME_SHOP__CLIENT_APP_SECRET}");
        expect(requirements).toEqual([
            expect.objectContaining({
                code: "CLIENT_SECRET_REQUIRED",
                resource: { kind: "Client", id: "app" },
                path: "/spec/secret",
            }),
        ]);
    });

    it("asks for the secret of a built-in client, which is stored as a hash", () => {
        const { spec, requirements } = clientSpec("builtin", "$2b$04$hash");
        expect(spec.secret).toBe("${env:ACME_SHOP__CLIENT_APP_SECRET}");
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
