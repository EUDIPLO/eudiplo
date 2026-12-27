import { describe, expect, it, vi } from "vitest";
import { TypeOrmWalletUnitSourceSettings } from "./typeorm-wallet-unit-source-settings.js";

describe("TypeOrmWalletUnitSourceSettings", () => {
    it("names the tenant's configurations that rely on the wallet attestation alone", async () => {
        const find = vi.fn().mockResolvedValue([
            { id: "wallet-only", revokeWithWalletUnit: true, config: {} },
            {
                id: "key-attested",
                revokeWithWalletUnit: true,
                config: { keyAttestationsRequired: {} },
            },
        ]);
        const settings = new TypeOrmWalletUnitSourceSettings(
            { find } as never,
            {} as never,
        );

        expect(await settings.relyingOnWalletAttestation("acme")).toEqual([
            "wallet-only",
        ]);
        expect(find).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { tenantId: "acme", revokeWithWalletUnit: true },
            }),
        );
    });

    it("reads the issuance configuration of the tenant", async () => {
        const findOneBy = vi.fn().mockResolvedValue(null);
        const settings = new TypeOrmWalletUnitSourceSettings(
            {} as never,
            { findOneBy } as never,
        );

        expect(await settings.issuanceConfig("acme")).toBeNull();
        expect(findOneBy).toHaveBeenCalledWith({ tenantId: "acme" });
    });
});
