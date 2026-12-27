import {
    decodeJwt,
    decodeProtectedHeader,
    exportJWK,
    generateKeyPair,
    SignJWT,
} from "jose";
import { describe, expect, it, vi } from "vitest";
import type { AuthenticSourceConfig } from "../../configuration/issuance/schemas/authentic-source.schema.js";
import { AuthenticSourceAuthorizationFailed } from "../domain/authentic-source-authorization.js";
import { Etsi119478Client } from "./etsi-119478-client.js";

const NOW = new Date();

const source = (
    overrides: Partial<AuthenticSourceConfig> = {},
): AuthenticSourceConfig =>
    ({
        type: "etsi-119478",
        id: "registry",
        issuer: "https://as.example",
        authorizationEndpoint: "https://as.example/authorize",
        tokenEndpoint: "https://as.example/token",
        jwksUri: "https://as.example/jwks",
        retrieveEndpoint: "https://asip.example/retrieve",
        clientId: "eudiplo",
        keyChainId: "kc",
        holderBinding: {
            fields: [{ presented: ["family_name"], source: ["family_name"] }],
        },
        ...overrides,
    }) as AuthenticSourceConfig;

const signer = {
    signJWT: vi.fn(async (payload: Record<string, unknown>) =>
        new SignJWT(payload)
            .setProtectedHeader({ alg: "HS256", kid: "kc-key" })
            .sign(new Uint8Array(32)),
    ),
    getEntity: vi.fn(async (_tenantId: string, id: string) => ({
        // The key chain ID is its usage type, except for the default "kc".
        usageType: id === "kc" ? "access" : id,
        activeCertificate:
            "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
    })),
};

const json = (status: number, body: unknown, headers = {}) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", ...headers },
    });

describe("Etsi119478Client", () => {
    it("pushes the authorization request with a client assertion signed by the key chain", async () => {
        const fetch = vi.fn(async () =>
            json(201, { request_uri: "urn:par:1", expires_in: 60 }),
        );
        const client = new Etsi119478Client(fetch as never, signer, () => NOW);
        const url = await client.authorizationUrl(
            "t",
            source({
                pushedAuthorizationRequestEndpoint: "https://as.example/par",
                sendCertificate: true,
            }),
            {
                redirectUri: "https://eudiplo/cb",
                state: "s",
                codeChallenge: "c",
                nonce: "n",
            },
        );
        expect(url).toBe(
            "https://as.example/authorize?client_id=eudiplo&request_uri=urn%3Apar%3A1",
        );
        const [, init] = fetch.mock.calls[0] as unknown as [
            string,
            RequestInit,
        ];
        const body = new URLSearchParams(init.body as string);
        expect(body.get("scope")).toBe("verify retrieve openid");
        expect(body.get("code_challenge_method")).toBe("S256");
        expect(decodeJwt(body.get("client_assertion") as string)).toMatchObject(
            { iss: "eudiplo", sub: "eudiplo", aud: "https://as.example" },
        );
        expect(signer.signJWT).toHaveBeenCalledWith(
            expect.anything(),
            { x5c: ["AAAA"] },
            "t",
            "kc",
        );
    });

    it.each([
        "attestation",
        "statusList",
        "trustList",
        "federation",
        "authorizationServer",
        "encrypt",
    ])(
        "signs no client assertion with a key chain of usage type %s",
        async (keyChainId) => {
            const fetch = vi.fn();
            const client = new Etsi119478Client(
                fetch as never,
                signer,
                () => NOW,
            );
            signer.signJWT.mockClear();
            const refusal = `Key chain "${keyChainId}" has usage type "${keyChainId}"; authenticSources[].keyChainId needs a key chain with usage type "access".`;

            // Without PAR nothing is signed yet, but the person must not sign
            // in for a token request that cannot be made.
            for (const pushedAuthorizationRequestEndpoint of [
                "https://as.example/par",
                undefined,
            ]) {
                await expect(
                    client.authorizationUrl(
                        "t",
                        source({
                            keyChainId,
                            pushedAuthorizationRequestEndpoint,
                        }),
                        {
                            redirectUri: "https://eudiplo/cb",
                            state: "s",
                            codeChallenge: "c",
                            nonce: "n",
                        },
                    ),
                ).rejects.toThrow(refusal);
            }
            await expect(
                client.exchangeCode("t", source({ keyChainId }), {
                    code: "code",
                    codeVerifier: "v",
                    redirectUri: "https://eudiplo/cb",
                    nonce: "n",
                }),
            ).rejects.toThrow(refusal);
            expect(signer.signJWT).not.toHaveBeenCalled();
            expect(fetch).not.toHaveBeenCalled();
        },
    );

    it("sends the person directly to the authorization endpoint without PAR", async () => {
        const client = new Etsi119478Client(
            vi.fn() as never,
            signer,
            () => NOW,
        );
        const url = new URL(
            await client.authorizationUrl(
                "t",
                source({
                    holderBinding: {
                        ...source().holderBinding,
                        from: "access_token",
                    },
                }),
                {
                    redirectUri: "https://eudiplo/cb",
                    state: "s",
                    codeChallenge: "c",
                    nonce: "n",
                },
            ),
        );
        expect(Object.fromEntries(url.searchParams)).toMatchObject({
            response_type: "code",
            client_id: "eudiplo",
            scope: "verify retrieve",
            state: "s",
            code_challenge: "c",
        });
    });

    it("exchanges the code with DPoP, retries with the server's nonce and verifies the ID token", async () => {
        const asKeys = await generateKeyPair("ES256");
        const jwk = { ...(await exportJWK(asKeys.publicKey)), kid: "as" };
        const idToken = (nonce: string) =>
            new SignJWT({ nonce, family_name: "Rossi" })
                .setProtectedHeader({ alg: "ES256", kid: "as" })
                .setIssuer("https://as.example")
                .setAudience("eudiplo")
                .setIssuedAt()
                .setExpirationTime("5m")
                .sign(asKeys.privateKey);
        const proofs: string[] = [];
        const fetch = vi.fn(async (url: string, init?: RequestInit) => {
            if (url.endsWith("/jwks")) return json(200, { keys: [jwk] });
            proofs.push((init?.headers as Record<string, string>).DPoP);
            if (proofs.length === 1)
                return json(
                    400,
                    { error: "use_dpop_nonce" },
                    { "dpop-nonce": "n-1" },
                );
            return json(200, {
                access_token: "at",
                token_type: "DPoP",
                expires_in: 120,
                id_token: await idToken("nonce"),
            });
        });
        const client = new Etsi119478Client(fetch as never, signer, () => NOW);
        const { token, expiresInSeconds } = await client.exchangeCode(
            "t",
            source(),
            {
                code: "code",
                codeVerifier: "v",
                redirectUri: "https://eudiplo/cb",
                nonce: "nonce",
            },
        );
        expect(expiresInSeconds).toBe(120);
        expect(token.holder).toMatchObject({ family_name: "Rossi" });
        expect(token.dpopPrivateJwk.d).toBeDefined();
        expect(decodeProtectedHeader(proofs[1]).typ).toBe("dpop+jwt");
        expect(decodeProtectedHeader(proofs[1]).jwk).not.toHaveProperty("d");
        expect(decodeJwt(proofs[1])).toMatchObject({
            htm: "POST",
            htu: "https://as.example/token",
            nonce: "n-1",
        });

        await expect(
            client.exchangeCode("t", source(), {
                code: "code",
                codeVerifier: "v",
                redirectUri: "https://eudiplo/cb",
                nonce: "another nonce",
            }),
        ).rejects.toBeInstanceOf(AuthenticSourceAuthorizationFailed);
    });

    it("refuses a bearer token", async () => {
        const fetch = vi.fn(async () =>
            json(200, { access_token: "at", token_type: "Bearer" }),
        );
        const client = new Etsi119478Client(fetch as never, signer, () => NOW);
        await expect(
            client.exchangeCode("t", source(), {
                code: "code",
                codeVerifier: "v",
                redirectUri: "https://eudiplo/cb",
                nonce: "n",
            }),
        ).rejects.toThrow("expected DPoP");
    });

    it("refuses an ID token signed with a shared secret", async () => {
        const secret = new Uint8Array(32);
        const fetch = vi.fn(async (url: string) => {
            if (url.endsWith("/jwks"))
                return json(200, {
                    keys: [{ kty: "oct", kid: "as", k: "A".repeat(43) }],
                });
            return json(200, {
                access_token: "at",
                token_type: "DPoP",
                expires_in: 120,
                id_token: await new SignJWT({ nonce: "n" })
                    .setProtectedHeader({ alg: "HS256", kid: "as" })
                    .setIssuer("https://as.example")
                    .setAudience("eudiplo")
                    .setIssuedAt()
                    .setExpirationTime("5m")
                    .sign(secret),
            });
        });
        const client = new Etsi119478Client(fetch as never, signer, () => NOW);
        await expect(
            client.exchangeCode("t", source(), {
                code: "code",
                codeVerifier: "v",
                redirectUri: "https://eudiplo/cb",
                nonce: "n",
            }),
        ).rejects.toBeInstanceOf(AuthenticSourceAuthorizationFailed);
    });

    it("retries I3 Retrieve once with the nonce of a 401 use_dpop_nonce and keeps it", async () => {
        const keys = await generateKeyPair("ES256", { extractable: true });
        const token = {
            accessToken: "at",
            dpopPrivateJwk: await exportJWK(keys.privateKey),
            dpopPublicJwk: await exportJWK(keys.publicKey),
        };
        const proofs: string[] = [];
        const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
            proofs.push((init?.headers as Record<string, string>).DPoP);
            if (proofs.length === 1)
                return new Response(null, {
                    status: 401,
                    headers: {
                        "www-authenticate":
                            'DPoP error="use_dpop_nonce", error_description="nonce"',
                        "dpop-nonce": "rs-1",
                    },
                });
            return json(200, {
                attributes: [],
                provider: { legalName: "Registry" },
            });
        });
        const client = new Etsi119478Client(fetch as never, signer, () => NOW);
        const answer = await client.retrieve(source(), token, ["family_name"]);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(decodeJwt(proofs[0]).nonce).toBeUndefined();
        expect(decodeJwt(proofs[1])).toMatchObject({
            htm: "POST",
            htu: "https://asip.example/retrieve",
            nonce: "rs-1",
        });
        expect(answer.token.dpopNonce).toBe("rs-1");
    });
});
