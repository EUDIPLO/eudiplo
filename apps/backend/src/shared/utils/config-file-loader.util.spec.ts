import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { loadConfigDto } from "./config-file-loader.util.js";

describe("loadConfigDto", () => {
    const schema = z.object({ id: z.string(), url: z.url() }).strict();
    const folder = mkdtempSync(join(tmpdir(), "config-"));
    let files = 0;
    const file = (content: unknown) => {
        const path = join(folder, `${files++}.json`);
        writeFileSync(path, JSON.stringify(content));
        return path;
    };
    afterAll(() => rmSync(folder, { recursive: true, force: true }));
    const keep = <V>(value: V) => value;

    // Modules that validate with `@Body({ schema })` pass the zod schema
    // itself, no longer a createZodDto class with a `schema` property.
    it("validates a file against a plain zod schema", () => {
        expect(
            loadConfigDto(
                file({ id: "crm", url: "https://a.example" }),
                schema,
                keep,
            ),
        ).toEqual({ id: "crm", url: "https://a.example" });
    });

    it("refuses a file the plain zod schema refuses", () => {
        const issuesOf = (content: unknown) => {
            try {
                loadConfigDto(file(content), schema, keep);
            } catch (error) {
                expect(error).toBeInstanceOf(z.ZodError);
                return (error as z.ZodError).issues.map((issue) => issue.code);
            }
            throw new Error("expected the file to be refused");
        };

        expect(issuesOf({ id: "crm", url: "not a url" })).toEqual([
            "invalid_format",
        ]);
        expect(
            issuesOf({ id: "crm", url: "https://a.example", extra: 1 }),
        ).toEqual(["unrecognized_keys"]);
    });
});
