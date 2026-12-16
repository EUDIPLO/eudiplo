import { describe, expect, it } from "vitest";
import { isUnreachable, parseRouteShadow } from "./route-shadows.js";

describe("isUnreachable", () => {
    it.each([
        // Parameter route registered first: the literal one is never reached.
        ["/api/key-chain/providers", "/api/key-chain/:id", true],
        ["/api/session/stats", "/api/session/:id", true],
        ["/API/Session/Stats", "/api/session/:id", true],
        // Literal route registered first: both are reachable.
        ["/api/key-chain/:id", "/api/key-chain/providers", false],
        ["/api/session/:id", "/api/session/stats", false],
        // Different lengths never shadow each other fully.
        ["/api/session/:id/events", "/api/session/:id", false],
        // Only the parameter names differ: Nest reports a shadow, not a duplicate.
        ["/api/session/:sessionId", "/api/session/:id", true],
        // Shapes the check does not compare are reported for a look.
        ["/a/{*path}", "/a/:id", true],
        ["/a/b", "/a/{*path}", true],
        ["/files/report.pdf", "/files/:name.:ext", true],
    ])("%s shadowed by %s is unreachable: %s", (shadowed, winner, expected) => {
        expect(isUnreachable({ method: "GET", shadowed, winner })).toBe(
            expected,
        );
    });

    it("reads the NestJS shadow warning", () => {
        expect(
            parseRouteShadow(
                "Route GET /api/session/:id (SessionController#getSession) is shadowed by GET /api/session/stats (SessionController#getSessionStats). The first-registered route will match all matching requests on order-sensitive adapters.",
            ),
        ).toEqual({
            method: "GET",
            shadowed: "/api/session/:id",
            winner: "/api/session/stats",
        });
        expect(
            parseRouteShadow("Mapped {/api/session, GET} route"),
        ).toBeUndefined();
    });
});
