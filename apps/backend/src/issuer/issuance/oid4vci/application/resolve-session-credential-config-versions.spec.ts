import { describe, expect, it, vi } from "vitest";
import { CredentialConfigurationDisabled } from "../../../configuration/credentials/domain/credential-configuration.js";
import { ResolveSessionCredentialConfigVersions } from "./resolve-session-credential-config-versions.js";

function resolver(configurations: object[]) {
    const listForTenant = vi.fn().mockResolvedValue(configurations);
    return {
        listForTenant,
        useCase: new ResolveSessionCredentialConfigVersions({
            listForTenant,
        } as never),
    };
}

describe("ResolveSessionCredentialConfigVersions", () => {
    it("returns the current version of each offered configuration once, in offer order", async () => {
        const { useCase, listForTenant } = resolver([
            { id: "mdl", version: 2 },
            { id: "pid", version: 5 },
        ]);
        await expect(
            useCase.execute("t", ["pid", "mdl", "pid", "unknown"]),
        ).resolves.toEqual([
            { credentialConfigurationId: "pid", version: 5 },
            { credentialConfigurationId: "mdl", version: 2 },
        ]);
        expect(listForTenant).toHaveBeenCalledWith("t", [
            "pid",
            "mdl",
            "unknown",
        ]);
    });

    it("refuses an offer that includes a disabled configuration, naming each", async () => {
        const { useCase } = resolver([
            { id: "pid", version: 1, disabled: true },
            { id: "mdl", version: 1, disabled: true },
            { id: "eaa", version: 1, disabled: false },
        ]);
        const error = await useCase
            .execute("t", ["pid", "mdl", "eaa"])
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(CredentialConfigurationDisabled);
        expect(
            (error as CredentialConfigurationDisabled).configurationIds,
        ).toEqual(["pid", "mdl"]);
    });
});
