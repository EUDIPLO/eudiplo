import { describe, expect, it } from "vitest";
import { notAuthorizedBy } from "./credential-authorization-servers.js";

describe("notAuthorizedBy", () => {
    const bound = [
        { id: "member", authorizationServers: ["keycloak"] },
        { id: "badge", authorizationServers: ["keycloak", "pid-login"] },
    ];

    it("returns the configurations that do not name the server", () => {
        expect(notAuthorizedBy(bound, "pid-login")).toEqual(["member"]);
        expect(notAuthorizedBy(bound, "keycloak")).toEqual([]);
        expect(notAuthorizedBy(bound, "built-in")).toEqual(["badge", "member"]);
    });

    it("refuses every bound configuration at a server without an entry", () => {
        expect(notAuthorizedBy(bound, undefined)).toEqual(["badge", "member"]);
    });

    it("refuses nothing when no configuration is bound", () => {
        expect(notAuthorizedBy([], undefined)).toEqual([]);
    });
});
