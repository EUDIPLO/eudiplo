import { describe, expect, it } from "vitest";
import {
    assertKeyAtProvider,
    externalKeyReference,
    KeyNotAtProviderError,
    keyHeldInDatabase,
} from "./external-key-reference.js";

const publicJwk = { kty: "EC", crv: "P-256", x: "x", y: "y" };
const privateJwk = { ...publicJwk, d: "d", kid: "key-of-another-tenant" };
const vault = { providerId: "vault", type: "vault" } as const;

describe("keyHeldInDatabase", () => {
    it.each([undefined, null])(
        "is true for private material without a recorded provider key (%s)",
        (externalKeyId) => {
            expect(keyHeldInDatabase(privateJwk, externalKeyId)).toBe(true);
        },
    );

    it("is false for a public key and for a recorded provider key", () => {
        expect(keyHeldInDatabase(publicJwk, undefined)).toBe(false);
        expect(keyHeldInDatabase(privateJwk, "chain-1-active")).toBe(false);
    });
});

describe("externalKeyReference", () => {
    it("is the key the key chain recorded at the provider", () => {
        expect(
            externalKeyReference(
                vault,
                { ...publicJwk, kid: "other" },
                "chain-1-active",
            ),
        ).toBe("chain-1-active");
    });

    it("passes a recorded empty ID on and never replaces it with the kid", () => {
        expect(
            externalKeyReference(vault, { ...publicJwk, kid: "chosen" }, ""),
        ).toBe("");
    });

    it("is the kid of a public key stored before the ID was recorded", () => {
        expect(
            externalKeyReference(
                vault,
                { ...publicJwk, kid: "chain-1-root" },
                null,
            ),
        ).toBe("chain-1-root");
    });

    it("leaves a public key without any name to the adapter", () => {
        expect(
            externalKeyReference(vault, publicJwk, undefined),
        ).toBeUndefined();
    });

    it("refuses a key held in the database, naming the provider only", () => {
        const refusal = () =>
            externalKeyReference(vault, privateJwk, undefined);
        expect(refusal).toThrow(KeyNotAtProviderError);
        expect(refusal).toThrow(/KMS provider 'vault'/);
        expect(refusal).not.toThrow(/key-of-another-tenant/);
    });
});

describe("assertKeyAtProvider", () => {
    it("refuses a key held in the database at a provider outside it", () => {
        expect(() => assertKeyAtProvider(vault, privateJwk, null)).toThrow(
            KeyNotAtProviderError,
        );
    });

    it("accepts a database provider and a key the provider holds", () => {
        const db = { providerId: "db", type: "db" } as const;
        expect(() => assertKeyAtProvider(db, privateJwk, null)).not.toThrow();
        expect(() =>
            assertKeyAtProvider(vault, publicJwk, "chain-1-active"),
        ).not.toThrow();
    });
});
