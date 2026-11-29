import { describe, expect, it } from "vitest";
import {
    configAllowListAllows,
    configsOutsideAllowList,
    isConfigAllowListLimited,
} from "./config-allow-list.js";

describe("client config allow-lists", () => {
    it.each([
        [undefined, true],
        [null, true],
        [[], false],
        [["a"], true],
    ])("allow-list %j allows 'a': %s", (allowed, expected) => {
        expect(configAllowListAllows(allowed, "a")).toBe(expected);
    });

    it("limits for every list, an empty one included", () => {
        expect(isConfigAllowListLimited(undefined)).toBe(false);
        expect(isConfigAllowListLimited(null)).toBe(false);
        expect(isConfigAllowListLimited([])).toBe(true);
        expect(isConfigAllowListLimited(["a"])).toBe(true);
    });

    it("names the IDs outside the list in their order", () => {
        expect(configsOutsideAllowList([], ["a", "b"])).toEqual(["a", "b"]);
        expect(configsOutsideAllowList(["b"], ["c", "b", "a"])).toEqual([
            "c",
            "a",
        ]);
        expect(configsOutsideAllowList(null, ["a", "b"])).toEqual([]);
    });
});
