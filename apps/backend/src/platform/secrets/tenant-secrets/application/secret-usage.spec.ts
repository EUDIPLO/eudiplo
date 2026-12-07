import { describe, expect, it } from "vitest";
import { SecretUsage } from "./secret-usage.js";

describe("SecretUsage", () => {
    const field = (id: string, value: string) => ({
        kind: "WebhookEndpoint" as const,
        id,
        property: "auth",
        description: `webhook endpoint '${id}'`,
        value,
    });

    it("lists the stored fields that name a source directly, by identity", async () => {
        const usage = new SecretUsage();
        usage.registerFields(async () => [
            field("b-env", "${env:EUDIPLO_ACME__TOKEN}"),
            field("literal", "EUDIPLO_ACME__TOKEN"),
            field("malformed", "${env:lower}"),
            field("a-vault", "${vault:kv/eudiplo/acme/crm#token@2}"),
        ]);
        usage.registerFields(async (tenantId) =>
            tenantId === "acme"
                ? [field("c-other", "${env:EUDIPLO_ACME__OTHER}")]
                : [],
        );

        expect(
            (await usage.namingSource("acme", "env:EUDIPLO_ACME__TOKEN")).map(
                (found) => found.id,
            ),
        ).toEqual(["b-env"]);
        // Another version of the Vault key is the same source.
        expect(
            (
                await usage.namingSource(
                    "acme",
                    "vault:kv/eudiplo/acme/crm#token",
                )
            ).map((found) => found.id),
        ).toEqual(["a-vault"]);
    });

    it("names nothing without finders", async () => {
        expect(await new SecretUsage().namingSource("acme", "env:X")).toEqual(
            [],
        );
    });
});
