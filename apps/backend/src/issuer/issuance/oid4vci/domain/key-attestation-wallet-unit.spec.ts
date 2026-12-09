import { describe, expect, it } from "vitest";
import { MAX_WALLET_UNIT_STATUS_INDEX } from "../../../status-list/domain/wallet-unit-reference.js";
import { InvalidCredentialProof } from "./credential-proof-errors.js";
import { keyAttestationWalletUnit } from "./key-attestation-wallet-unit.js";

describe("keyAttestationWalletUnit", () => {
    const statusList = { uri: "https://wp.example/wua", idx: 7 };
    const identifierList = {
        uri: "https://wp.example/wua-ids",
        id: new Uint8Array([1, 2, 3, 4]),
    };
    const certificates = ["wua-leaf"];

    it("refuses a status list index that cannot be recorded", () => {
        const call = () =>
            keyAttestationWalletUnit(
                {
                    statusList: {
                        ...statusList,
                        idx: MAX_WALLET_UNIT_STATUS_INDEX + 1,
                    },
                },
                certificates,
            );
        expect(call).toThrow(InvalidCredentialProof);
        expect(call).toThrow("Key attestation status list index is too large");
    });

    it("refuses that index also when the attestation names an identifier list", () => {
        expect(() =>
            keyAttestationWalletUnit(
                {
                    statusList: {
                        ...statusList,
                        idx: MAX_WALLET_UNIT_STATUS_INDEX + 1,
                    },
                    identifierList,
                },
                certificates,
            ),
        ).toThrow("Key attestation status list index is too large");
    });

    it("accepts the largest index that can be recorded", () => {
        expect(
            keyAttestationWalletUnit(
                {
                    statusList: {
                        ...statusList,
                        idx: MAX_WALLET_UNIT_STATUS_INDEX,
                    },
                },
                certificates,
            ),
        ).toEqual({
            statusUri: statusList.uri,
            statusIdx: MAX_WALLET_UNIT_STATUS_INDEX,
            certificates,
        });
    });

    it("keeps an attestation that names only an identifier list", () => {
        expect(
            keyAttestationWalletUnit(
                { identifierList, maintainedUntil: 1_900_000_000 },
                certificates,
            ),
        ).toEqual({
            identifierList: { uri: identifierList.uri, id: "AQIDBA" },
            certificates,
            maintainedUntil: 1_900_000_000,
        });
    });

    it("returns nothing when the attestation names no entry", () => {
        expect(keyAttestationWalletUnit({}, certificates)).toBeUndefined();
    });
});
