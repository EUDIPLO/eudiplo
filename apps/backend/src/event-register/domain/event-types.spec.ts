import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { EVENT_TYPE_NAMES } from "./event-types.js";

const reference = readFileSync(
    fileURLToPath(
        new URL(
            "../../../../docs/docs/reference/event-register.md",
            import.meta.url,
        ),
    ),
    "utf8",
);

describe("EVENT_TYPES", () => {
    test("the format reference documents every event type", () => {
        const documented = [
            ...reference.matchAll(/^\| `([a-z_]+\.[a-z_]+)` \|/gm),
        ].map((match) => match[1]);
        expect(documented.sort()).toEqual([...EVENT_TYPE_NAMES].sort());
    });
});
