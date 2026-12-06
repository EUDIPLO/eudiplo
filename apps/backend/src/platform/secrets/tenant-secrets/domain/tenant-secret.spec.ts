import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import { describe, expect, it } from "vitest";
import {
    readDestinations,
    sourceReference,
    type TenantSecretSpec,
    useRefusal,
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
        allowAnyDestination = false,
    ) => ({ uses, destinations, allowAnyDestination });
    const any = (uses: TenantSecretSpec["uses"]) => spec(uses, null, true);

    it("is false while the value goes nowhere new", () => {
        expect(
            widens(spec([a, b], ["https://x"]), spec([a], ["https://x"])),
        ).toBe(false);
        expect(
            widens(
                spec([a], ["https://x", "https://y"]),
                spec([a], ["https://y"]),
            ),
        ).toBe(false);
        // Any destination before: every list of origins narrows.
        expect(widens(any([a]), spec([a], ["https://x"]))).toBe(false);
        expect(widens(any([a]), any([a]))).toBe(false);
        // No destination at all is the narrowest.
        expect(widens(spec([a], ["https://x"]), spec([a], null))).toBe(false);
    });

    it("is true for a field more, an origin more, or any destination", () => {
        expect(widens(any([a]), any([a, b]))).toBe(true);
        expect(widens(any([a]), any([b]))).toBe(true);
        expect(
            widens(
                spec([a], ["https://x"]),
                spec([a], ["https://x", "https://y"]),
            ),
        ).toBe(true);
        expect(widens(spec([a], ["https://x"]), any([a]))).toBe(true);
        expect(widens(spec([a], null), spec([a], ["https://x"]))).toBe(true);
    });
});

describe("useRefusal", () => {
    const WEBHOOK = "WebhookEndpoint:auth.config.value";
    const secret = (
        destinations?: string[] | null,
        allowAnyDestination = false,
    ) => ({
        uses: [WEBHOOK] as TenantSecretSpec["uses"],
        destinations,
        allowAnyDestination,
    });

    it("allows a listed field to any address only when the secret says so", () => {
        expect(
            useRefusal(secret(null, true), WEBHOOK, "https://x.example/a"),
        ).toBeUndefined();
        expect(
            useRefusal(secret(null, true), WEBHOOK, undefined),
        ).toBeUndefined();
        for (const none of [secret(), secret(null), secret([])])
            expect(useRefusal(none, WEBHOOK, "https://x.example/a")).toBe(
                "it lists no destinations and does not allow any destination",
            );
    });

    it("refuses a field that is not listed", () => {
        expect(useRefusal(secret(null, true), "Client:secret", undefined)).toBe(
            "its uses do not list Client:secret",
        );
    });

    it("compares the origin of the address with the destinations", () => {
        const limited = secret(["https://crm.example"]);
        expect(
            useRefusal(limited, WEBHOOK, "https://crm.example/hooks?x=1"),
        ).toBeUndefined();
        expect(
            useRefusal(limited, WEBHOOK, "https://crm.example:443/"),
        ).toBeUndefined();
        for (const address of [
            "http://crm.example/hooks",
            "https://crm.example.evil.test/",
            "https://crm.example:8443/",
            "https://user@evil.test/@crm.example",
        ])
            expect(useRefusal(limited, WEBHOOK, address), address).toMatch(
                /^it may be sent only to https:\/\/crm\.example, not to /,
            );
        expect(useRefusal(limited, WEBHOOK, "no url")).toBe(
            "it may be sent only to https://crm.example",
        );
        expect(useRefusal(limited, WEBHOOK, undefined)).toBe(
            "it may be sent only to https://crm.example",
        );
    });
});
