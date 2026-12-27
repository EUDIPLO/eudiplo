import { BadRequestException } from "@nestjs/common";
import { describe, expect, test } from "vitest";
import type { WalletAttestationSourceSettings } from "../credentials/domain/wallet-unit-revocation-policy.js";
import { WalletUnitSourceService } from "./wallet-unit-source.service.js";

const relying = { revokeWithWalletUnit: true, config: {} };
const builtIn = (settings: object = {}) => ({
    authorizationServers: [{ type: "built-in", ...settings }],
});

function setup(
    issuance: WalletAttestationSourceSettings | null,
    relyingIds: string[] = [],
) {
    return new WalletUnitSourceService({
        issuanceConfig: async () => issuance,
        relyingOnWalletAttestation: async () => relyingIds,
    });
}

describe("WalletUnitSourceService", () => {
    test.each([
        ["the built-in server", builtIn({ walletAttestationRequired: true })],
        [
            "the issuance default",
            { ...builtIn(), walletAttestationRequired: true },
        ],
    ])("accepts a wallet attestation required by %s", async (_, issuance) => {
        await expect(
            setup(issuance).assertCredentialConfigHasSource("t", relying),
        ).resolves.toBeUndefined();
    });

    test.each([
        ["no issuance configuration", null],
        ["no requirement", builtIn()],
        [
            "a built-in server that overrides the default",
            {
                ...builtIn({ walletAttestationRequired: false }),
                walletAttestationRequired: true,
            },
        ],
        [
            "a disabled built-in server",
            builtIn({ enabled: false, walletAttestationRequired: true }),
        ],
        [
            "only a chained server",
            {
                walletAttestationRequired: true,
                authorizationServers: [{ type: "chained" }],
            },
        ],
    ])(
        "refuses to rely on the wallet attestation with %s",
        async (_, issuance) => {
            await expect(
                setup(issuance).assertCredentialConfigHasSource("t", relying),
            ).rejects.toThrow(BadRequestException);
        },
    );

    test("refuses an issuance configuration that drops the requirement others rely on", async () => {
        const before = builtIn({ walletAttestationRequired: true });
        await expect(
            setup(before, ["pid"]).assertIssuanceConfigKeepsSource(
                "t",
                builtIn(),
                before,
            ),
        ).rejects.toThrow('credential configurations "pid" have');
        await expect(
            setup(before).assertIssuanceConfigKeepsSource(
                "t",
                builtIn(),
                before,
            ),
        ).resolves.toBeUndefined();
        // It did not require one before: another change is not refused.
        await expect(
            setup(builtIn(), ["pid"]).assertIssuanceConfigKeepsSource(
                "t",
                builtIn(),
                builtIn(),
            ),
        ).resolves.toBeUndefined();
    });
});
