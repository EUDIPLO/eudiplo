import { describe, expect, it } from "vitest";
import {
    generateSigningSecret,
    signWebhook,
    verifyWebhookSignature,
} from "./webhook-signature.js";

// The test vector of the Standard Webhooks reference libraries.
const vector = {
    secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
    id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
    timestamp: 1614265330,
    body: '{"test": 2432232314}',
    signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
};
const at = new Date(vector.timestamp * 1000);

describe("webhook signatures", () => {
    it("signs as the Standard Webhooks reference libraries", () => {
        expect(
            signWebhook(
                vector.secret,
                vector.id,
                vector.timestamp,
                vector.body,
            ),
        ).toBe(vector.signature);
    });

    it("accepts one matching signature among several", () => {
        expect(
            verifyWebhookSignature({
                ...vector,
                timestamp: String(vector.timestamp),
                signature: `v1,b3RoZXI= ${vector.signature}`,
                now: at,
            }),
        ).toBe(true);
    });

    it("refuses a changed body, an old or malformed timestamp and another secret", () => {
        const check = (changes: Record<string, unknown>) =>
            verifyWebhookSignature({
                ...vector,
                timestamp: String(vector.timestamp),
                now: at,
                ...changes,
            });
        expect(check({ body: '{"test": 1}' })).toBe(false);
        expect(check({ now: new Date(at.getTime() + 301_000) })).toBe(false);
        expect(check({ timestamp: "1614265330.5" })).toBe(false);
        expect(check({ secret: generateSigningSecret() })).toBe(false);
    });

    it("generates secrets of 32 random bytes and refuses one without whsec_", () => {
        const secret = generateSigningSecret();
        expect(secret).toMatch(/^whsec_/);
        expect(Buffer.from(secret.slice(6), "base64")).toHaveLength(32);
        expect(generateSigningSecret()).not.toBe(secret);
        expect(() => signWebhook("abc", "id", 1, "{}")).toThrow("whsec_");
    });
});
