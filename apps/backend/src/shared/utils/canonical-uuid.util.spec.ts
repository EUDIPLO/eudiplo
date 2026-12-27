import { describe, expect, it } from "vitest";
import { canonicalUuid } from "./canonical-uuid.util.js";

const id = "0f8b1c2e-5a6d-4e7f-8a9b-0c1d2e3f4a5b";
const digits = id.replaceAll("-", "");

describe("canonicalUuid", () => {
    it.each([
        id,
        id.toUpperCase(),
        `{${id}}`,
        digits,
        `{${digits.toUpperCase()}}`,
        "0f8b-1c2e-5a6d-4e7f-8a9b-0c1d-2e3f-4a5b",
    ])("gives %j the canonical spelling", (text) =>
        expect(canonicalUuid(text)).toBe(id),
    );

    it.each([
        "",
        "session-1",
        "Order-4711",
        `{${id}`,
        `${id}}`,
        `${id}-`,
        `${id}0`,
        ` ${id}`,
        id.replace("-", "--"),
        id.replace("0f8b1c2e", "0f8b1c2g"),
    ])("leaves %j, which is no UUID, unchanged", (text) =>
        expect(canonicalUuid(text)).toBe(text),
    );
});
