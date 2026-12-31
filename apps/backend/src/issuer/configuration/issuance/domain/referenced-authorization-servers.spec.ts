import { describe, expect, it } from "vitest";
import {
    referencedAuthorizationServerRefusal,
    removedAuthorizationServerIds,
} from "./referenced-authorization-servers.js";

describe("removedAuthorizationServerIds", () => {
    it("lists stored IDs the next list no longer has", () => {
        expect(
            removedAuthorizationServerIds(
                [{ id: "built-in-1" }, { id: "keycloak" }, { id: "old" }],
                [{ id: "keycloak" }, { id: "new" }],
            ),
        ).toEqual(["built-in-1", "old"]);
    });

    it("lists nothing for a kept, disabled or reordered entry", () => {
        expect(
            removedAuthorizationServerIds(
                [{ id: "a" }, { id: "b" }],
                [{ id: "b", enabled: false } as { id: string }, { id: "a" }],
            ),
        ).toEqual([]);
    });

    it("lists nothing when nothing is stored", () => {
        expect(removedAuthorizationServerIds(undefined, [{ id: "a" }])).toEqual(
            [],
        );
    });
});

describe("referencedAuthorizationServerRefusal", () => {
    const references = [
        { id: "pid", authorizationServers: ["keycloak"] },
        { id: "diploma", authorizationServers: ["keycloak", "old"] },
        { id: "open", authorizationServers: [] },
    ];

    it("accepts removing an entry no credential configuration names", () => {
        expect(
            referencedAuthorizationServerRefusal(["unused"], references),
        ).toBeUndefined();
        expect(
            referencedAuthorizationServerRefusal([], references),
        ).toBeUndefined();
    });

    it("names each removed entry with the credential configurations naming it", () => {
        expect(
            referencedAuthorizationServerRefusal(
                ["old", "unused", "keycloak"],
                references,
            ),
        ).toBe(
            "Authorization servers that credential configurations name in authorizationServers cannot be removed or renamed: 'keycloak' (named by 'diploma', 'pid'); 'old' (named by 'diploma'). Change authorizationServers of these credential configurations first, or disable the authorization server instead.",
        );
    });
});
