import { describe, expect, test } from "vitest";
import { freeStatusIndexes } from "./free-status-indexes.js";

describe("freeStatusIndexes", () => {
    test("returns the entries before the handed-out ones", () => {
        expect(
            freeStatusIndexes({
                stack: [],
                allocationOrder: [2, 0, 3, 1],
                freeCount: 3,
            }),
        ).toEqual([2, 0, 3]);
    });

    test("returns nothing for a list that is used up or not open yet", () => {
        expect(
            freeStatusIndexes({
                stack: [],
                allocationOrder: [2, 0],
                freeCount: 0,
            }),
        ).toEqual([]);
        expect(
            freeStatusIndexes({ stack: [], allocationOrder: [], freeCount: 0 }),
        ).toEqual([]);
    });

    test("reads a list of an earlier release from where that release keeps them", () => {
        expect(
            freeStatusIndexes({
                stack: [4, 1],
                allocationOrder: null,
                freeCount: null,
            }),
        ).toEqual([4, 1]);
    });
});
