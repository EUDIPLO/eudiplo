import { type HttpException, HttpStatus } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import {
    assertPkceCodeChallenge,
    verifyPkceCodeChallenge,
} from "./pkce.util.js";

const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const s256 = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("assertPkceCodeChallenge", () => {
    it("accepts an S256 challenge", () => {
        expect(() => assertPkceCodeChallenge(s256, "S256")).not.toThrow();
    });

    it("rejects a missing challenge or a non-S256 method with invalid_request", () => {
        for (const [challenge, method] of [
            [undefined, "S256"],
            [s256, undefined],
            [verifier, "plain"],
        ] as const) {
            let thrown: unknown;
            try {
                assertPkceCodeChallenge(challenge, method);
            } catch (error) {
                thrown = error;
            }
            expect((thrown as HttpException).getStatus()).toBe(
                HttpStatus.BAD_REQUEST,
            );
            expect((thrown as HttpException).getResponse()).toEqual({
                error: "invalid_request",
                error_description: expect.any(String),
            });
        }
    });
});

describe("verifyPkceCodeChallenge", () => {
    it("accepts a matching S256 verifier", () => {
        expect(() =>
            verifyPkceCodeChallenge(s256, "S256", verifier),
        ).not.toThrow();
    });

    const tokenError = (check: () => void) => {
        try {
            check();
        } catch (error) {
            return error as HttpException;
        }
        throw new Error("no error thrown");
    };

    it("answers invalid_grant for a session without an S256 challenge", () => {
        for (const check of [
            () => verifyPkceCodeChallenge(undefined, undefined, undefined),
            () => verifyPkceCodeChallenge(verifier, "plain", verifier),
        ]) {
            const error = tokenError(check);
            expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
            expect(error.getResponse()).toMatchObject({
                error: "invalid_grant",
            });
        }
    });

    it("answers invalid_request without a verifier", () => {
        const error = tokenError(() =>
            verifyPkceCodeChallenge(s256, "S256", undefined),
        );
        expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
        expect(error.getResponse()).toMatchObject({ error: "invalid_request" });
    });

    it("answers invalid_grant for a wrong verifier", () => {
        const error = tokenError(() =>
            verifyPkceCodeChallenge(s256, "S256", "wrong"),
        );
        expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
        expect(error.getResponse()).toMatchObject({
            error: "invalid_grant",
            error_description: "Invalid code_verifier",
        });
    });
});
