import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import { describe, expect, it } from "vitest";
import {
    readDestinations,
    sourceReference,
    type TenantSecretSpec,
    widens,
} from "./tenant-secret.js";

describe("sourceReference", () => {
    it("writes the reference that reads the source", () => {
        expect(sourceReference({ type: "stored" })).toBeUndefined();
        expect(sourceReference({ type: "env", name: "ACME__TOKEN" })).toBe(
            "${env:ACME__TOKEN}",
        );
        expect(
            sourceReference({
                type: "vault",
                mount: "kv",
                path: "eudiplo/acme/crm",
                key: "token",
            }),
        ).toBe("${vault:kv/eudiplo/acme/crm#token}");
        expect(
            sourceReference({
                type: "vault",
                mount: "kv",
                path: "eudiplo/acme/crm",
                key: "token",
                version: 3,
            }),
        ).toBe("${vault:kv/eudiplo/acme/crm#token@3}");
    });

    it("gives no valid reference for a path that leaves its place", () => {
        for (const path of ["a/../b", "a#b", "a@1", "a}"]) {
            const text = sourceReference({
                type: "vault",
                mount: "kv",
                path,
                key: "token",
            }) as string;
            const parsed = parseSecretReference(text);
            expect(
                parsed?.ok === true &&
                    parsed.reference.source === "vault" &&
                    parsed.reference.path === path,
                path,
            ).toBe(false);
        }
    });
});

describe("readDestinations", () => {
    it("returns origins once each", () => {
        expect(
            readDestinations([
                "https://crm.example",
                "https://crm.example/",
                "http://localhost:8080",
                // Written as URL normalizes them.
                "https://CRM.example",
                "https://crm.example:443",
            ]),
        ).toEqual({
            origins: ["https://crm.example", "http://localhost:8080"],
        });
    });

    it("names every entry that is no origin", () => {
        expect(
            readDestinations([
                "https://crm.example/hooks",
                "crm.example",
                "ftp://crm.example",
                "https://user@crm.example",
                "https://crm.example?",
                "https://crm.example#x",
                "https://crm.example//",
                "https://ok.example",
            ]),
        ).toEqual({
            invalid: [
                "https://crm.example/hooks",
                "crm.example",
                "ftp://crm.example",
                "https://user@crm.example",
                "https://crm.example?",
                "https://crm.example#x",
                "https://crm.example//",
            ],
        });
    });
});

describe("widens", () => {
    const a = "WebhookEndpoint:auth.config.value";
    const b = "AttributeProvider:auth.config.value";
    const spec = (
        uses: TenantSecretSpec["uses"],
        destinations?: string[] | null,
    ) => ({ uses, destinations });

    it("is false while the value goes nowhere new", () => {
        expect(widens(spec([a, b]), spec([a]))).toBe(false);
        expect(
            widens(
                spec([a], ["https://x", "https://y"]),
                spec([a], ["https://y"]),
            ),
        ).toBe(false);
        // No limit before: any list of origins narrows.
        expect(widens(spec([a]), spec([a], ["https://x"]))).toBe(false);
        expect(widens(spec([a], null), spec([a], null))).toBe(false);
    });

    it("is true for a field more, an origin more, or no limit any longer", () => {
        expect(widens(spec([a]), spec([a, b]))).toBe(true);
        expect(widens(spec([a]), spec([b]))).toBe(true);
        expect(
            widens(
                spec([a], ["https://x"]),
                spec([a], ["https://x", "https://y"]),
            ),
        ).toBe(true);
        expect(widens(spec([a], ["https://x"]), spec([a], null))).toBe(true);
        expect(widens(spec([a], ["https://x"]), spec([a], []))).toBe(true);
    });
});
