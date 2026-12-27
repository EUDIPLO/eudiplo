import {
    createLocalJWKSet,
    errors,
    exportJWK,
    generateKeyPair,
    type JWTPayload,
    SignJWT,
    UnsecuredJWT,
} from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
    assertDiscoveryDocument,
    UpstreamSignInRefused,
    type UpstreamTokenChecks,
    verifiedAccessTokenClaims,
    verifiedIdTokenClaims,
} from "./verify-upstream-tokens.js";

const ISSUER = "https://idp.example";
const CLIENT_ID = "eudiplo";
const NONCE = "nonce-of-this-sign-in";
const now = () => Math.floor(Date.now() / 1000);

type Key = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let key: Key;
let otherKey: Key;
let checks: UpstreamTokenChecks;

beforeAll(async () => {
    const pair = await generateKeyPair("ES256");
    key = pair.privateKey;
    otherKey = (await generateKeyPair("ES256")).privateKey;
    checks = {
        issuer: ISSUER,
        clientId: CLIENT_ID,
        keys: createLocalJWKSet({
            keys: [{ ...(await exportJWK(pair.publicKey)), kid: "key-1" }],
        }),
        clockToleranceSeconds: 5,
    };
});

const sign = (
    claims: JWTPayload,
    { signer = key, kid = "key-1" }: { signer?: Key; kid?: string } = {},
) => new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid }).sign(signer);

const idClaims = (changes: JWTPayload = {}): JWTPayload => ({
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: "alice",
    iat: now(),
    exp: now() + 300,
    nonce: NONCE,
    ...changes,
});

describe("upstream ID token", () => {
    it.each<[string, JWTPayload]>([
        ["one audience", {}],
        ["azp of this client", { azp: CLIENT_ID }],
        [
            "several audiences and azp of this client",
            { aud: [CLIENT_ID, "account"], azp: CLIENT_ID },
        ],
        ["an exp within the clock tolerance", { exp: now() - 1 }],
    ])("is accepted with %s", async (_, changes) => {
        const claims = idClaims(changes);
        await expect(
            verifiedIdTokenClaims(await sign(claims), NONCE, checks),
        ).resolves.toEqual(claims);
    });

    // Each changes one thing in a token that is otherwise accepted.
    it.each<[string, JWTPayload, string]>([
        ["another issuer", { iss: "https://evil.example" }, '"iss"'],
        ["the issuer with a slash", { iss: `${ISSUER}/` }, '"iss"'],
        ["no issuer", { iss: undefined }, '"iss"'],
        ["another audience", { aud: "other-client" }, '"aud"'],
        ["no audience", { aud: undefined }, '"aud"'],
        ["another azp", { azp: "other-client" }, "(azp)"],
        [
            "several audiences without azp",
            { aud: [CLIENT_ID, "account"] },
            "(no azp)",
        ],
        ["a past exp", { exp: now() - 60 }, '"exp"'],
        ["no exp", { exp: undefined }, '"exp"'],
        ["no iat", { iat: undefined }, '"iat"'],
        ["another nonce", { nonce: "of-another-sign-in" }, "(nonce)"],
        ["no nonce", { nonce: undefined }, "(nonce)"],
        ["no user", { sub: undefined }, '"sub"'],
        ["an empty user", { sub: "" }, "(sub)"],
    ])("is refused with %s", async (_, changes, reason) => {
        const refused = verifiedIdTokenClaims(
            await sign(idClaims(changes)),
            NONCE,
            checks,
        );
        await expect(refused).rejects.toThrow(UpstreamSignInRefused);
        await expect(refused).rejects.toThrow(reason);
    });

    it("is refused if the session has no nonce", async () => {
        await expect(
            verifiedIdTokenClaims(
                await sign(idClaims({ nonce: undefined })),
                undefined,
                checks,
            ),
        ).rejects.toThrow("(nonce)");
    });

    it("is refused if it is missing", async () => {
        await expect(
            verifiedIdTokenClaims(undefined, NONCE, checks),
        ).rejects.toThrow("no ID token");
    });

    it("is refused with the signature of another key", async () => {
        await expect(
            verifiedIdTokenClaims(
                await sign(idClaims(), { signer: otherKey }),
                NONCE,
                checks,
            ),
        ).rejects.toThrow("signature verification failed");
    });

    it("is refused with a key the provider does not publish", async () => {
        await expect(
            verifiedIdTokenClaims(
                await sign(idClaims(), { signer: otherKey, kid: "key-2" }),
                NONCE,
                checks,
            ),
        ).rejects.toThrow("no applicable key");
    });

    it("is refused unsigned, or signed with the client secret", async () => {
        const keys = vi.fn();
        for (const token of [
            new UnsecuredJWT(idClaims()).encode(),
            await new SignJWT(idClaims())
                .setProtectedHeader({ alg: "HS256" })
                .sign(
                    new TextEncoder().encode("a client secret of 32 bytes...."),
                ),
        ])
            await expect(
                verifiedIdTokenClaims(token, NONCE, { ...checks, keys }),
            ).rejects.toThrow(UpstreamSignInRefused);
        // The algorithm is refused before a key is looked up.
        expect(keys).not.toHaveBeenCalled();
    });

    it("is refused without its claims in the error", async () => {
        const error = await verifiedIdTokenClaims(
            await sign(idClaims({ aud: "other", email: "alice@example.org" })),
            NONCE,
            checks,
        ).catch((reason) => reason);
        expect(JSON.stringify({ ...error, cause: error.cause })).not.toContain(
            "alice",
        );
    });

    it.each([
        ["HTTP 503", new Error("HTTP 503")],
        ["malformed", new errors.JWKSInvalid("JSON Web Key Set malformed")],
    ])("is refused if the keys cannot be read: %s", async (reason, error) => {
        const keys = vi.fn().mockRejectedValue(error);
        await expect(
            verifiedIdTokenClaims(await sign(idClaims()), NONCE, {
                ...checks,
                keys,
            }),
        ).rejects.toThrow(
            new RegExp(`keys for the ID token could not be read: .*${reason}`),
        );
    });
});

describe("upstream access token", () => {
    const accessClaims = (changes: JWTPayload = {}): JWTPayload => ({
        iss: ISSUER,
        aud: "account",
        sub: "alice",
        exp: now() + 300,
        azp: CLIENT_ID,
        realm_access: { roles: ["member"] },
        ...changes,
    });

    it.each<[string, JWTPayload]>([
        ["azp", {}],
        ["client_id", { azp: undefined, client_id: CLIENT_ID }],
        ["neither azp nor client_id", { azp: undefined }],
    ])("adds its claims if it is verified, with %s", async (_, changes) => {
        const claims = accessClaims(changes);
        await expect(
            verifiedAccessTokenClaims(await sign(claims), "alice", checks),
        ).resolves.toEqual({ claims: JSON.parse(JSON.stringify(claims)) });
    });

    it.each<[string, JWTPayload, string]>([
        ["another issuer", { iss: "https://evil.example" }, '"iss"'],
        ["a past exp", { exp: now() - 60 }, '"exp"'],
        ["no exp", { exp: undefined }, '"exp"'],
        ["another user", { sub: "bob" }, "(sub)"],
        ["no user", { sub: undefined }, "(sub)"],
        ["another azp", { azp: "other-client" }, "(azp)"],
        ["another client_id", { client_id: "other-client" }, "(client_id)"],
    ])("is ignored with %s", async (_, changes, reason) => {
        await expect(
            verifiedAccessTokenClaims(
                await sign(accessClaims(changes)),
                "alice",
                checks,
            ),
        ).resolves.toEqual({ ignored: expect.stringContaining(reason) });
    });

    it("is ignored with the signature of another key, or unsigned", async () => {
        for (const token of [
            await sign(accessClaims(), { signer: otherKey }),
            new UnsecuredJWT(accessClaims()).encode(),
        ])
            await expect(
                verifiedAccessTokenClaims(token, "alice", checks),
            ).resolves.toEqual({ ignored: expect.any(String) });
    });

    it("adds nothing if it is opaque or missing", async () => {
        for (const token of ["opaque", undefined])
            await expect(
                verifiedAccessTokenClaims(token, "alice", checks),
            ).resolves.toEqual({});
    });
});

describe("upstream discovery document", () => {
    const jwks_uri = `${ISSUER}/jwks`;

    it("is accepted for the configured issuer", () => {
        expect(() =>
            assertDiscoveryDocument({ issuer: ISSUER, jwks_uri }, ISSUER),
        ).not.toThrow();
    });

    it.each([
        ["another issuer", { issuer: "https://evil.example", jwks_uri }],
        ["a trailing slash", { issuer: `${ISSUER}/`, jwks_uri }],
        ["no issuer", { jwks_uri }],
        ["no jwks_uri", { issuer: ISSUER }],
        ["a relative jwks_uri", { issuer: ISSUER, jwks_uri: "/jwks" }],
    ])("is refused with %s", (_, document) => {
        expect(() => assertDiscoveryDocument(document, ISSUER)).toThrow(
            UpstreamSignInRefused,
        );
    });
});
