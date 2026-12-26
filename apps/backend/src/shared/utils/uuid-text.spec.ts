import { describe, expect, it } from "vitest";
import { UUID_TEXT_PATTERN } from "./uuid-text.js";

const id = "abcdefab-cdef-0123-4567-89abcdef0123";

describe("UUID text identity", () => {
    it("accepts every optional PostgreSQL hyphen and brace spelling", () => {
        const groups = id.replaceAll("-", "").match(/.{4}/g)!;
        for (let mask = 0; mask < 128; mask++) {
            const spelling = groups
                .map((group, i) =>
                    i > 0 && mask & (1 << (i - 1)) ? `-${group}` : group,
                )
                .join("");
            for (const value of [
                spelling,
                spelling.toUpperCase(),
                `{${spelling}}`,
                `{${spelling.toUpperCase()}}`,
            ]) {
                expect(value).toMatch(new RegExp(UUID_TEXT_PATTERN));
            }
        }
    });

    it.each([
        "",
        "not-a-uuid",
        `{${id}`,
        `${id}}`,
        `{{${id}}}`,
        `${id}-`,
        id.replace("-", "--"),
        id.replace("abcdefab", "abc-defab"),
        id.replace("a", "g"),
        `${id}\n`,
        ` ${id}`,
    ])("does not match malformed stored text %j", (value) => {
        expect(value).not.toMatch(new RegExp(UUID_TEXT_PATTERN));
    });
});
