import { describe, expect, it, vi } from "vitest";
import { ConfiguredCredentialAuthorizationSources } from "./configured-credential-authorization-sources.js";

describe("ConfiguredCredentialAuthorizationSources.authorizationServerId", () => {
    const base = "https://issuer.example/issuers/tenant";
    const upstream = { issuer: "https://kc.example" };

    const sourcesWith = (authorizationServers: unknown[]) => {
        const getIssuanceConfigurationOrDefault = vi
            .fn()
            .mockResolvedValue({ authorizationServers });
        return {
            getIssuanceConfigurationOrDefault,
            sources: new ConfiguredCredentialAuthorizationSources(
                {} as never,
                {} as never,
                {} as never,
                { getIssuanceConfigurationOrDefault } as never,
                { publicUrl: "https://issuer.example" } as never,
            ),
        };
    };

    const servers = [
        { type: "chained", id: "off", upstream, enabled: false },
        { type: "chained", id: "incomplete" },
        { type: "built-in", id: "b" },
        { type: "chained", id: "keycloak", upstream },
        { type: "chained", id: "second", upstream },
        { type: "oid4vp", id: "vp" },
        { type: "external", id: "idp", issuer: "https://idp.example" },
    ];

    it.each([
        [base, "b"],
        // Chained entries share an issuer: their tokens name the entry.
        [`${base}/chained-as`, undefined],
        [`${base}/authorization-servers/vp`, "vp"],
        ["https://idp.example", "idp"],
        [`${base}/authorization-servers/other`, undefined],
        ["https://elsewhere.example", undefined],
    ])("resolves the issuer %s to the entry %s", async (issuer, id) => {
        const { sources, getIssuanceConfigurationOrDefault } =
            sourcesWith(servers);
        await expect(
            sources.authorizationServerId("tenant", issuer),
        ).resolves.toBe(id);
        // A tenant without a stored configuration has the default entry.
        expect(getIssuanceConfigurationOrDefault).toHaveBeenCalledWith(
            "tenant",
            { store: false },
        );
    });

    it("resolves no entry once the server is disabled", async () => {
        const { sources } = sourcesWith([
            { type: "built-in", id: "b", enabled: false },
        ]);
        await expect(
            sources.authorizationServerId("tenant", base),
        ).resolves.toBeUndefined();
    });
});

describe("ConfiguredCredentialAuthorizationSources.chainedAuthorizationServerId", () => {
    const upstream = { issuer: "https://kc.example" };
    const sources = new ConfiguredCredentialAuthorizationSources(
        {} as never,
        {} as never,
        {} as never,
        {
            getIssuanceConfigurationOrDefault: vi.fn().mockResolvedValue({
                authorizationServers: [
                    { type: "chained", id: "off", upstream, enabled: false },
                    { type: "chained", id: "incomplete" },
                    { type: "built-in", id: "b" },
                    { type: "chained", id: "keycloak", upstream },
                    { type: "chained", id: "second", upstream },
                    { type: "oid4vp", id: "vp" },
                ],
            }),
        } as never,
        { publicUrl: "https://issuer.example" } as never,
    );

    it.each([
        ["keycloak", "keycloak"],
        // Not only the first enabled entry: a token names its own.
        ["second", "second"],
        ["off", undefined],
        ["gone", undefined],
        // Without an upstream, the chained server does not use the entry.
        ["incomplete", undefined],
        // An entry of another type does not issue chained tokens.
        ["b", undefined],
        ["vp", undefined],
        [undefined, undefined],
    ])("resolves the named entry %s to %s", async (entryId, expected) => {
        await expect(
            sources.chainedAuthorizationServerId(
                "tenant",
                entryId,
                upstream.issuer,
            ),
        ).resolves.toBe(expected);
    });

    it("counts a login only for the upstream the entry has now", async () => {
        await expect(
            sources.chainedAuthorizationServerId(
                "tenant",
                "keycloak",
                "https://kc.example",
            ),
        ).resolves.toBe("keycloak");
        await expect(
            sources.chainedAuthorizationServerId(
                "tenant",
                "keycloak",
                "https://old-idp.example",
            ),
        ).resolves.toBeUndefined();
        // A token that names no upstream is not credited to the entry.
        await expect(
            sources.chainedAuthorizationServerId(
                "tenant",
                "keycloak",
                undefined,
            ),
        ).resolves.toBeUndefined();
    });
});
