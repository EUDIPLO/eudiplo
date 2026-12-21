import { describe, expect, it } from "vitest";
import type {
    IssuanceConfiguration,
    ManagedAuthorizationServerData,
} from "../../../configuration/issuance/domain/issuance-configuration.js";
import { AuthorizationServerNotConfigured } from "../domain/authorization-server-errors.js";
import { SelectAuthorizationServer } from "./select-authorization-server.js";

const base = "https://issuer.example/issuers/tenant";

function select(servers: Array<Record<string, unknown>>) {
    return new SelectAuthorizationServer(
        {
            getForTenant: async () =>
                ({
                    authorizationServers:
                        servers as unknown as ManagedAuthorizationServerData[],
                }) as IssuanceConfiguration,
        },
        "https://issuer.example",
    );
}

describe("SelectAuthorizationServer", () => {
    it("uses the first enabled server that can be advertised", async () => {
        await expect(
            select([
                {
                    type: "external",
                    id: "off",
                    issuer: "https://x",
                    enabled: false,
                },
                { type: "chained", id: "incomplete" },
                { type: "oid4vp", id: "vp" },
            ]).execute("tenant"),
        ).resolves.toEqual({
            issuer: `${base}/authorization-servers/vp`,
            // The session keeps the first enabled entry's id.
            sessionServerId: "incomplete",
            // The metadata lists only the OID4VP server.
            nameInOffer: false,
        });
    });

    it.each([
        [{ type: "built-in", id: "b" }, base],
        [
            { type: "external", id: "e", issuer: "https://as.example" },
            "https://as.example",
        ],
        [
            { type: "chained", id: "c", upstream: { issuer: "u" } },
            `${base}/chained-as`,
        ],
    ])("resolves an explicit selection of %o", async (server, issuer) => {
        await expect(
            select([{ type: "built-in", id: "other" }, server]).execute(
                "tenant",
                server.id,
            ),
        ).resolves.toEqual({
            issuer,
            sessionServerId: issuer,
            // Two built-in entries share one issuer identifier.
            nameInOffer: server.type !== "built-in",
        });
    });

    it("names the server in the offer only when the metadata lists several", async () => {
        const single = await select([
            { type: "built-in", id: "a" },
            // Same issuer identifier: the metadata lists it once.
            { type: "built-in", id: "b" },
            {
                type: "external",
                id: "off",
                issuer: "https://x",
                enabled: false,
            },
        ]).execute("tenant");
        expect(single.nameInOffer).toBe(false);

        const several = await select([
            { type: "built-in", id: "a" },
            { type: "external", id: "e", issuer: "https://as.example" },
        ]).execute("tenant");
        expect(several.nameInOffer).toBe(true);
    });

    it("rejects an unknown, disabled or incomplete selection", async () => {
        const servers = [
            { type: "built-in", id: "off", enabled: false },
            { type: "chained", id: "incomplete" },
            // Removed in 9.0: OID4VP-backed chained server (`chained-as-vp`).
            { type: "chained", id: "legacy-vp", vp: { enabled: true } },
        ];
        for (const id of ["missing", "off", "incomplete", "legacy-vp"]) {
            await expect(select(servers).execute("tenant", id)).rejects.toThrow(
                new AuthorizationServerNotConfigured(
                    `Authorization server '${id}' is not configured or enabled`,
                ),
            );
        }
    });

    it("rejects a configuration without an advertisable server", async () => {
        await expect(
            select([{ type: "chained", id: "c" }]).execute("tenant"),
        ).rejects.toThrow("No enabled authorization server configured");
    });
});
