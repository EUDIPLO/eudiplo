import {
    createHmac,
    createPublicKey,
    generateKeyPairSync,
    type KeyObject,
    sign as signBytes,
    verify as verifyBytes,
} from "node:crypto";
import {
    Controller,
    Get,
    type INestApplication,
    Logger,
    Req,
    UseGuards,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { type JWTHeaderParameters, type JWTPayload, SignJWT } from "jose";
import request from "supertest";
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import { OutboundUrlPolicyService } from "../webhook/outbound-url-policy.service.js";
import { AccessTokenAuthenticator } from "./access-token-authenticator.js";
import { JwtAuthGuard } from "./auth.guard.js";
import { AUTH_SETTINGS, readAuthSettings } from "./auth-settings.js";
import { CLIENTS_PROVIDER } from "./client/client.provider.js";
import { NOT_A_JWT_MESSAGE } from "./domain/access-token-shape.js";
import { JwtStrategy } from "./jwt.strategy.js";
import { OIDC_ISSUER_METADATA } from "./ports/oidc-issuer-metadata.js";
import { Public } from "./public.decorator.js";
import { effectiveRoles, Role } from "./roles/role.enum.js";
import { TenantService } from "./tenant/tenant.service.js";

const NOW = 1_800_000_000;
const MASTER_SECRET = "a-master-secret-of-at-least-32-characters";
const ISSUER = "https://idp.example.com/realms/eudiplo";
const AUDIENCE = "eudiplo-api";

/** What the guard answers when it has no reason to give. */
const GENERIC_REFUSAL = { message: "Unauthorized", statusCode: 401 };
const refusal = (message: string) => ({
    message,
    error: "Unauthorized",
    statusCode: 401,
});

const WRONG_TYPE =
    "Not an access token: its header names another typ than at+jwt or JWT";

@Controller()
class ProbeController {
    @Get("me")
    @UseGuards(JwtAuthGuard)
    me(@Req() req: { user: unknown }) {
        return req.user;
    }

    @Public()
    @Get("public")
    @UseGuards(JwtAuthGuard)
    public(@Req() req: { user?: unknown }) {
        return { user: req.user ?? null };
    }
}

const getClientById = vi.fn();
const tenant = { id: "acme", name: "Acme" };
const tenantService = {
    getTenant: vi.fn(async () => tenant),
    getTenantOfToken: vi.fn(async () => tenant),
};
const outbound = { get: vi.fn() };

/** An app whose only routes are behind the guard, with the given environment. */
async function appWith(
    env: Record<string, string>,
    issuerMetadata: object | null = null,
): Promise<INestApplication> {
    const config = {
        get: (key: string) => env[key],
        getOrThrow: (key: string) => env[key],
    };
    const moduleRef = await Test.createTestingModule({
        controllers: [ProbeController],
        providers: [
            JwtStrategy,
            { provide: AccessTokenAuthenticator, useExisting: JwtStrategy },
            { provide: ConfigService, useValue: config },
            {
                provide: AUTH_SETTINGS,
                useValue: readAuthSettings(config as never),
            },
            { provide: OIDC_ISSUER_METADATA, useValue: issuerMetadata },
            { provide: TenantService, useValue: tenantService },
            { provide: CLIENTS_PROVIDER, useValue: { getClientById } },
            { provide: OutboundUrlPolicyService, useValue: outbound },
        ],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    return app;
}

const call = (app: INestApplication, authorization?: string, path = "/me") => {
    const req = request(app.getHttpServer()).get(path);
    return authorization === undefined
        ? req
        : req.set("Authorization", authorization);
};

const bearer = (app: INestApplication, token: string) =>
    call(app, `Bearer ${token}`);

const b64 = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");

/** Signs exactly these claims, also invalid ones. */
const sign = (
    key: KeyObject | Uint8Array,
    header: JWTHeaderParameters,
    claims: object,
) =>
    new SignJWT(claims as JWTPayload)
        .setProtectedHeader(header)
        .sign(key as never);

const without = (claims: Record<string, unknown>, name: string) =>
    Object.fromEntries(
        Object.entries(claims).filter(([claim]) => claim !== name),
    );

/**
 * What the management API answers for a request's access token, over HTTP and
 * with real signatures, so that it does not depend on the JWT library.
 */
describe("Access token check", () => {
    let app: INestApplication;

    beforeEach(() => {
        // Only the clock: the HTTP requests need real timers.
        vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
        getClientById.mockReset();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    describe("built-in server", () => {
        const secret = new TextEncoder().encode(MASTER_SECRET);
        const claims = {
            iss: "eudiplo-service",
            sub: "shop",
            tenant_id: "acme",
            iat: NOW - 10,
            exp: NOW + 300,
        };
        const client = {
            clientId: "shop",
            tenantId: "acme",
            roles: [Role.SessionsRead],
        };
        const hs256 = (payload: object, key = secret) =>
            sign(key, { alg: "HS256" }, payload);

        beforeAll(async () => {
            app = await appWith({
                MASTER_SECRET,
                JWT_ISSUER: "eudiplo-service",
            });
        });
        afterAll(() => app.close());
        beforeEach(() => {
            getClientById.mockResolvedValue(client);
        });

        it("puts the resolved caller on the request", async () => {
            const response = await bearer(app, await hs256(claims)).expect(200);

            expect(response.body).toEqual({
                entity: tenant,
                roles: effectiveRoles([Role.SessionsRead]),
                client,
                subject: "shop",
                claims,
            });
        });

        it.each([
            ["another case of the scheme", (t: string) => `bEaReR ${t}`],
            ["several spaces", (t: string) => `Bearer   ${t}`],
            ["a tab", (t: string) => `Bearer\t${t}`],
            ["text after the token", (t: string) => `Bearer ${t} more`],
        ])("reads the token with %s", async (_, header) => {
            expect(await call(app, header(await hs256(claims)))).toHaveProperty(
                "status",
                200,
            );
        });

        it.each([
            ["no header", undefined],
            ["no token", () => "Bearer"],
            ["another scheme", (t: string) => `Basic ${t}`],
            ["the bare token", (t: string) => t],
            ["a longer scheme", (t: string) => `XBearer ${t}`],
        ])("refuses a request with %s", async (_, header) => {
            const token = await hs256(claims);

            const response = await call(app, header?.(token)).expect(401);

            expect(response.body).toEqual(GENERIC_REFUSAL);
            expect(response.headers).not.toHaveProperty("www-authenticate");
        });

        it.each(["opaque", "a.b", "a.b.c.d.e"])(
            "names a token that is no JWT: %s",
            async (token) => {
                const response = await bearer(app, token).expect(401);

                expect(response.body).toEqual(refusal(NOT_A_JWT_MESSAGE));
            },
        );

        it("leaves public routes open without resolving the caller", async () => {
            const response = await call(
                app,
                `Bearer ${await hs256(claims)}`,
                "/public",
            ).expect(200);

            expect(response.body).toEqual({ user: null });
            expect(getClientById).not.toHaveBeenCalled();
        });

        it.each([
            ["of another key", () => hs256(claims, new Uint8Array(32).fill(7))],
            [
                "signed with HS512 and the right key",
                () => sign(secret, { alg: "HS512" }, claims),
            ],
            [
                "without signature (alg none)",
                async () => `${b64({ alg: "none" })}.${b64(claims)}.`,
            ],
            [
                "with alg none and a signature",
                async () =>
                    `${b64({ alg: "none" })}.${b64(claims)}.${(await hs256(claims)).split(".")[2]}`,
            ],
            [
                "without its signature",
                async () =>
                    `${(await hs256(claims)).split(".").slice(0, 2).join(".")}.`,
            ],
            [
                "with changed claims",
                async () => {
                    const [header, , signature] = (await hs256(claims)).split(
                        ".",
                    );
                    return `${header}.${b64({ ...claims, sub: "root" })}.${signature}`;
                },
            ],
            ["with an unreadable header", async () => "x.y.z"],
            [
                "without alg",
                async () =>
                    `${b64({ typ: "JWT" })}.${b64(claims)}.${(await hs256(claims)).split(".")[2]}`,
            ],
            [
                "of another issuer",
                () => hs256({ ...claims, iss: "https://other.example.com" }),
            ],
            ["without issuer", () => hs256(without(claims, "iss"))],
            ["that is expired", () => hs256({ ...claims, exp: NOW - 1 })],
            ["that expires now", () => hs256({ ...claims, exp: NOW })],
            [
                "with an expiry that is no number",
                () => hs256({ ...claims, exp: String(NOW + 300) }),
            ],
            ["that is not valid yet", () => hs256({ ...claims, nbf: NOW + 1 })],
            [
                "with an issue time that is no number",
                () => hs256({ ...claims, iat: String(NOW) }),
            ],
            [
                "with a critical header that is not understood",
                async () => {
                    const input = `${b64({ alg: "HS256", crit: ["x"], x: 1 })}.${b64(claims)}`;
                    return `${input}.${createHmac("sha256", MASTER_SECRET).update(input).digest("base64url")}`;
                },
            ],
            [
                "with a start that is no number",
                () => hs256({ ...claims, nbf: String(NOW) }),
            ],
        ])("refuses a token %s", async (_, token) => {
            const response = await bearer(app, await token()).expect(401);

            expect(response.body).toEqual(GENERIC_REFUSAL);
            expect(getClientById).not.toHaveBeenCalled();
        });

        it("accepts a token up to the second before it expires and from the second it starts", async () => {
            expect(
                await bearer(
                    app,
                    await hs256({ ...claims, nbf: NOW, exp: NOW + 1 }),
                ),
            ).toHaveProperty("status", 200);
        });

        it("does not check the audience or the typ header", async () => {
            expect(
                await bearer(
                    app,
                    await sign(
                        secret,
                        { alg: "HS256", typ: "logout+jwt" },
                        { ...claims, aud: "anything" },
                    ),
                ),
            ).toHaveProperty("status", 200);
        });

        it("names the reason why the token's client is refused", async () => {
            getClientById.mockResolvedValue(null);

            const response = await bearer(app, await hs256(claims)).expect(401);

            expect(response.body).toEqual(
                refusal("The client of this token does not exist"),
            );
        });

        it("refuses a token without expiry as no access token", async () => {
            const response = await bearer(
                app,
                await hs256(without(claims, "exp")),
            ).expect(401);

            expect(response.body).toEqual(refusal("Not an access token"));
        });

        it("answers 500, not 401, when the client lookup fails", async () => {
            getClientById.mockRejectedValue(new Error("db down"));

            expect(await bearer(app, await hs256(claims))).toHaveProperty(
                "status",
                500,
            );
        });
    });

    /** Keys of each algorithm `OIDC_ALGORITHM` allows. */
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const keys = { RS256: rsa, PS256: rsa, ES256: ec };

    const externalClaims = {
        iss: ISSUER,
        aud: AUDIENCE,
        sub: "person-1",
        azp: "eudiplo-ui",
        tenant_id: "acme",
        roles: [Role.SessionsRead],
        iat: NOW - 10,
        exp: NOW + 300,
    };
    const jwk = (key: KeyObject, kid: string, extra = {}) => ({
        ...key.export({ format: "jwk" }),
        kid,
        use: "sig",
        ...extra,
    });
    const answerKeys = (...jwks: object[]) =>
        outbound.get.mockResolvedValue({
            status: 200,
            body: JSON.stringify({ keys: jwks }),
        });

    /** The external modes, each with its audience set. */
    const modes = {
        keycloak: (algorithm: string) =>
            appWith({
                OIDC: ISSUER,
                OIDC_AUDIENCE: AUDIENCE,
                OIDC_ALGORITHM: algorithm,
            }),
        generic: (algorithm: string) =>
            appWith(
                {
                    OIDC: ISSUER,
                    OIDC_PROVIDER: "generic",
                    OIDC_AUDIENCE: AUDIENCE,
                    OIDC_ALGORITHM: algorithm,
                },
                { issuer: ISSUER, jwks_uri: `${ISSUER}/jwks` },
            ),
    };

    describe.each(["RS256", "PS256", "ES256"] as const)(
        "external provider with %s",
        (algorithm) => {
            beforeEach(async () => {
                outbound.get.mockReset();
                answerKeys(jwk(keys[algorithm].publicKey, "key-1"));
                app = await modes.keycloak(algorithm);
            });
            afterEach(() => app.close());

            it("accepts only its tokens", async () => {
                for (const alg of ["RS256", "PS256", "ES256"] as const) {
                    const token = await sign(
                        keys[alg].privateKey,
                        { alg, kid: "key-1" },
                        externalClaims,
                    );
                    expect(await bearer(app, token)).toHaveProperty(
                        "status",
                        alg === algorithm ? 200 : 401,
                    );
                }
            });
        },
    );

    describe.each(["keycloak", "generic"] as const)(
        "external provider %s",
        (mode) => {
            const rs256 = (
                payload: object = externalClaims,
                header: object = {},
                key = rsa.privateKey,
            ) => sign(key, { alg: "RS256", kid: "key-1", ...header }, payload);

            beforeEach(async () => {
                outbound.get.mockReset();
                answerKeys(jwk(rsa.publicKey, "key-1"));
                app = await modes[mode]("RS256");
            });
            afterEach(() => app.close());

            it("puts the resolved caller on the request", async () => {
                const response = await bearer(app, await rs256()).expect(200);

                expect(response.body).toEqual({
                    entity: tenant,
                    roles: effectiveRoles([Role.SessionsRead]),
                    subject: "person-1",
                    authorizedParty: "eudiplo-ui",
                    claims: externalClaims,
                });
                expect(outbound.get).toHaveBeenCalledWith(
                    mode === "keycloak"
                        ? `${ISSUER}/protocol/openid-connect/certs`
                        : `${ISSUER}/jwks`,
                    expect.objectContaining({
                        trustedOrigins: ["https://idp.example.com"],
                    }),
                );
            });

            it("accepts an audience list that contains the configured one", async () => {
                expect(
                    await bearer(
                        app,
                        await rs256({
                            ...externalClaims,
                            aud: ["account", AUDIENCE],
                        }),
                    ),
                ).toHaveProperty("status", 200);
            });

            it.each(["JWT", "at+jwt", "application/AT+JWT"])(
                "accepts the typ header %s",
                async (typ) => {
                    expect(
                        await bearer(app, await rs256(externalClaims, { typ })),
                    ).toHaveProperty("status", 200);
                },
            );

            const foreign = generateKeyPairSync("rsa", {
                modulusLength: 2048,
            });
            it.each([
                [
                    "of an unknown key",
                    () => rs256(externalClaims, { kid: "key-2" }),
                ],
                [
                    "that names a known key but is signed with another",
                    () => rs256(externalClaims, {}, foreign.privateKey),
                ],
                [
                    "that carries its own key",
                    () =>
                        rs256(
                            externalClaims,
                            {
                                jwk: foreign.publicKey.export({
                                    format: "jwk",
                                }),
                            },
                            foreign.privateKey,
                        ),
                ],
                [
                    "signed with HS256 and the public key as the secret",
                    async () => {
                        const input = `${b64({ alg: "HS256", kid: "key-1" })}.${b64(externalClaims)}`;
                        const pem = rsa.publicKey.export({
                            type: "spki",
                            format: "pem",
                        });
                        return `${input}.${createHmac("sha256", pem).update(input).digest("base64url")}`;
                    },
                ],
                [
                    "without signature (alg none)",
                    async () =>
                        `${b64({ alg: "none", kid: "key-1" })}.${b64(externalClaims)}.`,
                ],
                [
                    "of another issuer",
                    () =>
                        rs256({
                            ...externalClaims,
                            iss: "https://idp.example.com/realms/other",
                        }),
                ],
                [
                    "whose issuer differs by a trailing slash",
                    () => rs256({ ...externalClaims, iss: `${ISSUER}/` }),
                ],
                ["without issuer", () => rs256(without(externalClaims, "iss"))],
                [
                    "for another audience",
                    () => rs256({ ...externalClaims, aud: "other-app" }),
                ],
                [
                    "for an audience that only contains the configured one",
                    () => rs256({ ...externalClaims, aud: `${AUDIENCE}-2` }),
                ],
                [
                    "for a list of other audiences",
                    () => rs256({ ...externalClaims, aud: ["a", "b"] }),
                ],
                [
                    "without audience",
                    () => rs256(without(externalClaims, "aud")),
                ],
                [
                    "that is expired",
                    () => rs256({ ...externalClaims, exp: NOW }),
                ],
                [
                    "that is not valid yet",
                    () => rs256({ ...externalClaims, nbf: NOW + 1 }),
                ],
            ])("refuses a token %s", async (_, token) => {
                const response = await bearer(app, await token()).expect(401);

                expect(response.body).toEqual(GENERIC_REFUSAL);
                expect(getClientById).not.toHaveBeenCalled();
            });

            it("accepts a token without kid only while the provider has one key", async () => {
                const token = await sign(
                    rsa.privateKey,
                    { alg: "RS256" },
                    externalClaims,
                );
                expect(await bearer(app, token)).toHaveProperty("status", 200);

                answerKeys(
                    jwk(rsa.publicKey, "key-1"),
                    jwk(foreign.publicKey, "key-2"),
                );
                vi.setSystemTime((NOW + 30) * 1000);
                expect(
                    await bearer(
                        app,
                        await rs256(
                            externalClaims,
                            { kid: "key-2" },
                            foreign.privateKey,
                        ),
                    ),
                ).toHaveProperty("status", 200);
                const response = await bearer(app, token).expect(401);
                expect(response.body).toEqual(GENERIC_REFUSAL);
            });

            it("treats a kid that is no string as absent", async () => {
                expect(
                    await bearer(app, await rs256(externalClaims, { kid: 1 })),
                ).toHaveProperty("status", 200);
            });

            it("finds the keys by kid alone, whatever alg the key set names", async () => {
                answerKeys(jwk(rsa.publicKey, "key-1", { alg: "RS512" }));

                expect(await bearer(app, await rs256())).toHaveProperty(
                    "status",
                    200,
                );
            });

            it("names the reason for a token of another type before it looks up the key", async () => {
                const response = await bearer(
                    app,
                    await rs256(externalClaims, {
                        typ: "logout+jwt",
                        kid: "unknown",
                    }),
                ).expect(401);

                expect(response.body).toEqual(refusal(WRONG_TYPE));
                expect(outbound.get).not.toHaveBeenCalled();
            });

            it("names the type also when the algorithm is wrong too", async () => {
                const response = await bearer(
                    app,
                    `${b64({ alg: "none", typ: "logout+jwt" })}.${b64(externalClaims)}.`,
                ).expect(401);

                expect(response.body).toEqual(refusal(WRONG_TYPE));
            });

            it("says that an encrypted token is no JWT, whatever its type", async () => {
                const response = await bearer(
                    app,
                    `${b64({ alg: "RSA-OAEP", typ: "id_token+jwt" })}.a.b.c.d`,
                ).expect(401);

                expect(response.body).toEqual(refusal(NOT_A_JWT_MESSAGE));
            });

            it("refuses a token without expiry with the reason", async () => {
                const response = await bearer(
                    app,
                    await rs256(without(externalClaims, "exp")),
                ).expect(401);

                expect(response.body).toEqual(
                    refusal("Access token has no expiry"),
                );
            });

            it("gives no reason when the key set cannot be read", async () => {
                outbound.get.mockRejectedValue(new Error("idp down"));

                const response = await bearer(app, await rs256()).expect(401);

                expect(response.body).toEqual(GENERIC_REFUSAL);
            });

            it("answers 500, not 401, when the client lookup fails", async () => {
                getClientById.mockRejectedValue(new Error("db down"));

                expect(await bearer(app, await rs256())).toHaveProperty(
                    "status",
                    500,
                );
            });
        },
    );

    /**
     * Invalid by RFC 7515 and RFC 7519 but accepted while passport-jwt checked
     * the tokens.
     */
    describe("tokens and keys the specifications do not allow", () => {
        /**
         * A 1024-bit RSA key and its signature of `externalClaims`, made once:
         * the tests create no weak key. Its private key was not kept.
         */
        const weak = createPublicKey({
            key: {
                kty: "RSA",
                e: "AQAB",
                n: "vV23XUvhbn2vhojAtIkKwEh2_9dDB3uLYQNSVI1dtLScESZhmTkSo6oIBAKiDljWRVfTnbtuq-ajjDSYZiMFjeFzg7gNmbAA7oEdEWzkJ3I8YskoVuwQNUwBqPJV3V69QQfRyT_rC88zfZuXCB9ftalNinqflYN6iprdbf2R7Hs",
            },
            format: "jwk",
        });
        const weakInput = `${b64({ alg: "RS256", kid: "weak" })}.${b64(externalClaims)}`;
        const weakSignature =
            "jAdCHC0QFmZ2j3TXAENI3Ch4_jx5Zv_AXEewDp7amR-sHQPCvEeYLZpMdGKsC2kDX4kEQye5RgIjtx98PNxDdn8e6TbCXCT2mQo3LKqDvQ6wizJSRcNpWWBHJsMzDxPBKNhpePd5NG_lYlDECswkprzXnwiC2P1nj63AAYbZHvA";
        const claims = JSON.stringify(externalClaims);

        /** Signs with node:crypto what jose refuses to sign. */
        const rs256 = (payload: string | Buffer, header: object = {}) => {
            const input = `${b64({ alg: "RS256", kid: "key-1", ...header })}.${Buffer.from(payload as string).toString("base64url")}`;
            return `${input}.${signBytes("sha256", Buffer.from(input), rsa.privateKey).toString("base64url")}`;
        };

        beforeEach(async () => {
            outbound.get.mockReset();
            answerKeys(jwk(rsa.publicKey, "key-1"), jwk(weak, "weak"));
            app = await modes.keycloak("RS256");
        });
        afterEach(() => app.close());

        it("warns the operator about the short key", async () => {
            const warn = vi.spyOn(Logger.prototype, "warn");

            expect(await bearer(app, rs256(claims))).toHaveProperty(
                "status",
                200,
            );

            expect(warn.mock.calls).toEqual([
                [expect.stringContaining("'weak'")],
            ]);
            warn.mockRestore();
        });

        it("refuses an RSA key under 2048 bits although the signature is valid", async () => {
            expect(
                verifyBytes(
                    "sha256",
                    Buffer.from(weakInput),
                    weak,
                    Buffer.from(weakSignature, "base64url"),
                ),
            ).toBe(true);

            const response = await bearer(app, `${weakInput}.${weakSignature}`);

            expect(response.status).toBe(401);
            expect(response.body).toEqual(GENERIC_REFUSAL);
        });

        it("signs valid tokens here", async () => {
            expect(await bearer(app, rs256(claims))).toHaveProperty(
                "status",
                200,
            );
        });

        it.each([
            [
                "an issue time that is no number",
                () =>
                    rs256(
                        JSON.stringify({ ...externalClaims, iat: String(NOW) }),
                    ),
            ],
            [
                "claims that are not UTF-8",
                () =>
                    rs256(
                        Buffer.from(
                            JSON.stringify({ ...externalClaims, name: "é" }),
                            "latin1",
                        ),
                    ),
            ],
            [
                "a critical header that is not understood",
                () => rs256(claims, { crit: ["x"], x: 1 }),
            ],
        ])("refuses %s", async (_, token) => {
            const response = await bearer(app, token()).expect(401);

            expect(response.body).toEqual(GENERIC_REFUSAL);
        });
    });

    describe("Keycloak without an audience", () => {
        beforeEach(async () => {
            outbound.get.mockReset();
            answerKeys(jwk(rsa.publicKey, "key-1"));
            app = await appWith({ OIDC: ISSUER });
        });
        afterEach(() => app.close());

        it("does not check the audience", async () => {
            expect(
                await bearer(
                    app,
                    await sign(
                        rsa.privateKey,
                        { alg: "RS256", kid: "key-1" },
                        { ...externalClaims, aud: "account" },
                    ),
                ),
            ).toHaveProperty("status", 200);
        });
    });
});
