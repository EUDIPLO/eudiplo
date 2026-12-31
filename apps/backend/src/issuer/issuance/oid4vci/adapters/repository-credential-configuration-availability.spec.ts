import { describe, expect, it, vi } from "vitest";
import { RepositoryCredentialConfigurationAvailability } from "./repository-credential-configuration-availability.js";

describe("RepositoryCredentialConfigurationAvailability", () => {
    const adapterWith = (
        configurations: {
            id: string;
            disabled: boolean;
            config?: { scope?: string };
            iaeActions?: object[] | null;
            authorizationServers?: string[] | null;
        }[],
    ) => {
        const listForTenant = vi.fn().mockResolvedValue(configurations);
        return {
            listForTenant,
            adapter: new RepositoryCredentialConfigurationAvailability({
                listForTenant,
            }),
        };
    };

    it("returns the scopes of the enabled configurations", async () => {
        const { adapter } = adapterWith([
            { id: "pid", disabled: false, config: { scope: "pid" } },
            { id: "old", disabled: true, config: { scope: "pid" } },
            { id: "mdl", disabled: false, config: {} },
        ]);
        await expect(adapter.scopes("t")).resolves.toEqual([
            { id: "pid", scope: "pid" },
        ]);
    });

    it("returns the disabled ones among the IDs", async () => {
        const { adapter, listForTenant } = adapterWith([
            { id: "pid", disabled: true },
            { id: "mdl", disabled: false },
        ]);
        await expect(
            adapter.disabledAmong("t", ["pid", "mdl", "pid"]),
        ).resolves.toEqual(["pid"]);
        expect(listForTenant).toHaveBeenCalledWith("t", ["pid", "mdl"]);
    });

    it("returns the IDs the tenant has no enabled configuration for", async () => {
        const { adapter, listForTenant } = adapterWith([
            { id: "pid", disabled: false },
            { id: "mdl", disabled: true },
        ]);
        await expect(
            adapter.unknownAmong("t", ["pid", "nope", "mdl", "pid"]),
        ).resolves.toEqual(["nope", "mdl"]);
        expect(listForTenant).toHaveBeenCalledWith("t", ["pid", "nope", "mdl"]);
    });

    it("returns those with interactive steps among the IDs, disabled ones too", async () => {
        const { adapter, listForTenant } = adapterWith([
            { id: "web", disabled: false, iaeActions: [{}] },
            { id: "old", disabled: true, iaeActions: [{}] },
            { id: "empty", disabled: false, iaeActions: [] },
            { id: "none", disabled: false, iaeActions: null },
            { id: "pid", disabled: false },
        ]);
        const ids = ["web", "old", "empty", "none", "pid"];
        await expect(adapter.withInteractiveSteps("t", ids)).resolves.toEqual([
            "old",
            "web",
        ]);
        expect(listForTenant).toHaveBeenCalledWith("t", ids);
    });

    it("looks nothing up without IDs", async () => {
        const { adapter, listForTenant } = adapterWith([]);
        await expect(adapter.disabledAmong("t", [])).resolves.toEqual([]);
        await expect(adapter.unknownAmong("t", [])).resolves.toEqual([]);
        await expect(adapter.withInteractiveSteps("t", [])).resolves.toEqual(
            [],
        );
        expect(listForTenant).not.toHaveBeenCalled();
    });

    it("returns those that name authorization servers among the IDs", async () => {
        const { adapter, listForTenant } = adapterWith([
            { id: "bound", disabled: false, authorizationServers: ["kc"] },
            { id: "old", disabled: true, authorizationServers: ["kc", "vp"] },
            { id: "free", disabled: false, authorizationServers: null },
            { id: "unset", disabled: false },
        ]);
        await expect(
            adapter.boundAmong("t", ["bound", "old", "free", "unset"]),
        ).resolves.toEqual([
            { id: "bound", authorizationServers: ["kc"] },
            { id: "old", authorizationServers: ["kc", "vp"] },
        ]);
        expect(listForTenant).toHaveBeenCalledWith("t", [
            "bound",
            "old",
            "free",
            "unset",
        ]);
    });
});
