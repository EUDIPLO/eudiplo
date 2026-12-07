import { describe, expect, it } from "vitest";
import {
    KEY_CHAIN_PRIVATE_KEY_EXPORT,
    privateKeyExportAllowed,
} from "./private-key-export.js";

const settings = (value: unknown) => ({
    get: (name: string) =>
        name === KEY_CHAIN_PRIVATE_KEY_EXPORT ? value : undefined,
});

describe("privateKeyExportAllowed", () => {
    it("allows the export only with the setting true", () => {
        expect(privateKeyExportAllowed(settings(true))).toBe(true);
    });

    it.each([undefined, false, "true", 1])("refuses it with %s", (value) => {
        expect(privateKeyExportAllowed(settings(value))).toBe(false);
    });
});
