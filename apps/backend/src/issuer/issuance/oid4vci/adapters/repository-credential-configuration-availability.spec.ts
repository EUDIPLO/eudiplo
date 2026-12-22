import { describe, expect, it, vi } from "vitest";
import { RepositoryCredentialConfigurationAvailability } from "./repository-credential-configuration-availability.js";

describe("RepositoryCredentialConfigurationAvailability", () => {
    const adapterWith = (
        configurations: {
            id: string;
            disabled: boolean;
            config?: { scope?: string };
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

    it("looks nothing up without IDs", async () => {
        const { adapter, listForTenant } = adapterWith([]);
        await expect(adapter.disabledAmong("t", [])).resolves.toEqual([]);
        await expect(adapter.unknownAmong("t", [])).resolves.toEqual([]);
        expect(listForTenant).not.toHaveBeenCalled();
    });
});
