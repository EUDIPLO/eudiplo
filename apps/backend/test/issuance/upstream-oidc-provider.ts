import { createHash } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import nock from "nock";

type SigningKey = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

/**
 * An OpenID provider for the chained authorization server, answered by nock.
 * It signs its ID tokens and puts the `nonce` of the sign-in into them, which
 * it takes from the redirect to its authorization endpoint, as a browser
 * would bring it.
 */
export class UpstreamOidcProvider {
    /** Nonces by the PKCE challenge of the authorization request. */
    private readonly nonces = new Map<string, string>();

    private constructor(
        readonly issuer: string,
        private readonly clientId: string,
        private readonly kid: string,
        private readonly key: SigningKey,
        private readonly jwks: { keys: object[] },
    ) {}

    static async create(
        issuer: string,
        clientId: string,
        kid = "upstream-key",
    ): Promise<UpstreamOidcProvider> {
        const { privateKey, publicKey } = await generateKeyPair("ES256");
        const jwk = await exportJWK(publicKey);
        return new UpstreamOidcProvider(issuer, clientId, kid, privateKey, {
            keys: [{ ...jwk, kid, use: "sig", alg: "ES256" }],
        });
    }

    /** Sees the redirects of the backend's authorize endpoint. */
    watch(backend: Server): void {
        backend.on(
            "request",
            (_request: IncomingMessage, response: ServerResponse) =>
                response.on("finish", () => {
                    const location = response.getHeader("location");
                    if (!String(location).startsWith(`${this.issuer}/`)) return;
                    const { searchParams } = new URL(String(location));
                    this.nonces.set(
                        searchParams.get("code_challenge")!,
                        searchParams.get("nonce")!,
                    );
                }),
        );
    }

    /** Answers the discovery document and the signing keys. */
    mockMetadata(document: object = {}): void {
        nock(this.issuer)
            .persist()
            .get("/.well-known/openid-configuration")
            .reply(200, {
                issuer: this.issuer,
                authorization_endpoint: `${this.issuer}/auth`,
                token_endpoint: `${this.issuer}/token`,
                jwks_uri: `${this.issuer}/certs`,
                response_types_supported: ["code"],
                ...document,
            })
            .get("/certs")
            .reply(200, this.jwks);
    }

    /**
     * Answers token requests with an ID token of `claims`.
     * @param code The only upstream code to answer; any if unset
     */
    mockTokens(
        claims: JWTPayload,
        { code, accessToken }: { code?: string; accessToken?: JWTPayload } = {},
    ): void {
        nock(this.issuer)
            .persist()
            .post("/token", (body) => !code || body.code === code)
            .reply(200, (request) =>
                this.tokenResponse(request, claims, accessToken),
            );
    }

    /** The answer to a token request, with an ID token for its sign-in. */
    async tokenResponse(
        request: Request,
        claims: JWTPayload,
        accessToken?: JWTPayload,
    ): Promise<Record<string, unknown>> {
        const form = new URLSearchParams(await request.text());
        const challenge = createHash("sha256")
            .update(form.get("code_verifier") ?? "")
            .digest("base64url");
        return {
            access_token: accessToken
                ? await this.sign(accessToken)
                : "upstream-access-token",
            token_type: "Bearer",
            expires_in: 3600,
            id_token: await this.sign({
                aud: this.clientId,
                nonce: this.nonces.get(challenge),
                ...claims,
            }),
        };
    }

    private sign(claims: JWTPayload): Promise<string> {
        const now = Math.floor(Date.now() / 1000);
        return new SignJWT({
            iss: this.issuer,
            iat: now,
            exp: now + 3600,
            ...claims,
        })
            .setProtectedHeader({ alg: "ES256", kid: this.kid })
            .sign(this.key);
    }
}
