import { describe, expect, it } from "vitest";
import {
    createSchemaLimiter,
    MAX_IMPORT_VALUES,
    MAX_SCHEMA_DEPTH,
    MAX_SCHEMA_NAME_LENGTH,
} from "./referenced-schema-limits.js";

const nested = (levels: number) => "[".repeat(levels) + "]".repeat(levels);

describe("createSchemaLimiter", () => {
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
            JSON.stringify(new Array(MAX_IMPORT_VALUES - 1).fill(0)),
        ],
    ])("returns a document with %s unchanged", (_name, json) => {
        expect(createSchemaLimiter()(json)).toBe(json);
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
            JSON.stringify(new Array(MAX_IMPORT_VALUES).fill(0)),
            "more than 10000 values",
        ],
        ["no JSON", "<html>", "JSON"],
    ])("refuses a document with %s", (_name, json, message) => {
        expect(() => createSchemaLimiter()(json)).toThrow(message);
    });

    it("refuses a small schema whose claim paths add up to a large query", () => {
        let schema: object = Object.fromEntries(
            Array.from({ length: 5_000 }, (_, i) => [`c${i}`, 0]),
        );
        for (let i = 0; i < 14; i++) {
            schema = { ["a".repeat(256)]: { properties: schema } };
        }
        const json = JSON.stringify({ properties: schema });
        expect(json.length).toBeLessThan(100_000);
        expect(() => createSchemaLimiter()(json)).toThrow(
            "paths of the schemas exceed",
        );
    });

    it("counts escaped and multi-byte names as in the query", () => {
        // 256 characters of six bytes each.
        const json = JSON.stringify({
            ["\u0001".repeat(256)]: new Array(800).fill(0),
        });
        expect(() => createSchemaLimiter()(json)).toThrow(
            "paths of the schemas exceed",
        );
    });

    it("adds up the documents of one import", () => {
        const json = JSON.stringify(new Array(MAX_IMPORT_VALUES / 2).fill(0));
        const check = createSchemaLimiter();
        expect(check(json)).toBe(json);
        expect(() => check(json)).toThrow("more than 10000 values");
        expect(createSchemaLimiter()(json)).toBe(json);
    });
});
