import { describe, expect, it } from "vitest";
import {
    fitsTokenRequest,
    hashTokenId,
    isSealedRefreshGrant,
    looksSealed,
    MAX_SEALED_REFRESH_TOKEN_LENGTH,
    newTokenId,
    refreshGrantStop,
    sealedGrantExpired,
} from "./sealed-refresh-grant.js";

const valid = {
    v: 1,
    gid: "g",
    jti: "j",
    tid: "t",
    srv: "built-in",
    exp: 10,
    cfg: ["pid"],
    claims: { pid: { a: 1 } },
};

describe("sealed refresh grant", () => {
    it("tells sealed tokens from opaque ones by their shape", () => {
        expect(looksSealed("a.b.c.d.e")).toBe(true);
        expect(looksSealed("opaque-token_value")).toBe(false);
        expect(looksSealed("a.b.c")).toBe(false);
    });

    it("accepts only a complete grant", () => {
        expect(isSealedRefreshGrant(valid)).toBe(true);
        expect(isSealedRefreshGrant({ ...valid, v: 2 })).toBe(false);
        expect(isSealedRefreshGrant({ ...valid, cfg: [1] })).toBe(false);
        expect(isSealedRefreshGrant({ ...valid, claims: { pid: [] } })).toBe(
            false,
        );
        expect(isSealedRefreshGrant(null)).toBe(false);
    });

    it("expires at exp", () => {
        expect(sealedGrantExpired({ exp: 10 }, new Date(9_999))).toBe(false);
        expect(sealedGrantExpired({ exp: 10 }, new Date(10_000))).toBe(true);
    });

    it("makes distinct token IDs and stores only their hash", () => {
        const id = newTokenId();
        expect(newTokenId()).not.toBe(id);
        expect(hashTokenId(id)).not.toBe(id);
        expect(hashTokenId(id)).toBe(hashTokenId(id));
    });

    it("accepts sealed tokens up to the length a token request carries", () => {
        expect(
            fitsTokenRequest("a".repeat(MAX_SEALED_REFRESH_TOKEN_LENGTH)),
        ).toBe(true);
        expect(
            fitsTokenRequest("a".repeat(MAX_SEALED_REFRESH_TOKEN_LENGTH + 1)),
        ).toBe(false);
    });
});

describe("refreshGrantStop", () => {
    it("lets a grant without held credentials refresh", () => {
        expect(refreshGrantStop([])).toBeUndefined();
        expect(refreshGrantStop([0, 0])).toBeUndefined();
    });

    it("stops a grant once a held credential is revoked, whatever else is suspended", () => {
        expect(refreshGrantStop([2, 1])).toBe("revoked");
    });

    it("holds a grant while a credential is suspended or has another status", () => {
        expect(refreshGrantStop([2])).toBe("suspended");
        expect(refreshGrantStop([3])).toBe("suspended");
    });
});
