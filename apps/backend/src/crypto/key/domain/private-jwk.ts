import {
    createPrivateKey,
    createPublicKey,
    randomBytes,
    sign,
    verify,
} from "node:crypto";

/** JWK members of a private key that the public key does not have. */
const PRIVATE_MEMBERS = new Set(["d", "p", "q", "dp", "dq", "qi", "oth"]);

const MISMATCH =
    "The private key (d) is not valid or does not belong to the public key (x, y).";

/**
 * Why a JWK cannot be imported as a private key, or undefined when it can.
 * Besides a missing `d`, this catches a `d` that does not belong to the public
 * key in `x` and `y`: the key would import and show the certificate's public
 * key, but every signature made with it would fail.
 *
 * Whether `createPrivateKey` refuses such a JWK depends on the Node.js
 * version: Node.js 26 does, 22 and 24 import it. So the key signs a random
 * message, and a public key built from the JWK's public members only must
 * verify it.
 */
export function privateJwkProblem(jwk: unknown): string | undefined {
    if (!jwk || typeof jwk !== "object" || !("d" in jwk) || !jwk.d) {
        return "The key has no private key (d).";
    }
    try {
        const privateKey = createPrivateKey({
            key: jwk as JsonWebKey,
            format: "jwk",
        });
        const publicKey = createPublicKey({
            key: Object.fromEntries(
                Object.entries(jwk).filter(
                    ([member]) => !PRIVATE_MEMBERS.has(member),
                ),
            ) as JsonWebKey,
            format: "jwk",
        });
        // EdDSA takes no separate digest; ECDSA and RSA do.
        const digest =
            publicKey.asymmetricKeyType === "ed25519" ||
            publicKey.asymmetricKeyType === "ed448"
                ? null
                : "sha256";
        const message = randomBytes(32);
        const signature = sign(digest, message, privateKey);
        return verify(digest, message, publicKey, signature)
            ? undefined
            : MISMATCH;
    } catch {
        return MISMATCH;
    }
}
