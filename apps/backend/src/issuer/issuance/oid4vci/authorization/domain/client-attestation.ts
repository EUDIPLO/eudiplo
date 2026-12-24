import { calculateJwkThumbprint, decodeJwt, type JWK } from "jose";
import { unverifiedJwtIssuer } from "../../../../../event-register/domain/jwt-issuer.js";
import { OAuthError } from "./oauth-error.js";

/**
 * How long the proof of possession of a client attestation is remembered.
 * The OAuth library accepts a proof for 300 seconds plus the configured clock
 * tolerance (`CRYPTO_TOLERANCE`), which has no upper bound here: an hour on
 * top covers every sensible setting, so an entry never expires while its
 * proof would still verify.
 */
const POP_REPLAY_WINDOW_SECONDS = 300 + 3600;

/** The proof of possession of a client attestation was presented before. */
export class ClientAttestationPopReplayed extends Error {
    constructor() {
        super("The client attestation proof of possession was already used");
        this.name = "ClientAttestationPopReplayed";
    }
}

/** Records presented proofs of possession, see {@link assertPopUnused}. */
export interface ClientAttestationPopRegistry {
    /** As `DpopProofReplayRegistry.register`: false for a replay. */
    register(
        jwkThumbprint: string,
        jti: string,
        expiresAt: Date,
    ): Promise<boolean>;
}

/** A presented client attestation, as the endpoints receive it. */
export interface PresentedClientAttestation {
    clientAttestationJwt: string;
    clientAttestationPopJwt?: string;
}

/**
 * Accepts the proof of possession of an already verified client attestation
 * once: its `jti` is recorded for the client instance key while the proof is
 * fresh, as DPoP proofs are. A captured pair of attestation headers cannot be
 * presented again at PAR, token or refresh. The `jti` is kept apart from the
 * DPoP proofs of the same key.
 *
 * A proof without `jti`, or the DPoP-bound method without a proof of its own,
 * is left to the DPoP replay check.
 *
 * @throws ClientAttestationPopReplayed when the proof was presented before;
 * a failure of the registry itself is passed on as it is
 */
export async function assertPopUnused(
    registry: ClientAttestationPopRegistry,
    attestation: PresentedClientAttestation | undefined,
    now = new Date(),
): Promise<void> {
    if (!attestation?.clientAttestationPopJwt) return;
    const jwk = (
        decodeJwt(attestation.clientAttestationJwt).cnf as
            | { jwk?: JWK }
            | undefined
    )?.jwk;
    const pop = decodeJwt(attestation.clientAttestationPopJwt);
    if (!jwk || typeof pop.jti !== "string") return;
    const issuedAtMs =
        typeof pop.iat === "number" ? pop.iat * 1000 : now.getTime();
    const fresh = await registry.register(
        await calculateJwkThumbprint(jwk, "sha256"),
        `client-attestation-pop:${pop.jti}`,
        new Date(issuedAtMs + POP_REPLAY_WINDOW_SECONDS * 1000),
    );
    if (!fresh) throw new ClientAttestationPopReplayed();
}

/**
 * Why a wallet attestation was rejected, for the operator: the error's
 * message, followed by its cause when the message does not include it. A
 * server-side failure keeps its reason only as cause (see the
 * `ClientAttestationVerifier` port).
 */
function clientAttestationFailureReason(error: unknown): string {
    if (!(error instanceof Error)) return "Unknown error";
    const cause =
        error.cause instanceof Error ? error.cause.message : undefined;
    return cause && !error.message.includes(cause)
        ? `${error.message}: ${cause}`
        : error.message;
}

/**
 * {@link clientAttestationFailureReason} with the issuer the refused
 * attestation claims, for the logs only: nobody has verified it.
 */
export function clientAttestationDiagnosis(
    error: unknown,
    attestationJwt: string | undefined,
): string {
    const reason = clientAttestationFailureReason(error);
    const claimedIssuer = unverifiedJwtIssuer(attestationJwt);
    return claimedIssuer
        ? `${reason} (the attestation names the issuer ${JSON.stringify(claimedIssuer)})`
        : reason;
}

/**
 * Log entry for a rejected wallet attestation, the same at every endpoint.
 * @param context Names the endpoint, tenant and server
 * @param attestationJwt The refused attestation
 */
export function clientAttestationLogDetail(
    context: string,
    error: unknown,
    attestationJwt?: string,
): string {
    return `Client attestation validation failed for ${context}: ${clientAttestationDiagnosis(error, attestationJwt)}`;
}

/**
 * Run the wallet attestation check of an authorization server and turn a
 * rejected attestation into an `invalid_client` {@link OAuthError}
 * (RFC 6749 Section 5.2, RFC 9126 Section 2.3): every error of the check
 * rejects the client, at the token endpoint as a failed client
 * authentication (HTTP 401). Used at the PAR endpoints of all servers and
 * the token endpoints of chained and OID4VP servers.
 *
 * The reason names trust lists, certificates or status list URIs, so it goes
 * to `logDetail` and is not returned to the wallet.
 *
 * @param endpoint The endpoint the attestation was presented at
 * @param verify The attestation check
 * @param context Names the tenant and server in the log entry
 * @returns What `verify` resolves to
 * @param replay Where the proof of possession is recorded, so that it is
 *   accepted once ({@link assertPopUnused})
 * @param refused Told the reason of a refusal before it is thrown
 * @throws {OAuthError} `invalid_client`
 */
export async function verifyClientAttestation<T>(
    endpoint: "par" | "token",
    verify: () => Promise<T>,
    context: string,
    replay: {
        registry: ClientAttestationPopRegistry;
        attestation: PresentedClientAttestation | undefined;
    },
    refused?: (reason: unknown) => Promise<void>,
): Promise<T> {
    const attestationJwt = replay.attestation?.clientAttestationJwt;
    let result: T;
    try {
        result = await verify();
    } catch (error) {
        await refused?.(error);
        throw rejectedClient(endpoint, context, error, attestationJwt);
    }
    // Only a verified proof is recorded. A registry that fails is a server
    // error, not a rejected client.
    try {
        await assertPopUnused(replay.registry, replay.attestation);
    } catch (error) {
        if (!(error instanceof ClientAttestationPopReplayed)) throw error;
        await refused?.(error);
        throw rejectedClient(endpoint, context, error, attestationJwt);
    }
    return result;
}

function rejectedClient(
    endpoint: "par" | "token",
    context: string,
    error: unknown,
    attestationJwt: string | undefined,
): OAuthError {
    return new OAuthError(
        "invalid_client",
        "Client attestation validation failed",
        {
            clientAuthenticationFailed: endpoint === "token",
            logDetail: clientAttestationLogDetail(
                context,
                error,
                attestationJwt,
            ),
        },
    );
}
