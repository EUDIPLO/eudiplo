import { calculateJwkThumbprint } from "jose";
import { describe, expect, it } from "vitest";
import { assertS256CodeChallenge, checkPkce, checkS256Pkce } from "./pkce.js";
import { assertValidPushedAuthorizationRequest } from "./pushed-authorization-request.js";
import {
    assertCodeIssuedForGrant,
    assertIssuedToClient,
    authorizationDetailsForToken,
    authorizationDetailsForTokenResponse,
    builtInAccessTokenSettings,
    clientInstanceKeyThumbprint,
    enforcedRefreshTokenExpiry,
    findBuiltInAuthorizationServer,
    isTxCodeLocked,
    refreshTokenExpiresAt,
    refreshTokenPolicy,
    resolveRefreshTokenPolicy,
} from "./token-grant-rules.js";

const b64 = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = (payload: Record<string, unknown>) =>
    `${b64({ alg: "ES256" })}.${b64(payload)}.sig`;

describe("checkPkce", () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const s256 = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

    it("verifies S256 and plain challenges", () => {
        expect(checkPkce(s256, "S256", verifier)).toBe("valid");
        expect(checkPkce(s256, "S256", "other")).toBe("mismatch");
        expect(checkPkce("abc", "plain", "abc")).toBe("valid");
        expect(checkPkce("abc", undefined, "abc")).toBe("valid");
        expect(checkPkce(verifier, "S256", verifier)).toBe("mismatch");
    });

    it("requires a verifier only when a challenge was stored", () => {
        expect(checkPkce(s256, "S256", undefined)).toBe("missing_verifier");
        expect(checkPkce(s256, "S256", "")).toBe("missing_verifier");
        expect(checkPkce(undefined, undefined, undefined)).toBe("valid");
        expect(checkPkce(undefined, "S256", "anything")).toBe("valid");
    });
});

describe("checkS256Pkce", () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const s256 = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

    it("verifies the code_verifier against an S256 challenge", () => {
        expect(checkS256Pkce(s256, "S256", verifier)).toBe("valid");
        expect(checkS256Pkce(s256, "S256", "other")).toBe("mismatch");
        expect(checkS256Pkce(s256, "S256", undefined)).toBe("missing_verifier");
    });

    it("never accepts a code without an S256 challenge", () => {
        expect(checkS256Pkce(undefined, undefined, verifier)).toBe(
            "missing_challenge",
        );
        expect(checkS256Pkce(undefined, "S256", undefined)).toBe(
            "missing_challenge",
        );
        expect(checkS256Pkce(verifier, "plain", verifier)).toBe(
            "missing_challenge",
        );
        expect(checkS256Pkce(s256, undefined, verifier)).toBe(
            "missing_challenge",
        );
    });
});

describe("assertCodeIssuedForGrant", () => {
    const preAuthorized =
        "urn:ietf:params:oauth:grant-type:pre-authorized_code";

    it("accepts each code with the grant it was issued for", () => {
        expect(() =>
            assertCodeIssuedForGrant(preAuthorized, "pre_authorized_code"),
        ).not.toThrow();
        expect(() =>
            assertCodeIssuedForGrant(
                "authorization_code",
                "authorization_code",
            ),
        ).not.toThrow();
        // Wallet-initiated authorization without a credential offer.
        expect(() =>
            assertCodeIssuedForGrant("authorization_code", undefined),
        ).not.toThrow();
    });

    it("rejects switching the grant type", () => {
        expect(() =>
            assertCodeIssuedForGrant(
                "authorization_code",
                "pre_authorized_code",
            ),
        ).toThrow(expect.objectContaining({ code: "invalid_grant" }));
        expect(() =>
            assertCodeIssuedForGrant(preAuthorized, "authorization_code"),
        ).toThrow(expect.objectContaining({ code: "invalid_grant" }));
        expect(() =>
            assertCodeIssuedForGrant(preAuthorized, undefined),
        ).toThrow(expect.objectContaining({ code: "invalid_grant" }));
    });
});

describe("assertS256CodeChallenge", () => {
    const s256 = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

    it("accepts an S256 challenge", () => {
        expect(() => assertS256CodeChallenge(s256, "S256")).not.toThrow();
    });

    it("rejects a missing challenge", () => {
        expect(() => assertS256CodeChallenge(undefined, "S256")).toThrow(
            expect.objectContaining({ code: "invalid_request" }),
        );
        expect(() => assertS256CodeChallenge("", "S256")).toThrow(
            expect.objectContaining({ code: "invalid_request" }),
        );
    });

    it("rejects plain and a missing method", () => {
        expect(() => assertS256CodeChallenge(s256, "plain")).toThrow(
            expect.objectContaining({ code: "invalid_request" }),
        );
        expect(() => assertS256CodeChallenge(s256, undefined)).toThrow(
            expect.objectContaining({ code: "invalid_request" }),
        );
    });
});

describe("refreshTokenPolicy", () => {
    it("is enabled with 30 days without settings", () => {
        expect(refreshTokenPolicy(undefined)).toEqual({
            enabled: true,
            expiresInSeconds: 2592000,
            sealedClaims: false,
        });
        expect(refreshTokenPolicy({ lifetimeSeconds: 600 })).toEqual({
            enabled: true,
            expiresInSeconds: 2592000,
            sealedClaims: false,
        });
    });

    it("seals the claims only with refreshTokenClaims token and refresh tokens on", () => {
        expect(
            refreshTokenPolicy({ refreshTokenClaims: "token" }).sealedClaims,
        ).toBe(true);
        expect(
            refreshTokenPolicy({ refreshTokenClaims: "session" }).sealedClaims,
        ).toBe(false);
        expect(
            refreshTokenPolicy({
                refreshTokenClaims: "token",
                refreshTokenEnabled: false,
            }).sealedClaims,
        ).toBe(false);
    });

    it("is only disabled by refreshTokenEnabled false", () => {
        expect(refreshTokenPolicy({ refreshTokenEnabled: false }).enabled).toBe(
            false,
        );
        expect(refreshTokenPolicy({ refreshTokenEnabled: true }).enabled).toBe(
            true,
        );
    });

    it("uses the configured lifetime", () => {
        expect(
            refreshTokenPolicy({ refreshTokenExpiresInSeconds: 120 })
                .expiresInSeconds,
        ).toBe(120);
    });
});

describe("refresh token expiry", () => {
    const policy = { enabled: true, expiresInSeconds: 60 };
    const createdAt = new Date("2026-01-01T00:00:00Z");

    it("counts the lifetime from issuance", () => {
        expect(refreshTokenExpiresAt(policy, createdAt)).toEqual(
            new Date("2026-01-01T00:01:00Z"),
        );
    });

    it("enforces the stored expiry", () => {
        const stored = new Date("2026-02-01T00:00:00Z");
        expect(enforcedRefreshTokenExpiry(stored, createdAt, policy)).toBe(
            stored,
        );
    });

    it("bounds tokens stored without an expiry by the session creation", () => {
        expect(
            enforcedRefreshTokenExpiry(undefined, createdAt, policy),
        ).toEqual(new Date("2026-01-01T00:01:00Z"));
        expect(enforcedRefreshTokenExpiry(null, createdAt, policy)).toEqual(
            new Date("2026-01-01T00:01:00Z"),
        );
    });
});

describe("resolveRefreshTokenPolicy", () => {
    it("defaults to enabled with 30 days", () => {
        expect(resolveRefreshTokenPolicy({})).toEqual({
            enabled: true,
            expiresInSeconds: 2592000,
            sealedClaims: false,
        });
    });

    it("uses the token settings of the enabled built-in server only", () => {
        const servers = [
            {
                type: "oid4vp",
                token: {
                    refreshTokenEnabled: false,
                    refreshTokenExpiresInSeconds: 60,
                },
            },
            {
                type: "built-in",
                enabled: false,
                token: { refreshTokenEnabled: false },
            },
        ];
        expect(
            resolveRefreshTokenPolicy({ authorizationServers: servers }),
        ).toEqual({
            enabled: true,
            expiresInSeconds: 2592000,
            sealedClaims: false,
        });
        expect(
            resolveRefreshTokenPolicy({
                authorizationServers: [
                    ...servers,
                    {
                        type: "built-in",
                        token: { refreshTokenExpiresInSeconds: 120 },
                    },
                ],
            }),
        ).toEqual({
            enabled: true,
            expiresInSeconds: 120,
            sealedClaims: false,
        });
    });
});

describe("builtInAccessTokenSettings", () => {
    it("defaults to five minutes, the authorization server key chain and no DPoP", () => {
        expect(builtInAccessTokenSettings({})).toEqual({
            lifetimeSeconds: 300,
            signingKeyId: undefined,
            dpopRequired: false,
        });
    });

    it("uses the token settings and requireDPoP of the built-in server", () => {
        expect(
            builtInAccessTokenSettings({
                authorizationServers: [
                    {
                        type: "built-in",
                        token: {
                            lifetimeSeconds: 900,
                            signingKeyId: "as-key",
                        },
                        requireDPoP: true,
                    },
                ],
            }),
        ).toEqual({
            lifetimeSeconds: 900,
            signingKeyId: "as-key",
            dpopRequired: true,
        });
    });

    it("ignores the keys of other servers and falls back to dPopRequired", () => {
        expect(
            builtInAccessTokenSettings({
                dPopRequired: true,
                authorizationServers: [
                    {
                        type: "chained",
                        token: { signingKeyId: "chained-key" },
                        requireDPoP: false,
                    },
                    { type: "built-in" },
                ],
            }),
        ).toEqual({
            lifetimeSeconds: 300,
            signingKeyId: undefined,
            dpopRequired: true,
        });
    });

    it("ignores a disabled built-in server", () => {
        expect(
            builtInAccessTokenSettings({
                authorizationServers: [
                    {
                        type: "built-in",
                        enabled: false,
                        token: { lifetimeSeconds: 900 },
                        requireDPoP: true,
                    },
                ],
            }),
        ).toEqual({
            lifetimeSeconds: 300,
            signingKeyId: undefined,
            dpopRequired: false,
        });
    });
});

describe("findBuiltInAuthorizationServer", () => {
    it("returns the enabled built-in entry", () => {
        const builtIn = { type: "built-in", walletAttestationRequired: true };
        expect(
            findBuiltInAuthorizationServer({
                authorizationServers: [
                    { type: "built-in", enabled: false },
                    builtIn,
                ],
            }),
        ).toBe(builtIn);
        expect(findBuiltInAuthorizationServer({})).toBeUndefined();
    });
});

describe("isTxCodeLocked", () => {
    it("locks at the maximum", () => {
        expect(isTxCodeLocked(undefined, 5)).toBe(false);
        expect(isTxCodeLocked(4, 5)).toBe(false);
        expect(isTxCodeLocked(5, 5)).toBe(true);
    });
});

describe("assertIssuedToClient", () => {
    const attestation = jwt({ sub: "wallet" });

    it("rejects a client_id that contradicts the attestation", () => {
        expect(() =>
            assertIssuedToClient(undefined, "other", attestation),
        ).toThrow(
            expect.objectContaining({
                code: "invalid_client",
                description: "client_id does not match the client attestation",
            }),
        );
    });

    it("rejects a code redeemed by another client", () => {
        expect(() => assertIssuedToClient("a", "b", undefined)).toThrow(
            expect.objectContaining({ code: "invalid_grant" }),
        );
        expect(() => assertIssuedToClient("a", undefined, attestation)).toThrow(
            expect.objectContaining({ code: "invalid_grant" }),
        );
    });

    it("accepts matching or absent identifiers", () => {
        expect(() =>
            assertIssuedToClient("wallet", "wallet", attestation),
        ).not.toThrow();
        expect(() =>
            assertIssuedToClient("a", undefined, undefined),
        ).not.toThrow();
        expect(() =>
            assertIssuedToClient(undefined, "x", undefined),
        ).not.toThrow();
    });
});

describe("clientInstanceKeyThumbprint", () => {
    it("hashes cnf.jwk of the attestation", async () => {
        const jwk = {
            kty: "OKP",
            crv: "Ed25519",
            x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
        };
        expect(await clientInstanceKeyThumbprint(jwt({ cnf: { jwk } }))).toBe(
            await calculateJwkThumbprint(jwk, "sha256"),
        );
        expect(await clientInstanceKeyThumbprint(jwt({}))).toBeUndefined();
        expect(await clientInstanceKeyThumbprint(undefined)).toBeUndefined();
    });
});

describe("authorizationDetailsForToken", () => {
    const details = (...ids: string[]) =>
        ids.map((id) => ({
            type: "openid_credential",
            credential_configuration_id: id,
            credential_identifiers: [id],
        }));

    it("keeps openid_credential entries of the authorization request", () => {
        expect(
            authorizationDetailsForToken({
                auth_queries: {
                    authorization_details: [
                        {
                            type: "openid_credential",
                            credential_configuration_id: "pid",
                        },
                        {
                            type: "openid_credential",
                            credential_configuration_id: "",
                        },
                        { type: "other", credential_configuration_id: "x" },
                    ],
                },
                credentialPayload: {
                    credentialConfigurationIds: ["pid", "mdl"],
                },
            }),
        ).toEqual(details("pid"));
    });

    it("never authorizes a configuration outside the offer", () => {
        const offer = { credentialConfigurationIds: ["pid"] };
        expect(
            authorizationDetailsForToken({
                auth_queries: {
                    authorization_details: JSON.stringify([
                        {
                            type: "openid_credential",
                            credential_configuration_id: "pid",
                        },
                        {
                            type: "openid_credential",
                            credential_configuration_id: "mdl",
                        },
                    ]),
                },
                credentialPayload: offer,
            }),
        ).toEqual(details("pid"));
    });

    it("refuses a request that names no configuration of the offer instead of granting the offer", () => {
        expect(() =>
            authorizationDetailsForToken({
                auth_queries: {
                    authorization_details: [
                        {
                            type: "openid_credential",
                            credential_configuration_id: "does-not-exist",
                        },
                    ],
                },
                credentialPayload: { credentialConfigurationIds: ["pid"] },
            }),
        ).toThrow(
            expect.objectContaining({
                name: "OAuthError",
                code: "invalid_grant",
            }),
        );
    });

    it("uses the request as is without an offer", () => {
        expect(
            authorizationDetailsForToken({
                auth_queries: {
                    authorization_details: [
                        {
                            type: "openid_credential",
                            credential_configuration_id: "mdl",
                        },
                    ],
                },
            }),
        ).toEqual(details("mdl"));
    });

    it("falls back to the offer when the request names no configuration", () => {
        const offer = { credentialConfigurationIds: ["a"] };
        for (const authorization_details of [
            "{not json",
            "[]",
            [{ type: "other" }],
            [{ type: "openid_credential" }],
        ]) {
            expect(
                authorizationDetailsForToken({
                    auth_queries: { authorization_details },
                    credentialPayload: offer,
                }),
            ).toEqual(details("a"));
        }
        expect(authorizationDetailsForToken({})).toBeUndefined();
        expect(
            authorizationDetailsForToken({
                auth_queries: { authorization_details: [{ type: "other" }] },
            }),
        ).toBeUndefined();
    });
});

describe("authorizationDetailsForTokenResponse", () => {
    const details = [
        {
            type: "openid_credential",
            credential_configuration_id: "pid",
            credential_identifiers: ["pid"],
        },
    ];
    const authorizationCode = { flow: "authorization_code" };

    it("omits them for an authorization request by scope alone", () => {
        for (const auth_queries of [
            {},
            { authorization_details: "" },
            { authorization_details: "{not json" },
            { authorization_details: [{ type: "other" }] },
        ]) {
            expect(
                authorizationDetailsForTokenResponse(
                    { auth_queries, credentialPayload: authorizationCode },
                    details,
                ),
            ).toBeUndefined();
        }
        // A wallet-initiated request has no offer.
        expect(
            authorizationDetailsForTokenResponse({ auth_queries: {} }, details),
        ).toBeUndefined();
    });

    it("returns them when the authorization request named a configuration", () => {
        for (const authorization_details of [
            '[{"type":"openid_credential","credential_configuration_id":"pid"}]',
            [{ type: "openid_credential", credential_configuration_id: "pid" }],
        ]) {
            expect(
                authorizationDetailsForTokenResponse(
                    {
                        auth_queries: { authorization_details },
                        credentialPayload: authorizationCode,
                    },
                    details,
                ),
            ).toBe(details);
        }
    });

    it("returns them for a pre-authorized code", () => {
        const preAuthorized = { flow: "pre_authorized_code" };
        expect(
            authorizationDetailsForTokenResponse(
                { credentialPayload: preAuthorized },
                details,
            ),
        ).toBe(details);
        expect(
            authorizationDetailsForTokenResponse(
                { credentialPayload: preAuthorized },
                undefined,
            ),
        ).toBeUndefined();
    });
});

describe("assertValidPushedAuthorizationRequest", () => {
    it("accepts a FAPI 2.0 request", () => {
        expect(() =>
            assertValidPushedAuthorizationRequest({
                response_type: "code",
                client_id: "c",
                redirect_uri: "https://c/cb",
                code_challenge: "x",
                code_challenge_method: "S256",
            }),
        ).not.toThrow();
    });

    it("refuses a request object instead of ignoring it", () => {
        expect(() =>
            assertValidPushedAuthorizationRequest({
                request: "eyJ.eyJ.sig",
                response_type: "code",
                client_id: "c",
                redirect_uri: "https://c/cb",
                code_challenge: "x",
                code_challenge_method: "S256",
            }),
        ).toThrow(
            expect.objectContaining({
                code: "invalid_request",
                description:
                    "The request parameter (request object) is not supported",
            }),
        );
    });

    it("reports the first violated rule", () => {
        expect(() =>
            assertValidPushedAuthorizationRequest({ request_uri: "urn:x" }),
        ).toThrow(
            expect.objectContaining({
                code: "invalid_request",
                description:
                    "The request_uri parameter must not be sent to the PAR endpoint",
            }),
        );
        expect(() => assertValidPushedAuthorizationRequest({})).toThrow(
            expect.objectContaining({ code: "unsupported_response_type" }),
        );
    });
});
