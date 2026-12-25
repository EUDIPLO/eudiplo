import { describe, expect, it } from "vitest";
import {
    assertWithinSchemaLimits,
    MAX_SCHEMA_DEPTH,
    MAX_SCHEMA_NAME_LENGTH,
    MAX_SCHEMA_VALUES,
} from "./referenced-schema-limits.js";

const nested = (levels: number) => "[".repeat(levels) + "]".repeat(levels);

describe("assertWithinSchemaLimits", () => {
    it.each([
        ["the deepest nesting", nested(MAX_SCHEMA_DEPTH)],
        [
            "brackets in a string after an escaped quote",
            JSON.stringify({ pattern: `"${"[".repeat(100)}` }),
        ],
        [
            "the longest member name",
            JSON.stringify({ ["a".repeat(MAX_SCHEMA_NAME_LENGTH)]: 0 }),
        ],
        // The array is a value as well.
        [
            "the most values",
            JSON.stringify(new Array(MAX_SCHEMA_VALUES - 1).fill(0)),
        ],
    ])("returns a document with %s unchanged", (_name, json) => {
        expect(assertWithinSchemaLimits(json)).toBe(json);
    });

    it.each([
        ["deeper nesting", nested(MAX_SCHEMA_DEPTH + 1), "nests deeper than"],
        [
            "deeper nesting after an escaped quote",
            `["\\"",${nested(MAX_SCHEMA_DEPTH)}]`,
            "nests deeper than",
        ],
        [
            "a longer member name",
            JSON.stringify([{ ["a".repeat(MAX_SCHEMA_NAME_LENGTH + 1)]: 0 }]),
            "member name longer than",
        ],
        [
            "more values",
            JSON.stringify(new Array(MAX_SCHEMA_VALUES).fill(0)),
            "more than 10000 values",
        ],
        ["no JSON", "<html>", "JSON"],
    ])("refuses a document with %s", (_name, json, message) => {
        expect(() => assertWithinSchemaLimits(json)).toThrow(message);
    });
});
