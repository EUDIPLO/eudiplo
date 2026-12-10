import { describe, expect, it, vi } from "vitest";
import { RepositoryUnknownCredentialConfigurations } from "./repository-unknown-credential-configurations.js";

describe("RepositoryUnknownCredentialConfigurations", () => {
    it("returns the IDs the tenant has no enabled configuration for", async () => {
        const listForTenant = vi.fn().mockResolvedValue([
            { id: "pid", disabled: false },
            { id: "mdl", disabled: true },
        ]);
        const adapter = new RepositoryUnknownCredentialConfigurations({
            listForTenant,
        });
        await expect(
            adapter.unknownAmong("t", ["pid", "nope", "mdl", "pid"]),
        ).resolves.toEqual(["nope", "mdl"]);
        expect(listForTenant).toHaveBeenCalledWith("t", ["pid", "nope", "mdl"]);
    });

    it("looks nothing up without IDs", async () => {
        const listForTenant = vi.fn();
        const adapter = new RepositoryUnknownCredentialConfigurations({
            listForTenant,
        });
        await expect(adapter.unknownAmong("t", [])).resolves.toEqual([]);
        expect(listForTenant).not.toHaveBeenCalled();
    });
});
