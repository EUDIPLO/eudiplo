import { describe, expect, test } from "vitest";
import { importedWithoutWalletUnitSource } from "./wallet-unit-source-plan.js";

const relying = { revokeWithWalletUnit: true, config: {} };
const attested = {
    revokeWithWalletUnit: true,
    config: { keyAttestationsRequired: {} },
};
const requiring = {
    authorizationServers: [
        { type: "built-in", walletAttestationRequired: true },
    ],
};
const optional = { authorizationServers: [{ type: "built-in" }] };
const nothing = {
    credentialConfigs: new Map(),
    deletedCredentialConfigs: new Set<string>(),
    issuanceDeleted: false,
};

describe("importedWithoutWalletUnitSource", () => {
    test("names imported configurations without a required attestation", () => {
        const change = {
            ...nothing,
            credentialConfigs: new Map([
                ["pid", relying],
                ["attested", attested],
            ]),
        };
        expect(
            importedWithoutWalletUnitSource(
                { credentialConfigs: new Map(), issuance: optional },
                change,
            ),
        ).toEqual(["pid"]);
        // The issuance configuration of the same import counts.
        expect(
            importedWithoutWalletUnitSource(
                { credentialConfigs: new Map(), issuance: optional },
                { ...change, issuance: requiring },
            ),
        ).toEqual([]);
    });

    test("names stored configurations when the issuance configuration changes or is deleted", () => {
        const stored = {
            credentialConfigs: new Map([["pid", relying]]),
            issuance: requiring,
        };
        expect(
            importedWithoutWalletUnitSource(stored, {
                ...nothing,
                issuance: optional,
            }),
        ).toEqual(["pid"]);
        expect(
            importedWithoutWalletUnitSource(stored, {
                ...nothing,
                issuanceDeleted: true,
            }),
        ).toEqual(["pid"]);
        expect(
            importedWithoutWalletUnitSource(stored, {
                ...nothing,
                issuance: optional,
                deletedCredentialConfigs: new Set(["pid"]),
            }),
        ).toEqual([]);
    });

    test("leaves out stored configurations the import does not touch", () => {
        expect(
            importedWithoutWalletUnitSource(
                {
                    credentialConfigs: new Map([["pid", relying]]),
                    issuance: optional,
                },
                {
                    ...nothing,
                    credentialConfigs: new Map([["other", attested]]),
                },
            ),
        ).toEqual([]);
    });

    test("keeps the stored value of a field the document leaves out", () => {
        expect(
            importedWithoutWalletUnitSource(
                {
                    credentialConfigs: new Map([["pid", attested]]),
                    issuance: optional,
                },
                {
                    ...nothing,
                    credentialConfigs: new Map([["pid", { config: {} }]]),
                },
            ),
        ).toEqual(["pid"]);
    });
});
