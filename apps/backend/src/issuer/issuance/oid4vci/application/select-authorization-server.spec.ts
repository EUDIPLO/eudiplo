import { describe, expect, it } from "vitest";
import type {
    IssuanceConfiguration,
    ManagedAuthorizationServerData,
} from "../../../configuration/issuance/domain/issuance-configuration.js";
import {
    AuthorizationServerNotAllowed,
    AuthorizationServerNotConfigured,
} from "../domain/authorization-server-errors.js";
import { SelectAuthorizationServer } from "./select-authorization-server.js";

const base = "https://issuer.example/issuers/tenant";

function select(
    servers: Array<Record<string, unknown>>,
    bound: { id: string; authorizationServers: string[] }[] = [],
) {
    return new SelectAuthorizationServer(
        {
            getForTenant: async () =>
                ({
                    authorizationServers:
                        servers as unknown as ManagedAuthorizationServerData[],
                }) as IssuanceConfiguration,
        },
        "https://issuer.example",
        {
            boundAmong: async (_tenantId, ids) =>
                bound.filter(({ id }) => ids.includes(id)),
        },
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
            ]).execute("tenant", undefined, "authorization_code", []),
        ).resolves.toEqual({
            issuer: `${base}/authorization-servers/vp`,
            sessionServerId: "vp",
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
            select([{ type: "oid4vp", id: "other" }, server]).execute(
                "tenant",
                server.id,
                "authorization_code",
                [],
            ),
        ).resolves.toEqual({
            issuer,
            sessionServerId: server.id,
            nameInOffer: true,
        });
    });

    it("stores the entry that tokens of a shared external issuer resolve to", async () => {
        const external = (id: string) => ({
            type: "external",
            id,
            issuer: "https://as.example",
        });
        await expect(
            select([external("first"), external("second")]).execute(
                "tenant",
                "second",
                "authorization_code",
                [],
            ),
        ).resolves.toMatchObject({ sessionServerId: "first" });
    });

    it("does not name an explicitly selected server when it is the only one", async () => {
        await expect(
            select([{ type: "built-in", id: "b" }]).execute(
                "tenant",
                "b",
                "authorization_code",
                [],
            ),
        ).resolves.toMatchObject({ sessionServerId: "b", nameInOffer: false });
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
        ]).execute("tenant", undefined, "authorization_code", []);
        expect(single.nameInOffer).toBe(false);

        const several = await select([
            { type: "built-in", id: "a" },
            { type: "external", id: "e", issuer: "https://as.example" },
        ]).execute("tenant", undefined, "authorization_code", []);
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
            await expect(
                select(servers).execute("tenant", id, "authorization_code", []),
            ).rejects.toThrow(
                new AuthorizationServerNotConfigured(
                    `Authorization server '${id}' is not configured or enabled`,
                ),
            );
        }
    });

    it("refuses a chained entry that the shared chained endpoint does not use", async () => {
        const chained = (id: string) => ({
            type: "chained",
            id,
            upstream: { issuer: "u" },
        });
        const selection = select([chained("first"), chained("second")]);
        await expect(
            selection.execute("tenant", "second", "authorization_code", []),
        ).rejects.toThrow(
            new AuthorizationServerNotConfigured(
                "Authorization server 'second' is not used: only the first enabled chained server, 'first', is",
            ),
        );
        await expect(
            selection.execute("tenant", "first", "authorization_code", []),
        ).resolves.toMatchObject({ issuer: `${base}/chained-as` });
        // A disabled first entry leaves the endpoint to the second.
        await expect(
            select([
                { ...chained("first"), enabled: false },
                chained("second"),
            ]).execute("tenant", "second", "authorization_code", []),
        ).resolves.toMatchObject({ issuer: `${base}/chained-as` });
    });

    describe("for a pre-authorized code", () => {
        const flow = "pre_authorized_code";
        const vp = { type: "oid4vp", id: "vp" };
        const builtIn = { type: "built-in", id: "b" };

        it("uses the built-in server wherever it is listed", async () => {
            const expected = { issuer: base, nameInOffer: true };
            await expect(
                select([vp, builtIn]).execute("tenant", undefined, flow, []),
            ).resolves.toEqual({ ...expected, sessionServerId: "b" });
            await expect(
                select([vp, builtIn]).execute("tenant", "b", flow, []),
            ).resolves.toEqual({ ...expected, sessionServerId: "b" });
        });

        it("refuses another server and a tenant without an enabled built-in one", async () => {
            await expect(
                select([vp, builtIn]).execute("tenant", "vp", flow, []),
            ).rejects.toThrow("'vp' cannot redeem pre-authorized codes");
            for (const servers of [[vp], [vp, { ...builtIn, enabled: false }]])
                await expect(
                    select(servers).execute("tenant", undefined, flow, []),
                ).rejects.toThrow("needs an enabled built-in");
            await expect(
                select([{ ...builtIn, enabled: false }]).execute(
                    "tenant",
                    "b",
                    flow,
                    [],
                ),
            ).rejects.toThrow("'b' is not configured or enabled");
        });
    });

    it("rejects a configuration without an advertisable server", async () => {
        await expect(
            select([{ type: "chained", id: "c" }]).execute(
                "tenant",
                undefined,
                "authorization_code",
                [],
            ),
        ).rejects.toThrow("No enabled authorization server configured");
    });

    describe("credential configurations that name their authorization servers", () => {
        const builtIn = { type: "built-in", id: "b" };
        const upstream = { issuer: "https://kc.example" };
        const keycloak = { type: "chained", id: "keycloak", upstream };
        const vp = { type: "oid4vp", id: "vp" };
        const bound = [
            { id: "member", authorizationServers: ["keycloak", "vp"] },
            { id: "badge", authorizationServers: ["vp"] },
            { id: "staff", authorizationServers: ["keycloak"] },
        ];
        const servers = [builtIn, keycloak, vp];
        const NONE_FITS =
            "No enabled authorization server that this offer can use is allowed by the credential configuration";
        const offer = (
            configured: Array<Record<string, unknown>>,
            requested: string | undefined,
            ids: string[],
            flow:
                | "authorization_code"
                | "pre_authorized_code" = "authorization_code",
        ) => select(configured, bound).execute("tenant", requested, flow, ids);

        it("uses the first enabled server the configuration allows, not the first listed", async () => {
            await expect(
                offer(servers, undefined, ["member"]),
            ).resolves.toMatchObject({
                sessionServerId: "keycloak",
                issuer: `${base}/chained-as`,
                nameInOffer: true,
            });
        });

        it("uses a server that every configuration of the offer allows", async () => {
            await expect(
                offer(servers, undefined, ["member", "free", "badge"]),
            ).resolves.toMatchObject({ sessionServerId: "vp" });
        });

        it("ignores the bindings of configurations the offer does not contain", async () => {
            await expect(
                offer(servers, undefined, ["free"]),
            ).resolves.toMatchObject({ sessionServerId: "b" });
        });

        it("refuses a requested server that a configuration does not allow", async () => {
            const refused = offer(servers, "keycloak", ["member", "badge"]);
            await expect(refused).rejects.toBeInstanceOf(
                AuthorizationServerNotAllowed,
            );
            await expect(refused).rejects.toThrow(
                "Authorization server 'keycloak' is not allowed by the credential configuration 'badge' (authorizationServers)",
            );
        });

        it("accepts a requested server that every configuration allows", async () => {
            await expect(
                offer(servers, "vp", ["member", "badge"]),
            ).resolves.toMatchObject({ sessionServerId: "vp" });
        });

        it("refuses an offer whose configurations allow no common server, naming them", async () => {
            const refused = offer(servers, undefined, ["staff", "badge"]);
            await expect(refused).rejects.toBeInstanceOf(
                AuthorizationServerNotAllowed,
            );
            await expect(refused).rejects.toThrow(
                `${NONE_FITS}s 'badge', 'staff'`,
            );
        });

        it("refuses a configuration whose only server is disabled or gone", async () => {
            for (const configured of [
                [builtIn, keycloak, { ...vp, enabled: false }],
                [builtIn, keycloak],
            ]) {
                await expect(
                    offer(configured, undefined, ["badge"]),
                ).rejects.toThrow(`${NONE_FITS} 'badge'`);
            }
        });

        it("refuses a configuration that names only a later entry of a shared issuer", async () => {
            const second = { type: "chained", id: "second", upstream };
            await expect(
                select(
                    [keycloak, second],
                    [{ id: "member", authorizationServers: ["second"] }],
                ).execute("tenant", undefined, "authorization_code", [
                    "member",
                ]),
            ).rejects.toThrow(`${NONE_FITS} 'member'`);
        });

        it("refuses a pre-authorized offer for a configuration that does not allow the built-in server", async () => {
            // The built-in server exists and is enabled: the binding refuses.
            const refused = offer(
                servers,
                undefined,
                ["staff"],
                "pre_authorized_code",
            );
            await expect(refused).rejects.toBeInstanceOf(
                AuthorizationServerNotAllowed,
            );
            await expect(refused).rejects.toThrow(`${NONE_FITS} 'staff'`);
            await expect(
                offer(servers, "b", ["staff"], "pre_authorized_code"),
            ).rejects.toThrow(
                "Authorization server 'b' is not allowed by the credential configuration 'staff' (authorizationServers)",
            );
            await expect(
                select(servers, [
                    { id: "staff", authorizationServers: ["b"] },
                ]).execute("tenant", undefined, "pre_authorized_code", [
                    "staff",
                ]),
            ).resolves.toMatchObject({ sessionServerId: "b" });
        });
    });
});
