import { describe, expect, it, vi } from "vitest";
import { RepositoryDisabledCredentialConfigurations } from "./repository-disabled-credential-configurations.js";

describe("RepositoryDisabledCredentialConfigurations", () => {
    it("returns the disabled ones among the IDs", async () => {
        const listForTenant = vi.fn().mockResolvedValue([
            { id: "pid", disabled: true },
            { id: "mdl", disabled: false },
        ]);
        const adapter = new RepositoryDisabledCredentialConfigurations({
            listForTenant,
        });
        await expect(
            adapter.disabledAmong("t", ["pid", "mdl", "pid"]),
        ).resolves.toEqual(["pid"]);
        expect(listForTenant).toHaveBeenCalledWith("t", ["pid", "mdl"]);
    });

    it("looks nothing up without IDs", async () => {
        const listForTenant = vi.fn();
        const adapter = new RepositoryDisabledCredentialConfigurations({
            listForTenant,
        });
        await expect(adapter.disabledAmong("t", [])).resolves.toEqual([]);
        expect(listForTenant).not.toHaveBeenCalled();
    });
});
