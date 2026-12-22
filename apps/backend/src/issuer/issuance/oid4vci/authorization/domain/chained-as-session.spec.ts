import { describe, expect, it } from "vitest";
import {
    type ChainedAsSession,
    sessionOfAccessToken,
} from "./chained-as-session.js";

const login = (id: string, iss: string, sub: string) =>
    ({
        id,
        accessTokenJti: `jti-${id}`,
        upstreamIdTokenClaims: { iss, sub },
    }) as unknown as ChainedAsSession;

describe("sessionOfAccessToken", () => {
    const alice = login("alice", "https://idp.example", "alice");
    const mallory = login("mallory", "https://idp.example", "mallory");
    const find = (token: object) =>
        sessionOfAccessToken([alice, mallory], token)?.id;

    it("prefers the session of the token ID over the person", () => {
        expect(
            find({
                jti: "jti-mallory",
                upstream_iss: "https://idp.example",
                upstream_sub: "alice",
            }),
        ).toBe("mallory");
    });

    it("finds the login of a token a refresh replaced by its person", () => {
        expect(
            find({
                jti: "replaced",
                upstream_iss: "https://idp.example",
                upstream_sub: "mallory",
            }),
        ).toBe("mallory");
    });

    it.each([
        [
            "the same subject at another issuer",
            { upstream_iss: "https://other.example", upstream_sub: "alice" },
        ],
        ["a token that names no person", {}],
    ])("finds none for %s", (_, person) => {
        expect(find({ jti: "replaced", ...person })).toBeUndefined();
    });

    it("does not match a session without a token to a token without an ID", () => {
        const pending = { id: "pending" } as ChainedAsSession;
        expect(sessionOfAccessToken([pending], {})).toBeUndefined();
    });
});
