import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Signatures of webhook deliveries as in Standard Webhooks
 * (https://www.standardwebhooks.com): HMAC-SHA256 over
 * `<webhook-id>.<webhook-timestamp>.<body>` with the endpoint's signing
 * secret, sent as `webhook-signature: v1,<base64>`.
 */

/** Prefix of a signing secret; the rest is the base64 of the key. */
export const SIGNING_SECRET_PREFIX = "whsec_";

/** Bytes of a generated signing key: as long as the SHA-256 output. */
const SIGNING_KEY_BYTES = 32;

/** A new signing secret: `whsec_` and the base64 of 32 random bytes. */
export function generateSigningSecret(): string {
    return (
        SIGNING_SECRET_PREFIX +
        randomBytes(SIGNING_KEY_BYTES).toString("base64")
    );
}

function signingKey(secret: string): Buffer {
    if (!secret.startsWith(SIGNING_SECRET_PREFIX)) {
        throw new Error("a signing secret starts with whsec_");
    }
    return Buffer.from(secret.slice(SIGNING_SECRET_PREFIX.length), "base64");
}

/**
 * The `webhook-signature` header value for a delivery.
 * @param secret The endpoint's signing secret (`whsec_…`)
 * @param id The `webhook-id`, the event ID
 * @param timestamp The `webhook-timestamp`, seconds since the epoch
 * @param body The exact request body
 */
export function signWebhook(
    secret: string,
    id: string,
    timestamp: number,
    body: string,
): string {
    const signature = createHmac("sha256", signingKey(secret))
        .update(`${id}.${timestamp}.${body}`)
        .digest("base64");
    return `v1,${signature}`;
}

/**
 * Checks a delivery as a receiver does: one of the space-separated `v1`
 * signatures matches, and the timestamp is at most `toleranceSeconds` away
 * from `now`. Used by the tests and as the reference for the docs.
 */
export function verifyWebhookSignature(input: {
    secret: string;
    id: string;
    timestamp: string;
    body: string;
    signature: string;
    now?: Date;
    toleranceSeconds?: number;
}): boolean {
    const timestamp = Number(input.timestamp);
    if (!Number.isInteger(timestamp)) return false;
    const now = Math.floor((input.now ?? new Date()).getTime() / 1000);
    if (Math.abs(now - timestamp) > (input.toleranceSeconds ?? 300)) {
        return false;
    }
    const expected = Buffer.from(
        signWebhook(input.secret, input.id, timestamp, input.body),
    );
    return input.signature.split(" ").some((candidate) => {
        const given = Buffer.from(candidate);
        return (
            given.length === expected.length && timingSafeEqual(given, expected)
        );
    });
}
