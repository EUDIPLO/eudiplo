import { describe, expect, it, vi } from "vitest";
import { TypeOrmIssuanceConfigPresentationConfigReferences } from "./typeorm-issuance-config-presentation-config-references.js";

function setup(config: unknown = null) {
    const findOne = vi.fn().mockResolvedValue(config);
    return {
        findOne,
        source: new TypeOrmIssuanceConfigPresentationConfigReferences({
            findOne,
        } as any),
    };
}

const server = (overrides: object = {}) => ({
    id: "vp",
    type: "oid4vp",
    presentationConfigId: "pid",
    ...overrides,
});

describe("TypeOrmIssuanceConfigPresentationConfigReferences", () => {
    it.each([
        ["an oid4vp server", server()],
        ["a disabled oid4vp server", server({ enabled: false })],
    ])("finds the issuance configuration with %s", async (_name, entry) => {
        const { source, findOne } = setup({
            tenantId: "tenant",
            authorizationServers: [{ id: "built-in", type: "built-in" }, entry],
        });

        expect(await source.findReferences("tenant", "pid")).toEqual([
            { kind: "IssuanceConfig" },
        ]);
        expect(findOne.mock.calls[0][0].where).toEqual({ tenantId: "tenant" });
    });

    it.each([
        ["no stored configuration", null],
        ["no servers", { authorizationServers: null }],
        [
            "another presentation config",
            {
                authorizationServers: [
                    server({ presentationConfigId: "pid-2" }),
                ],
            },
        ],
        [
            "a server of another type",
            { authorizationServers: [server({ type: "external" })] },
        ],
    ])("finds none with %s", async (_name, config) => {
        const { source } = setup(config);

        expect(await source.findReferences("tenant", "pid")).toEqual([]);
    });
});
