import type { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { parseRawKmsConfig } from "./kms-config.schema.js";

/** The validation issues a parse reports, by dotted path. */
function issues(input: unknown): Record<string, string> {
    try {
        parseRawKmsConfig(input);
    } catch (error) {
        const body = (error as BadRequestException).getResponse() as {
            errors?: { path: (string | number)[]; message: string }[];
        };
        return Object.fromEntries(
            (body.errors ?? []).map((issue) => [
                issue.path.join("."),
                issue.message,
            ]),
        );
    }
    return {};
}

const vault = (id: string, tenants?: unknown) => ({
    id,
    type: "vault",
    vaultUrl: "https://vault.example",
    vaultToken: "token",
    ...(tenants === undefined ? {} : { tenants }),
});

describe("kms.json tenants", () => {
    it("accepts tenants on a provider", () => {
        const config = parseRawKmsConfig({
            providers: [
                { id: "db", type: "db" },
                vault("hsm", ["tenant-a", "tenant_b"]),
            ],
        });
        expect(config.providers[1].tenants).toEqual(["tenant-a", "tenant_b"]);
    });

    it("refuses an empty list", () => {
        expect(issues({ providers: [vault("hsm", [])] })).toHaveProperty(
            "providers.0.tenants",
        );
    });

    it.each(["Tenant-A", "", "../x", "a/b", "-a"])(
        "refuses %j, which is no tenant ID",
        (tenantId) => {
            expect(
                issues({ providers: [vault("hsm", [tenantId])] }),
            ).toHaveProperty("providers.0.tenants.0");
        },
    );

    it("refuses tenants on a db provider with the reason", () => {
        expect(
            issues({
                providers: [
                    { id: "db", type: "db" },
                    { id: "rows", type: "db", tenants: ["tenant-a"] },
                ],
            })["providers.1.tenants"],
        ).toContain("is a db provider and takes no tenants");
    });

    it("refuses tenants on the default provider, naming it", () => {
        expect(
            issues({
                defaultProvider: "hsm",
                providers: [vault("hsm", ["tenant-a"])],
            })["providers.0.tenants"],
        ).toContain(
            "('hsm') is the default provider and must be usable by every tenant",
        );
    });
});
