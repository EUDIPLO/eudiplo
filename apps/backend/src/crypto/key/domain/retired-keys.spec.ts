import * as x509 from "@peculiar/x509";
import type { JWK } from "jose";
import { describe, expect, it } from "vitest";
import {
    type RetiredSigningKey,
    retiredKeysAfterRetiring,
    retiredKeysNeedUpdate,
    retiredKeysOf,
    retiredKeysWithout,
    retireSigningKey,
} from "./retired-keys.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date("2026-11-27T00:00:00Z");
const key = (x: string): JWK => ({
    kty: "EC",
    crv: "P-256",
    x,
    y: `${x}-y`,
    d: `${x}-d`,
    kid: x,
});
const retired = (x: string, expiresInDays: number): RetiredSigningKey => ({
    publicJwk: { kty: "EC", crv: "P-256", x, y: `${x}-y`, kid: x },
    certificate: "",
    retiredAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + expiresInDays * DAY_MS).toISOString(),
});

describe("retired keys", () => {
    it("keeps only the public members of a retired key", () => {
        const entry = retireSigningKey(key("a"), "", undefined, now);
        expect(entry.publicJwk).toEqual({
            kty: "EC",
            crv: "P-256",
            x: "a",
            y: "a-y",
            kid: "a",
        });
        // Without a readable chain, the grace period of earlier releases.
        expect(entry.expiresAt).toBe(
            new Date(now.getTime() + 30 * DAY_MS).toISOString(),
        );
    });

    it("keeps every key of two rotations within the tail", () => {
        const afterFirst = retiredKeysAfterRetiring(
            { activeJwk: key("a"), activeCertificate: "" },
            now,
        );
        const later = new Date(now.getTime() + 10 * DAY_MS);
        const afterSecond = retiredKeysAfterRetiring(
            {
                activeJwk: key("b"),
                activeCertificate: "",
                retiredKeys: afterFirst,
                previousJwk: key("a"),
            },
            later,
        );
        expect(afterSecond.map((entry) => entry.publicJwk.kid)).toEqual([
            "a",
            "b",
        ]);
    });

    it("drops keys whose certificate chain has expired", () => {
        const keyChain = { retiredKeys: [retired("a", -1), retired("b", 1)] };
        expect(
            retiredKeysOf(keyChain, now).map((entry) => entry.publicJwk.kid),
        ).toEqual(["b"]);
        expect(retiredKeysNeedUpdate(keyChain, now)).toBe(true);
        expect(
            retiredKeysNeedUpdate({ retiredKeys: [retired("b", 1)] }, now),
        ).toBe(false);
    });

    it("folds in the previous key of the single slot, once", () => {
        const legacy = {
            previousJwk: key("a"),
            previousCertificate: "",
            previousKeyExpiry: new Date(now.getTime() + 5 * DAY_MS),
            lastRotatedAt: now,
        };
        const keys = retiredKeysOf(legacy, now);
        expect(keys).toHaveLength(1);
        expect(keys[0].publicJwk).not.toHaveProperty("d");
        // The stored expiry of the slot, as its chain cannot be read here.
        expect(keys[0].expiresAt).toBe(legacy.previousKeyExpiry.toISOString());
        expect(retiredKeysNeedUpdate(legacy, now)).toBe(true);

        const stored = { ...legacy, retiredKeys: keys };
        expect(retiredKeysOf(stored, now)).toHaveLength(1);
        expect(retiredKeysNeedUpdate(stored, now)).toBe(false);
    });

    it("withdraws one retired key and keeps the others", () => {
        const keyChain = {
            retiredKeys: [retired("a", 100), retired("b", 100)],
        };

        expect(
            retiredKeysWithout(keyChain, "a", now)?.map(
                (entry) => entry.publicJwk.kid,
            ),
        ).toEqual(["b"]);
    });

    it("reports a kid that no unexpired retired key has", () => {
        const keyChain = { retiredKeys: [retired("a", 100), retired("b", -1)] };

        expect(retiredKeysWithout(keyChain, "missing", now)).toBeUndefined();
        // Already expired, so no longer published.
        expect(retiredKeysWithout(keyChain, "b", now)).toBeUndefined();
    });

    describe("a previous key from before 11.0 with a readable certificate", () => {
        async function certificate(notAfter: Date): Promise<string> {
            x509.cryptoProvider.set(crypto);
            const keys = await crypto.subtle.generateKey(
                { name: "ECDSA", namedCurve: "P-256" },
                true,
                ["sign", "verify"],
            );
            const cert = await x509.X509CertificateGenerator.createSelfSigned({
                serialNumber: "01",
                name: "CN=Test",
                notBefore: new Date(now.getTime() - DAY_MS),
                notAfter,
                signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
                keys,
            });
            return cert.toString("pem");
        }
        const seconds = (date: Date | string) =>
            Math.floor(new Date(date).getTime() / 1000);

        it("stays published until its certificate expires, not for the stored 30 days", async () => {
            const leafEnd = new Date(now.getTime() + 200 * DAY_MS);
            const [entry] = retiredKeysOf(
                {
                    previousJwk: key("a"),
                    previousCertificate: await certificate(leafEnd),
                    previousKeyExpiry: new Date(now.getTime() + 5 * DAY_MS),
                    lastRotatedAt: new Date(now.getTime() - 25 * DAY_MS),
                },
                now,
            );
            expect(seconds(entry.expiresAt)).toBe(seconds(leafEnd));
        });

        it("ends with the root CA certificate when that ends first", async () => {
            const rootEnd = new Date(now.getTime() + 50 * DAY_MS);
            const [entry] = retiredKeysOf(
                {
                    previousJwk: key("a"),
                    previousCertificate: await certificate(
                        new Date(now.getTime() + 200 * DAY_MS),
                    ),
                    rootCertificate: await certificate(rootEnd),
                },
                now,
            );
            expect(seconds(entry.expiresAt)).toBe(seconds(rootEnd));
        });
    });
});
