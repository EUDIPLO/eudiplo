import { describe, expect, it } from "vitest";
import {
    KEY_CHAIN_PRIVATE_KEY_FIELDS,
    kmsCredentialField,
    kmsCredentialFurtherDestinations,
    kmsCredentials,
    kmsCredentialUse,
    kmsNamedSecrets,
    kmsReservedFor,
    kmsSecretRefCredentials,
    secretFieldReferences,
    STATUS_LIST_PUBLICATION_SECRET_FIELD,
    secretFieldValues,
} from "./secret-fields.js";
import { parseSecretPolicyFile } from "./secret-policy-file.js";

const tenant = { type: "tenant", tenantId: "acme" } as const;

describe("secret fields", () => {
    it("lists the secret fields of each kind with the use the backend checks", () => {
        expect(
            secretFieldValues(
                "KmsConfig",
                {
                    providers: [
                        {
                            id: "csc",
                            type: "csc",
                            tokenUrl: "https://csc.example/token",
                            clientSecret: "${env:ACME_CSC}",
                            authorizeAuthData: [{ id: "pin", value: "1234" }],
                            baseUrl: "https://csc.example",
                        },
                    ],
                },
                tenant,
            ),
        ).toEqual([
            {
                path: "providers[0].clientSecret",
                at: ["providers", 0, "clientSecret"],
                value: "${env:ACME_CSC}",
                use: {
                    scope: tenant,
                    field: "KmsConfig:providers.*.clientSecret",
                    destination: "https://csc.example/token",
                },
            },
            {
                path: "providers[0].authorizeAuthData[0].value",
                at: ["providers", 0, "authorizeAuthData", 0, "value"],
                value: "1234",
                use: {
                    scope: tenant,
                    field: "KmsConfig:providers.*.authorizeAuthData.*.value",
                    destination: "https://csc.example",
                },
            },
        ]);
        expect(
            secretFieldValues(
                "IssuanceConfig",
                {
                    authorizationServers: [
                        { type: "oid4vp" },
                        {
                            type: "chained",
                            upstream: {
                                issuer: "https://idp.example",
                                clientSecret: "${env:ACME_IDP}",
                            },
                        },
                    ],
                },
                tenant,
            ),
        ).toEqual([
            {
                path: "authorizationServers[1].upstream.clientSecret",
                at: ["authorizationServers", 1, "upstream", "clientSecret"],
                value: "${env:ACME_IDP}",
                use: {
                    scope: tenant,
                    field: "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
                    destination: "https://idp.example",
                },
            },
        ]);
        expect(
            secretFieldValues(
                "AttributeProvider",
                {
                    url: "https://attributes.example",
                    auth: {
                        type: "apiKey",
                        config: { headerName: "x-key", value: "k" },
                    },
                },
                tenant,
            ).map(({ use }) => use),
        ).toEqual([
            {
                scope: tenant,
                field: "AttributeProvider:auth.config.value",
                destination: "https://attributes.example",
            },
        ]);
        expect(
            secretFieldValues("Client", { secret: "s" }, tenant).map(
                ({ path, use }) => [path, use.field],
            ),
        ).toEqual([["secret", "Client:secret"]]);
        expect(
            secretFieldValues("TrustList", { secret: "s" }, tenant),
        ).toEqual([]);
    });

    it("lists the value of a stored secret of the tenant, which is never sent", () => {
        const secret = (source: unknown) => ({
            id: "crm",
            uses: ["WebhookEndpoint:auth.config.value"],
            source,
        });

        expect(
            secretFieldValues(
                "Secret",
                secret({ type: "stored", value: "${EUDIPLO_ACME__CRM}" }),
                tenant,
            ),
        ).toEqual([
            {
                path: "source.value",
                at: ["source", "value"],
                value: "${EUDIPLO_ACME__CRM}",
                use: { scope: tenant, field: "Secret:source.value" },
            },
        ]);
        // A whole placeholder there is read as a reference, as in every
        // other secret field.
        expect(
            secretFieldReferences(
                "Secret",
                secret({ type: "stored", value: "${EUDIPLO_ACME__CRM}" }),
                tenant,
            ).spec,
        ).toMatchObject({
            source: { type: "stored", value: "${env:EUDIPLO_ACME__CRM}" },
        });
        // A stored secret without a value, and other sources, hold none.
        for (const source of [
            { type: "stored" },
            { type: "env", name: "EUDIPLO_ACME__CRM" },
            { type: "vault", mount: "kv", path: "eudiplo/acme/crm", key: "k" },
        ])
            expect(secretFieldValues("Secret", secret(source), tenant)).toEqual(
                [],
            );
    });

    it("lists the secret access key of a tenant's status list publication", () => {
        expect(
            secretFieldValues(
                "Tenant",
                {
                    statusListPublication: {
                        endpoint: "https://s3.example",
                        accessKeyId: "AKIA",
                        secretAccessKey: "${env:EUDIPLO_ACME__S3}",
                    },
                },
                tenant,
            ),
        ).toEqual([
            {
                path: "statusListPublication.secretAccessKey",
                at: ["statusListPublication", "secretAccessKey"],
                value: "${env:EUDIPLO_ACME__S3}",
                use: {
                    scope: tenant,
                    field: STATUS_LIST_PUBLICATION_SECRET_FIELD,
                    destination: "https://s3.example",
                },
            },
        ]);
        expect(STATUS_LIST_PUBLICATION_SECRET_FIELD).toBe(
            "Tenant:statusListPublication.secretAccessKey",
        );
        // Without an endpoint there is no destination.
        expect(
            secretFieldValues(
                "Tenant",
                { statusListPublication: { secretAccessKey: "s" } },
                tenant,
            ).map(({ use }) => use),
        ).toEqual([
            { scope: tenant, field: STATUS_LIST_PUBLICATION_SECRET_FIELD },
        ]);
        expect(secretFieldValues("Tenant", { name: "acme" }, tenant)).toEqual(
            [],
        );
    });

    it("lists the private keys d of a key chain without a destination", () => {
        expect(
            secretFieldValues(
                "KeyChain",
                {
                    keySource: {
                        type: "internal",
                        jwk: { kty: "EC", d: "${env:EUDIPLO_ACME__ROOT_D}" },
                        activeJwk: { kty: "EC", d: "literal" },
                    },
                },
                tenant,
            ),
        ).toEqual([
            {
                path: "keySource.jwk.d",
                at: ["keySource", "jwk", "d"],
                value: "${env:EUDIPLO_ACME__ROOT_D}",
                use: { scope: tenant, field: KEY_CHAIN_PRIVATE_KEY_FIELDS.jwk },
            },
            {
                path: "keySource.activeJwk.d",
                at: ["keySource", "activeJwk", "d"],
                value: "literal",
                use: {
                    scope: tenant,
                    field: KEY_CHAIN_PRIVATE_KEY_FIELDS.activeJwk,
                },
            },
        ]);
        expect(KEY_CHAIN_PRIVATE_KEY_FIELDS).toEqual({
            jwk: "KeyChain:keySource.jwk.d",
            activeJwk: "KeyChain:keySource.activeJwk.d",
        });
        // A public key, or no key source, has no secret field.
        expect(
            secretFieldValues(
                "KeyChain",
                { keySource: { jwk: { kty: "EC", x: "x" } } },
                tenant,
            ),
        ).toEqual([]);
        expect(secretFieldValues("KeyChain", {}, tenant)).toEqual([]);
    });

    it("rewrites a whole ${NAME} in the Tenant and KeyChain fields", () => {
        expect(
            secretFieldReferences(
                "Tenant",
                {
                    statusListPublication: {
                        endpoint: "https://s3.example",
                        secretAccessKey: "${EUDIPLO_ACME__S3}",
                    },
                },
                tenant,
            ).spec,
        ).toEqual({
            statusListPublication: {
                endpoint: "https://s3.example",
                secretAccessKey: "${env:EUDIPLO_ACME__S3}",
            },
        });
        expect(
            secretFieldReferences(
                "KeyChain",
                { keySource: { jwk: { kty: "EC", d: "${EUDIPLO_ACME__D}" } } },
                tenant,
            ).spec,
        ).toEqual({
            keySource: { jwk: { kty: "EC", d: "${env:EUDIPLO_ACME__D}" } },
        });
    });

    it("reserves the secrets kms.json names to KMS credentials of the tenant", () => {
        const named = kmsNamedSecrets({
            providers: [
                {
                    type: "vault",
                    vaultToken: "${ACME_TOKEN}",
                },
                {
                    type: "http",
                    auth: { token: "${vault:kv/acme/kms#token@2}" },
                },
            ],
        });
        expect([...named]).toEqual(["env:ACME_TOKEN", "vault:kv/acme/kms#token"]);
        const reference = {
            source: "env",
            reference: "${env:ACME_TOKEN}",
            variable: "ACME_TOKEN",
        } as const;
        expect(
            kmsReservedFor(named, reference, {
                scope: tenant,
                field: "WebhookEndpoint:auth.config.value",
            }),
        ).toBe("KmsConfig");
        expect(
            kmsReservedFor(named, reference, {
                scope: tenant,
                field: "KmsConfig:providers.*.vaultToken",
            }),
        ).toBeUndefined();
        expect(
            kmsReservedFor(named, reference, {
                scope: { type: "instance" },
                field: "WebhookEndpoint:auth.config.value",
            }),
        ).toBeUndefined();
    });
});

describe("placeholders in secret fields", () => {
    it("reads a whole ${NAME} in a secret field as a reference", () => {
        const spec = {
            url: "${EUDIPLO_ACME__CRM_URL}",
            auth: {
                type: "apiKey",
                config: { headerName: "x-key", value: "${EUDIPLO_ACME__CRM}" },
            },
        };
        expect(
            secretFieldReferences("WebhookEndpoint", spec, tenant),
        ).toEqual({
            spec: {
                url: "${EUDIPLO_ACME__CRM_URL}",
                auth: {
                    type: "apiKey",
                    config: {
                        headerName: "x-key",
                        value: "${env:EUDIPLO_ACME__CRM}",
                    },
                },
            },
            issues: [],
        });
        // The input is left as it is.
        expect(spec.auth.config.value).toBe("${EUDIPLO_ACME__CRM}");
        expect(
            secretFieldReferences(
                "Client",
                { secret: "${EUDIPLO_ACME__CLIENT}" },
                tenant,
            ).spec,
        ).toEqual({ secret: "${env:EUDIPLO_ACME__CLIENT}" });
    });

    it("refuses a default in a secret field and leaves other values alone", () => {
        const withDefault = { secret: "${EUDIPLO_ACME__CLIENT:changeme}" };
        expect(secretFieldReferences("Client", withDefault, tenant)).toEqual({
            spec: withDefault,
            issues: [
                {
                    path: "secret",
                    at: ["secret"],
                    message:
                        "${EUDIPLO_ACME__CLIENT} in a secret field is read when it is used and has no default; set EUDIPLO_ACME__CLIENT instead of a default, or write the value",
                },
            ],
        });
        for (const secret of [
            "plain",
            "${env:EUDIPLO_ACME__CLIENT}",
            "$${EUDIPLO_ACME__CLIENT}",
            "x-${EUDIPLO_ACME__CLIENT}",
        ]) {
            const spec = { secret };
            expect(secretFieldReferences("Client", spec, tenant).spec).toBe(
                spec,
            );
        }
    });

    it("reads a whole ${NAME} in a KMS credential as a reference", () => {
        const kms = {
            providers: [
                {
                    id: "v",
                    type: "vault",
                    vaultUrl: "https://vault.example",
                    vaultToken: "${EUDIPLO_ACME__V}",
                },
                {
                    id: "csc",
                    type: "csc",
                    tokenUrl: "https://csc.example/token",
                    baseUrl: "https://csc.example",
                    clientSecret: "x-${EUDIPLO_ACME__CSC}",
                },
            ],
        };
        const { spec, issues } = secretFieldReferences("KmsConfig", kms, tenant);
        expect(issues).toEqual([]);
        expect(spec).toEqual({
            providers: [
                { ...kms.providers[0], vaultToken: "${env:EUDIPLO_ACME__V}" },
                kms.providers[1],
            ],
        });
        expect(kms.providers[0].vaultToken).toBe("${EUDIPLO_ACME__V}");
        // The instance's global kms.json is read the same way.
        expect(
            secretFieldReferences("KmsConfig", kms, { type: "instance" }).spec,
        ).toEqual(spec);
        expect(
            secretFieldReferences(
                "KmsConfig",
                {
                    providers: [
                        { id: "v", type: "vault", vaultToken: "${V:token}" },
                    ],
                },
                { type: "instance" },
            ).issues.map(({ path }) => path),
        ).toEqual(["providers[0].vaultToken"]);
    });
});

describe("secret policy file", () => {
    it("hands the whole object to SecretPolicy.create", () => {
        const file = {
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: "${env:SHARED}",
                            fields: ["Client:secret"],
                            destinations: ["https://a.example"],
                        },
                    ],
                },
            },
        };
        expect(parseSecretPolicyFile(JSON.stringify(file))).toEqual({
            grants: file,
        });
        // Removed keys are named by SecretPolicy.create, not here.
        expect(
            parseSecretPolicyFile(JSON.stringify({ sources: {} })).grants,
        ).toEqual({ sources: {} });
    });

    it.each([
        ["{", "the file is no valid JSON"],
        ["[]", "the file is no JSON object"],
        ["null", "the file is no JSON object"],
        ['"text"', "the file is no JSON object"],
    ])("refuses %s", (text, message) => {
        expect(() => parseSecretPolicyFile(text)).toThrow(message);
    });
});

describe("the field of a KMS credential", () => {
    it("names a credential by its path, with * for the provider and positions", () => {
        expect(kmsCredentialField(["vaultToken"])).toBe(
            "KmsConfig:providers.*.vaultToken",
        );
        expect(kmsCredentialField(["authorizeAuthData", 2, "value"])).toBe(
            "KmsConfig:providers.*.authorizeAuthData.*.value",
        );
        // The field a use of the credential is checked with.
        expect(
            kmsCredentialUse(tenant, { type: "http" }, ["auth", "token"]).field,
        ).toBe(kmsCredentialField(["auth", "token"]));
    });
});

describe("the addresses that receive what a KMS credential obtains", () => {
    it("names baseUrl for an OAuth client secret, whose access token goes there", () => {
        expect(
            kmsCredentialFurtherDestinations({ type: "http" }, [
                "auth",
                "clientSecret",
            ]),
        ).toEqual(["baseUrl"]);
        expect(
            kmsCredentialFurtherDestinations({ type: "csc" }, ["clientSecret"]),
        ).toEqual(["baseUrl"]);
        // The credential itself still goes to the token endpoint.
        expect(
            kmsCredentialUse(
                tenant,
                {
                    type: "csc",
                    tokenUrl: "https://idp.example/token",
                    baseUrl: "https://csc.example",
                },
                ["clientSecret"],
            ).destination,
        ).toBe("https://idp.example/token");
    });

    it("names none for a credential that is sent to one address only", () => {
        expect(
            kmsCredentialFurtherDestinations({ type: "http" }, [
                "auth",
                "token",
            ]),
        ).toEqual([]);
        expect(
            kmsCredentialFurtherDestinations({ type: "csc" }, ["sad"]),
        ).toEqual([]);
        expect(
            kmsCredentialFurtherDestinations({ type: "csc" }, [
                "authorizeAuthData",
                0,
                "value",
            ]),
        ).toEqual([]);
        expect(
            kmsCredentialFurtherDestinations({ type: "vault" }, ["vaultToken"]),
        ).toEqual([]);
    });
});

describe("KMS credentials that name a secret", () => {
    const provider = {
        id: "csc",
        type: "csc",
        clientSecret: "${env:EUDIPLO_ACME__CSC}",
        sad: { secretRef: "sad" },
        authorizeAuthData: [
            { id: "PIN", value: { secretRef: "pin" } },
            { id: "OTP", value: "123456" },
        ],
    };

    it("finds the credentials that name a secret, and only those", () => {
        expect(kmsSecretRefCredentials(provider)).toEqual([
            { path: ["sad"], secretRef: "sad" },
            { path: ["authorizeAuthData", 0, "value"], secretRef: "pin" },
        ]);
    });

    it("leaves them out of the credentials that hold a string", () => {
        expect(kmsCredentials(provider).map((c) => c.path)).toEqual([
            ["clientSecret"],
            ["authorizeAuthData", 1, "value"],
        ]);
    });

    it("does not read a secretRef outside a credential field", () => {
        expect(
            kmsSecretRefCredentials({
                id: "vault",
                type: "vault",
                description: { secretRef: "x" },
            }),
        ).toEqual([]);
    });
});
