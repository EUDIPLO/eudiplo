import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { describe, expect, it } from "vitest";
import { filePointer } from "./secret-fields.js";

describe("filePointer", () => {
    it("starts at the root of a document, below spec", () => {
        expect(
            filePointer({ $schema: schemaUrl("WebhookEndpoint"), spec: {} }, [
                "auth",
                "config",
                "value",
            ]),
        ).toBe("/spec/auth/config/value");
    });

    it("starts at the root of a bare file", () => {
        expect(filePointer({ providers: [] }, ["providers", 0, "pin"])).toBe(
            "/providers/0/pin",
        );
    });

    it("escapes ~ and / in keys (RFC 6901)", () => {
        expect(filePointer({}, ["a/b", "c~d", 0])).toBe("/a~1b/c~0d/0");
    });
});
