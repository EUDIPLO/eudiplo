import {
    decodeJwt,
    errors,
    type JWTPayload,
    type JWTVerifyGetKey,
    jwtVerify,
} from "jose";

/**
 * Signature algorithms accepted for upstream tokens. All are asymmetric: a
 * MAC keyed with the client secret, or `none`, is not accepted.
 */
const UPSTREAM_TOKEN_ALGORITHMS = [
    "RS256",
    "RS384",
    "RS512",
    "PS256",
    "PS384",
    "PS512",
    "ES256",
    "ES384",
    "ES512",
    "EdDSA",
    "Ed25519",
];

/**
 * The upstream provider's answer must not be used to sign anyone in. The
 * message is for the operator; the wallet gets a general one.
 */
export class UpstreamSignInRefused extends Error {
    override readonly name = "UpstreamSignInRefused";
}

/** What the tokens of one upstream sign-in are checked against. */
export interface UpstreamTokenChecks {
    /** The configured upstream issuer. */
    issuer: string;
    /** EUDIPLO's client ID at the upstream provider. */
    clientId: string;
    keys: JWTVerifyGetKey;
    clockToleranceSeconds: number;
}

/** The provider chooses the value; only its start is worth logging. */
const MAX_LOGGED_ISSUER_LENGTH = 200;

/**
 * OpenID Connect Discovery 1.0 Section 4.3: the `issuer` of the document must
 * be identical to the issuer it was fetched for, else it must not be used.
 * `jwks_uri` is required by Section 3.
 */
export function assertDiscoveryDocument(
    discovery: { issuer?: unknown; jwks_uri?: unknown },
    issuer: string,
): void {
    if (discovery.issuer !== issuer) {
        const named = String(discovery.issuer).slice(
            0,
            MAX_LOGGED_ISSUER_LENGTH,
        );
        throw new UpstreamSignInRefused(
            `The discovery document names the issuer "${named}", not the configured "${issuer}"`,
        );
    }
    if (
        typeof discovery.jwks_uri !== "string" ||
        !URL.canParse(discovery.jwks_uri)
    )
        throw new UpstreamSignInRefused(
            "The discovery document names no URL of its signing keys (jwks_uri)",
        );
}

/**
 * Claims of the upstream ID token after the checks of OpenID Connect Core 1.0
 * Section 3.1.3.7. The signature is checked although the section lets a client
 * rely on TLS for a token that comes from the token endpoint.
 */
export async function verifiedIdTokenClaims(
    idToken: string | undefined,
    nonce: string | undefined,
    checks: UpstreamTokenChecks,
): Promise<JWTPayload & { sub: string }> {
    if (!idToken)
        throw new UpstreamSignInRefused(
            "The token response has no ID token; the scopes must include openid",
        );
    let claims: JWTPayload;
    try {
        ({ payload: claims } = await jwtVerify(idToken, checks.keys, {
            algorithms: UPSTREAM_TOKEN_ALGORITHMS,
            issuer: checks.issuer,
            audience: checks.clientId,
            clockTolerance: checks.clockToleranceSeconds,
            requiredClaims: ["sub", "exp", "iat"],
        }));
    } catch (error) {
        throw refusal("ID token", error);
    }
    if (typeof claims.sub !== "string" || !claims.sub)
        throw new UpstreamSignInRefused("The ID token names no user (sub)");
    // Further audiences are trusted only in a token issued to this client.
    if (
        claims.azp === undefined &&
        Array.isArray(claims.aud) &&
        claims.aud.length > 1
    )
        throw new UpstreamSignInRefused(
            "The ID token has several audiences and does not name the client it was issued to (no azp)",
        );
    if (claims.azp !== undefined && claims.azp !== checks.clientId)
        throw new UpstreamSignInRefused(
            "The ID token was issued to another client (azp)",
        );
    if (!nonce || claims.nonce !== nonce)
        throw new UpstreamSignInRefused(
            "The ID token belongs to another sign-in (nonce)",
        );
    return { ...claims, sub: claims.sub };
}

/**
 * Claims of the upstream access token, whose format is up to the provider.
 * They count only if it is a JWT that the provider signed for the user of the
 * ID token and that names no other client. One that names no client counts too.
 *
 * @returns `claims`, else the reason why a JWT is not used; neither for an
 * opaque token
 */
export async function verifiedAccessTokenClaims(
    accessToken: string | undefined,
    subject: string,
    checks: UpstreamTokenChecks,
): Promise<{ claims?: JWTPayload; ignored?: string }> {
    if (!accessToken || !isJwt(accessToken)) return {};
    let claims: JWTPayload;
    try {
        ({ payload: claims } = await jwtVerify(accessToken, checks.keys, {
            algorithms: UPSTREAM_TOKEN_ALGORITHMS,
            issuer: checks.issuer,
            clockTolerance: checks.clockToleranceSeconds,
            requiredClaims: ["exp"],
        }));
    } catch (error) {
        return { ignored: refusal("access token", error).message };
    }
    if (claims.sub !== subject)
        return { ignored: "The access token names another user (sub)" };
    // `azp` in OpenID Connect providers, `client_id` in RFC 9068 Section 2.2.
    for (const claim of ["azp", "client_id"])
        if (claims[claim] !== undefined && claims[claim] !== checks.clientId)
            return {
                ignored: `The access token was issued to another client (${claim})`,
            };
    return { claims };
}

function isJwt(token: string): boolean {
    try {
        decodeJwt(token);
        return true;
    } catch {
        return false;
    }
}

/** Without the error as `cause`: those of `jose` hold the token's claims. */
function refusal(token: string, error: unknown): UpstreamSignInRefused {
    const reason = error instanceof Error ? error.message : String(error);
    return new UpstreamSignInRefused(
        error instanceof errors.JOSEError &&
            !(error instanceof errors.JWKSInvalid)
            ? `The ${token} is not valid: ${reason}`
            : `The keys for the ${token} could not be read: ${reason}`,
    );
}
