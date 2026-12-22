import { describe, expect, it } from "vitest";
import { REMOVED_CHAINED_VP_MESSAGE } from "../domain/removed-authorization-servers.js";
import { IssuanceConfigSchema } from "./issuance.schema.js";

describe("IssuanceConfigSchema", () => {
    it("rejects the removed 'vp' option with a pointer to the oid4vp type", () => {
        const result = IssuanceConfigSchema.safeParse({
            authorizationServers: [
                {
                    type: "chained",
                    id: "legacy-vp",
                    upstream: {
                        issuer: "https://idp.example",
                        clientId: "eudiplo",
                    },
                    vp: { enabled: true, presentationConfigId: "pid" },
                },
            ],
        });

        expect(result.success).toBe(false);
        expect(result.error?.issues).toContainEqual(
            expect.objectContaining({
                code: "unrecognized_keys",
                message: REMOVED_CHAINED_VP_MESSAGE,
            }),
        );
    });

    it("keeps the generic message for other unknown keys", () => {
        const result = IssuanceConfigSchema.safeParse({
            authorizationServers: [
                {
                    type: "chained",
                    id: "chained",
                    upstream: {
                        issuer: "https://idp.example",
                        clientId: "eudiplo",
                    },
                    unknown: true,
                },
            ],
        });

        expect(result.error?.issues).toContainEqual(
            expect.objectContaining({ code: "unrecognized_keys" }),
        );
        expect(JSON.stringify(result.error?.issues)).not.toContain("oid4vp");
    });

    it.each([
        [{ role: "trust_anchor" }, ["federation", "role"]],
        [
            { enforceSigningPolicy: false },
            ["federation", "enforceSigningPolicy"],
        ],
    ])("rejects the unsupported federation option %o", (option, path) => {
        const result = IssuanceConfigSchema.safeParse({
            authorizationServers: [{ type: "built-in", id: "built-in" }],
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
        });

        expect(result.success).toBe(false);
        expect(result.error?.issues).toContainEqual(
            expect.objectContaining({ code: "custom", path }),
        );
    });

    it("accepts the leaf role with an enforced signing policy", () => {
        const result = IssuanceConfigSchema.safeParse({
            authorizationServers: [{ type: "built-in", id: "built-in" }],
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
        });

        expect(result.error?.issues).toBeUndefined();
    });

    describe("trust-list verifierKeyPem", () => {
        const pem =
            "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE\n-----END PUBLIC KEY-----";
        const parse = (verifierKeyPem: string) =>
            IssuanceConfigSchema.safeParse({
                authorizationServers: [
                    {
                        type: "built-in",
                        id: "built-in",
                        walletProviderTrustLists: [
                            { url: "https://trust.example/as", verifierKeyPem },
                        ],
                    },
                ],
                walletProviderTrustLists: [
                    { url: "https://trust.example/shared", verifierKeyPem },
                ],
            });

        it("accepts a PEM public key as the only verifier and trims it", () => {
            const result = parse(`\n${pem}\n`);

            expect(result.error?.issues).toBeUndefined();
            expect(result.data?.walletProviderTrustLists?.[0]).toEqual({
                url: "https://trust.example/shared",
                verifierKeyPem: pem,
            });
        });

        it("rejects a PEM block that is not a public key", () => {
            const result = parse(
                "-----BEGIN PRIVATE KEY-----\nMIGHAgEA\n-----END PRIVATE KEY-----",
            );

            expect(result.success).toBe(false);
            expect(
                result.error?.issues.map((issue) => issue.path.join(".")),
            ).toEqual(
                expect.arrayContaining([
                    "walletProviderTrustLists.0.verifierKeyPem",
                    "authorizationServers.0.walletProviderTrustLists.0.verifierKeyPem",
                ]),
            );
        });
    });

    describe("federation entity fields", () => {
        const b64 = (value: unknown) =>
            Buffer.from(JSON.stringify(value)).toString("base64url");
        const parse = (fields: Record<string, unknown>) =>
            IssuanceConfigSchema.safeParse({
                authorizationServers: [{ type: "built-in", id: "issuer" }],
                federation: {
                    entityId: "https://issuer.example.org",
                    trustAnchors: [
                        {
                            entityId: "https://ta.example.org",
                            entityConfigurationUri:
                                "https://ta.example.org/.well-known/openid-federation",
                        },
                    ],
                    ...fields,
                },
            });

        it.each([
            "https://issuer.example.org/issuers/tenant",
            "http://localhost:3000/issuers/root",
            "",
        ])("accepts the entity id '%s'", (entityId) => {
            expect(parse({ entityId }).error?.issues).toBeUndefined();
        });

        it.each([
            ["issuer", "is not a URL"],
            ["urn:example:issuer", "https or http URL"],
            ["HTTPS://issuer.example.org", "must be written as the URL"],
            ["https://issuer.example.org/?tenant=a", "query or fragment"],
            ["https://issuer.example.org#entity", "query or fragment"],
            ["https://user@issuer.example.org", "credentials"],
            ["https://issuer.example.org/x\nfoo", "whitespace"],
        ])(
            "rejects the entity id %j with one issue: %s",
            (entityId, reason) => {
                const issues = parse({ entityId }).error?.issues ?? [];
                expect(issues).toHaveLength(1);
                expect(issues[0]).toEqual(
                    expect.objectContaining({
                        path: ["federation", "entityId"],
                        message: expect.stringContaining(reason),
                    }),
                );
            },
        );

        it("accepts the entity configuration settings within their bounds", () => {
            for (const lifetime of [60, 31536000]) {
                expect(
                    parse({
                        entityTypes: ["openid_credential_verifier"],
                        authorityHints: ["https://intermediate.example.org"],
                        entityConfigurationLifetimeSeconds: lifetime,
                        trustMarks: [
                            `${b64({ alg: "ES256" })}.${b64({ trust_mark_type: "https://ta.example.org/marks/x" })}.c2ln`,
                        ],
                        entityMetadata: {
                            organization_name: "Example",
                            homepage_uri: "https://example.org",
                        },
                        includeTrustChain: true,
                    }).success,
                ).toBe(true);
            }
        });

        it.each([
            ["no entity type", { entityTypes: [] }],
            ["an unknown entity type", { entityTypes: ["openid_provider"] }],
            ["an authority hint that is no URL", { authorityHints: ["ta"] }],
            [
                "a lifetime below a minute",
                { entityConfigurationLifetimeSeconds: 59 },
            ],
            [
                "a lifetime above a year",
                { entityConfigurationLifetimeSeconds: 31536001 },
            ],
            [
                "a trust mark without trust_mark_type",
                { trustMarks: ["a.e30.c2ln"] },
            ],
            ["a trust mark that is no JWT", { trustMarks: ["not-a-jwt"] }],
            [
                "unknown federation_entity metadata",
                { entityMetadata: { federation_fetch_endpoint: "https://x" } },
            ],
        ])("rejects %s", (_case, fields) => {
            expect(parse(fields).success).toBe(false);
        });
    });

    it("accepts refreshTokenClaims token only while refresh tokens are on", () => {
        const withToken = (token: Record<string, unknown>) =>
            IssuanceConfigSchema.safeParse({
                authorizationServers: [
                    { type: "built-in", id: "issuer", token },
                ],
            });

        expect(withToken({ refreshTokenClaims: "token" }).success).toBe(true);
        expect(
            withToken({
                refreshTokenClaims: "token",
                refreshTokenEnabled: true,
            }).success,
        ).toBe(true);
        expect(
            withToken({
                refreshTokenClaims: "session",
                refreshTokenEnabled: false,
            }).success,
        ).toBe(true);
        const refused = withToken({
            refreshTokenClaims: "token",
            refreshTokenEnabled: false,
        });
        expect(refused.success).toBe(false);
        expect(refused.error?.issues[0]?.path).toEqual([
            "authorizationServers",
            0,
            "token",
            "refreshTokenClaims",
        ]);
    });

    it.each([
        {
            type: "chained",
            upstream: { issuer: "https://up.example", clientId: "c" },
        },
        { type: "oid4vp", presentationConfigId: "pid" },
    ])(
        "accepts only absolute redirect URIs without a fragment on $type",
        (server) => {
            const parse = (walletInitiatedRedirectUris: string[]) =>
                IssuanceConfigSchema.safeParse({
                    authorizationServers: [
                        { id: "as", ...server, walletInitiatedRedirectUris },
                    ],
                });

            expect(
                parse(["https://wallet.example/cb", "eu.wallet:/cb"]).success,
            ).toBe(true);
            for (const refused of [
                [],
                ["/callback"],
                ["https://wallet.example/cb#x"],
                Array.from(
                    { length: 101 },
                    (_, i) => `https://w${i}.example/cb`,
                ),
            ])
                expect(
                    parse(refused).error?.issues[0]?.path.slice(0, 3),
                ).toEqual([
                    "authorizationServers",
                    0,
                    "walletInitiatedRedirectUris",
                ]);
        },
    );
});
