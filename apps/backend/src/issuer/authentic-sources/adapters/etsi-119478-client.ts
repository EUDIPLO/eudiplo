import { createHash, randomUUID } from "node:crypto";
import {
    createLocalJWKSet,
    decodeJwt,
    exportJWK,
    generateKeyPair,
    importJWK,
    type JSONWebKeySet,
    type JWK,
    type JWSHeaderParameters,
    type JWTPayload,
    jwtVerify,
    SignJWT,
} from "jose";
import { z } from "zod";
import { authenticSourceKeyChainUsageRefusal } from "../../configuration/issuance/domain/authentic-source-key-chain.js";
import type { AuthenticSourceConfig } from "../../configuration/issuance/schemas/authentic-source.schema.js";
import {
    AuthenticSourceAuthorizationFailed,
    type AuthenticSourceToken,
} from "../domain/authentic-source-authorization.js";
import {
    type RetrieveResponse,
    RetrieveResponseSchema,
    type VerifyResponse,
    VerifyResponseSchema,
} from "../domain/etsi-119478.js";
import type {
    AsipAnswer,
    AuthenticSourceClient,
    AuthorizationRequestParameters,
} from "../ports/authentic-source-client.js";

/**
 * Signature algorithms accepted for ID tokens of an authentic source. The
 * local key set already refuses `none` and HMAC; the list also keeps out
 * any algorithm not named here (defense in depth).
 */
const ID_TOKEN_ALGORITHMS = [
    "ES256",
    "ES384",
    "ES512",
    "PS256",
    "PS384",
    "PS512",
    "RS256",
    "RS384",
    "RS512",
    "EdDSA",
    "Ed25519",
] as const;

/** Signs the private_key_jwt client assertion with the tenant's key chain. */
export interface ClientAssertionSigner {
    signJWT(
        payload: JWTPayload,
        header: JWSHeaderParameters,
        tenantId: string,
        keyId?: string,
    ): Promise<string>;
    getEntity(
        tenantId: string,
        id: string,
    ): Promise<{ usageType: unknown; activeCertificate: string }>;
}

const CLIENT_ASSERTION_TYPE =
    "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

const DEFAULT_SCOPE = "verify retrieve";

/** Token lifetime assumed when the token response has no `expires_in`. */
const DEFAULT_TOKEN_LIFETIME_SECONDS = 300;

const ParResponseSchema = z.looseObject({
    request_uri: z.string().min(1),
});

const TokenResponseSchema = z.looseObject({
    access_token: z.string().min(1),
    token_type: z.string(),
    expires_in: z.number().positive().optional(),
    id_token: z.string().optional(),
});

function base64url(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64url");
}

function pemChainToX5c(pem: string): string[] {
    return [
        ...pem.matchAll(
            /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/g,
        ),
    ].map((m) => (m[1] ?? "").replace(/\s+/g, ""));
}

/**
 * The OAuth client side of ETSI TS 119 478 clause 6.1.3 and the I2 Verify
 * and I3 Retrieve calls of clauses 6.1.1 and 6.1.2: authorization code flow
 * with PKCE (S256) and optional pushed authorization requests (RFC 9126),
 * client authentication with private_key_jwt signed by the KMS provider of
 * the tenant's key chain, and DPoP-bound tokens (RFC 9449). Every request
 * goes through the given fetch, which applies the outbound URL policy.
 */
export class Etsi119478Client implements AuthenticSourceClient {
    constructor(
        private readonly fetch: typeof globalThis.fetch,
        private readonly signer: ClientAssertionSigner,
        private readonly clock: () => Date = () => new Date(),
    ) {}

    async authorizationUrl(
        tenantId: string,
        source: AuthenticSourceConfig,
        parameters: AuthorizationRequestParameters,
    ): Promise<string> {
        const params = new URLSearchParams({
            response_type: "code",
            client_id: source.clientId,
            redirect_uri: parameters.redirectUri,
            scope: this.scope(source),
            state: parameters.state,
            nonce: parameters.nonce,
            code_challenge: parameters.codeChallenge,
            code_challenge_method: "S256",
        });
        const url = new URL(source.authorizationEndpoint);
        if (!source.pushedAuthorizationRequestEndpoint) {
            // Without a client assertion here, a key chain that cannot sign
            // the one for the token request is refused before the sign-in.
            await this.clientAssertionKeyChain(tenantId, source);
            for (const [key, value] of params) url.searchParams.set(key, value);
            return url.toString();
        }
        params.set("client_assertion_type", CLIENT_ASSERTION_TYPE);
        params.set(
            "client_assertion",
            await this.clientAssertion(tenantId, source),
        );
        const response = await this.fetch(
            source.pushedAuthorizationRequestEndpoint,
            {
                method: "POST",
                headers: {
                    "content-type": "application/x-www-form-urlencoded",
                    accept: "application/json",
                },
                body: params.toString(),
            },
        );
        const body = await readJson(response);
        if (response.status !== 201 && response.status !== 200) {
            throw new AuthenticSourceAuthorizationFailed(
                `The pushed authorization request endpoint of the authentic source answered ${response.status}`,
            );
        }
        const parsed = ParResponseSchema.safeParse(body);
        if (!parsed.success) {
            throw new AuthenticSourceAuthorizationFailed(
                "The pushed authorization request endpoint of the authentic source answered without request_uri",
            );
        }
        url.searchParams.set("client_id", source.clientId);
        url.searchParams.set("request_uri", parsed.data.request_uri);
        return url.toString();
    }

    async exchangeCode(
        tenantId: string,
        source: AuthenticSourceConfig,
        parameters: {
            code: string;
            codeVerifier: string;
            redirectUri: string;
            nonce: string;
        },
    ): Promise<{ token: AuthenticSourceToken; expiresInSeconds: number }> {
        const { privateKey, publicKey } = await generateKeyPair("ES256", {
            extractable: true,
        });
        const dpopPrivateJwk = await exportJWK(privateKey);
        const dpopPublicJwk = await exportJWK(publicKey);
        // A new client assertion (new jti) per attempt: each is used once.
        const body = async () =>
            new URLSearchParams({
                grant_type: "authorization_code",
                code: parameters.code,
                redirect_uri: parameters.redirectUri,
                code_verifier: parameters.codeVerifier,
                client_id: source.clientId,
                client_assertion_type: CLIENT_ASSERTION_TYPE,
                client_assertion: await this.clientAssertion(tenantId, source),
            }).toString();
        const { response } = await this.fetchWithDpop(
            source.tokenEndpoint,
            {
                method: "POST",
                headers: {
                    "content-type": "application/x-www-form-urlencoded",
                    accept: "application/json",
                },
                body,
            },
            { privateJwk: dpopPrivateJwk, publicJwk: dpopPublicJwk },
        );
        const json = await readJson(response);
        if (!response.ok) {
            throw new AuthenticSourceAuthorizationFailed(
                `The token endpoint of the authentic source answered ${response.status}`,
            );
        }
        const parsed = TokenResponseSchema.safeParse(json);
        if (!parsed.success) {
            throw new AuthenticSourceAuthorizationFailed(
                "The token endpoint of the authentic source answered an invalid token response",
            );
        }
        if (parsed.data.token_type.toLowerCase() !== "dpop") {
            throw new AuthenticSourceAuthorizationFailed(
                `The token endpoint of the authentic source issued a ${parsed.data.token_type} token, expected DPoP`,
            );
        }
        const token: AuthenticSourceToken = {
            accessToken: parsed.data.access_token,
            dpopPrivateJwk,
            dpopPublicJwk,
            // The token endpoint's DPoP nonce is not valid at the resource
            // server (RFC 9449 clause 9); its nonce is learned on first use.
        };
        const binding = source.holderBinding;
        token.holder =
            (binding.from ?? "id_token") === "id_token"
                ? await this.verifiedIdToken(
                      source,
                      parsed.data.id_token,
                      parameters.nonce,
                  )
                : readAccessToken(parsed.data.access_token);
        return {
            token,
            expiresInSeconds:
                parsed.data.expires_in ?? DEFAULT_TOKEN_LIFETIME_SECONDS,
        };
    }

    retrieve(
        source: AuthenticSourceConfig,
        token: AuthenticSourceToken,
        attributeIdentifiers: string[],
    ): Promise<AsipAnswer<RetrieveResponse>> {
        if (!source.retrieveEndpoint) {
            return Promise.reject(
                new Error(
                    `authentic source "${source.id}" has no retrieveEndpoint`,
                ),
            );
        }
        return this.call(
            source.retrieveEndpoint,
            {
                attributeIdentifiers: attributeIdentifiers.map(
                    (attributeIdentifier) => ({ attributeIdentifier }),
                ),
            },
            token,
            RetrieveResponseSchema,
            "retrieve",
        );
    }

    verify(
        source: AuthenticSourceConfig,
        token: AuthenticSourceToken,
        attributes: {
            attributeIdentifier: string;
            attributeValue: Record<string, unknown>;
        }[],
    ): Promise<AsipAnswer<VerifyResponse>> {
        if (!source.verifyEndpoint) {
            return Promise.reject(
                new Error(
                    `authentic source "${source.id}" has no verifyEndpoint`,
                ),
            );
        }
        return this.call(
            source.verifyEndpoint,
            { attributes },
            token,
            VerifyResponseSchema,
            "verify",
        );
    }

    private scope(source: AuthenticSourceConfig): string {
        const scopes = new Set(
            (source.scope ?? DEFAULT_SCOPE).split(/\s+/).filter(Boolean),
        );
        if ((source.holderBinding.from ?? "id_token") === "id_token") {
            scopes.add("openid");
        }
        return [...scopes].join(" ");
    }

    /**
     * The key chain that signs the client assertions of a source. Its usage
     * type is also checked on save; a value stored before that check, or a key
     * chain replaced since, must not sign either.
     */
    private async clientAssertionKeyChain(
        tenantId: string,
        source: AuthenticSourceConfig,
    ) {
        const keyChain = await this.signer.getEntity(
            tenantId,
            source.keyChainId,
        );
        const refusal = authenticSourceKeyChainUsageRefusal(
            source.keyChainId,
            keyChain.usageType,
        );
        if (refusal) throw new Error(refusal);
        return keyChain;
    }

    private async clientAssertion(
        tenantId: string,
        source: AuthenticSourceConfig,
    ): Promise<string> {
        const keyChain = await this.clientAssertionKeyChain(tenantId, source);
        const now = Math.floor(this.clock().getTime() / 1000);
        const audience =
            (source.assertionAudience ?? "issuer") === "issuer"
                ? source.issuer
                : source.tokenEndpoint;
        const header: JWSHeaderParameters = {};
        if (source.sendCertificate) {
            header.x5c = pemChainToX5c(keyChain.activeCertificate);
        }
        return this.signer.signJWT(
            {
                iss: source.clientId,
                sub: source.clientId,
                aud: audience,
                jti: randomUUID(),
                iat: now,
                exp: now + 60,
            },
            header,
            tenantId,
            source.keyChainId,
        );
    }

    private async verifiedIdToken(
        source: AuthenticSourceConfig,
        idToken: string | undefined,
        nonce: string,
    ): Promise<Record<string, unknown>> {
        if (!idToken || !source.jwksUri) {
            throw new AuthenticSourceAuthorizationFailed(
                "The token response of the authentic source has no ID token",
            );
        }
        const response = await this.fetch(source.jwksUri, {
            headers: { accept: "application/json" },
        });
        const jwks = await readJson(response);
        if (!response.ok || !isJwks(jwks)) {
            throw new AuthenticSourceAuthorizationFailed(
                "The JWKS of the authentic source could not be read",
            );
        }
        let payload: JWTPayload;
        try {
            ({ payload } = await jwtVerify(idToken, createLocalJWKSet(jwks), {
                issuer: source.issuer,
                audience: source.clientId,
                currentDate: this.clock(),
                algorithms: [...ID_TOKEN_ALGORITHMS],
            }));
        } catch {
            throw new AuthenticSourceAuthorizationFailed(
                "The ID token of the authentic source could not be verified",
            );
        }
        if (payload.nonce !== nonce) {
            throw new AuthenticSourceAuthorizationFailed(
                "The ID token of the authentic source has another nonce",
            );
        }
        return payload;
    }

    private async call<T>(
        endpoint: string,
        payload: unknown,
        token: AuthenticSourceToken,
        schema: z.ZodType<T>,
        operation: string,
    ): Promise<AsipAnswer<T>> {
        const { response, nonce } = await this.fetchWithDpop(
            endpoint,
            {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    accept: "application/json",
                    authorization: `DPoP ${token.accessToken}`,
                },
                body: () => Promise.resolve(JSON.stringify(payload)),
            },
            {
                privateJwk: token.dpopPrivateJwk,
                publicJwk: token.dpopPublicJwk,
            },
            { nonce: token.dpopNonce, accessToken: token.accessToken },
        );
        const updated = nonce ? { ...token, dpopNonce: nonce } : token;
        const raw = await readJson(response);
        if (!response.ok) {
            throw new Error(`${operation} answered ${response.status}`);
        }
        const parsed = schema.safeParse(raw);
        if (!parsed.success) {
            throw new Error(`${operation} answered an invalid response`);
        }
        return { body: parsed.data, raw, token: updated };
    }

    /**
     * Sends a request with a DPoP proof and retries once when the server
     * asks for a nonce (RFC 9449 clauses 8 and 9).
     */
    private async fetchWithDpop(
        url: string,
        init: {
            method: string;
            headers: Record<string, string>;
            body: () => Promise<string>;
        },
        key: { privateJwk: JWK; publicJwk: JWK },
        options: { nonce?: string; accessToken?: string } = {},
    ): Promise<{ response: Response; nonce?: string }> {
        let nonce = options.nonce;
        for (let attempt = 0; ; attempt++) {
            const proof = await this.dpopProof(key, init.method, url, {
                nonce,
                accessToken: options.accessToken,
            });
            const response = await this.fetch(url, {
                method: init.method,
                body: await init.body(),
                headers: { ...init.headers, DPoP: proof },
            });
            const next = response.headers.get("dpop-nonce") ?? undefined;
            if (
                attempt === 0 &&
                next &&
                next !== nonce &&
                (await asksForNonce(response))
            ) {
                nonce = next;
                continue;
            }
            return { response, nonce: next ?? nonce };
        }
    }

    private async dpopProof(
        key: { privateJwk: JWK; publicJwk: JWK },
        method: string,
        url: string,
        options: { nonce?: string; accessToken?: string },
    ): Promise<string> {
        const target = new URL(url);
        const claims: JWTPayload = {
            jti: randomUUID(),
            htm: method,
            htu: `${target.origin}${target.pathname}`,
            iat: Math.floor(this.clock().getTime() / 1000),
        };
        if (options.nonce) claims.nonce = options.nonce;
        if (options.accessToken) {
            claims.ath = base64url(
                createHash("sha256").update(options.accessToken).digest(),
            );
        }
        const { d: _d, ...publicJwk } = key.publicJwk;
        return new SignJWT(claims)
            .setProtectedHeader({
                alg: "ES256",
                typ: "dpop+jwt",
                jwk: publicJwk,
            })
            .sign(await importJWK(key.privateJwk, "ES256"));
    }
}

async function readJson(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

async function asksForNonce(response: Response): Promise<boolean> {
    if (response.status === 401) {
        return /use_dpop_nonce/.test(
            response.headers.get("www-authenticate") ?? "",
        );
    }
    if (response.status === 400) {
        const body = await readJson(response.clone());
        return (
            (body as { error?: unknown } | undefined)?.error ===
            "use_dpop_nonce"
        );
    }
    return false;
}

function isJwks(value: unknown): value is JSONWebKeySet {
    return (
        typeof value === "object" &&
        value !== null &&
        Array.isArray((value as { keys?: unknown }).keys)
    );
}

/** Claims of an access token readable as a JWT; empty otherwise. */
function readAccessToken(accessToken: string): Record<string, unknown> {
    try {
        return decodeJwt(accessToken);
    } catch {
        // Not a readable JWT: the holder binding check finds no claims.
        return {};
    }
}
