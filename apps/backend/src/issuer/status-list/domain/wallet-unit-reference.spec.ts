import { describe, expect, it } from "vitest";
import {
    MAX_WALLET_UNIT_STATUS_INDEX,
    statusIndexFits,
    walletUnitReference,
    withoutUnfitStatusList,
} from "./wallet-unit-reference.js";

describe("walletUnitReference", () => {
    const statusList = { uri: "https://wp.example/wua-status", idx: 7 };
    const identifierList = {
        uri: "https://wp.example/wua-ids",
        id: new Uint8Array([0xfb, 0xff, 0x01]),
    };

    it("keeps the status list entry with the certificates and maintenance end", () => {
        expect(
            walletUnitReference({ statusList, maintainedUntil: 2_000 }, [
                "leaf",
            ]),
        ).toEqual({
            statusUri: statusList.uri,
            statusIdx: 7,
            certificates: ["leaf"],
            maintainedUntil: 2_000,
        });
    });

    it("keeps the identifier as base64url without padding", () => {
        expect(walletUnitReference({ identifierList }, ["leaf"])).toEqual({
            identifierList: { uri: identifierList.uri, id: "-_8B" },
            certificates: ["leaf"],
        });
    });

    it("keeps both entries of an attestation that names both", () => {
        expect(
            walletUnitReference({ statusList, identifierList }, ["leaf"]),
        ).toEqual({
            statusUri: statusList.uri,
            statusIdx: 7,
            identifierList: { uri: identifierList.uri, id: "-_8B" },
            certificates: ["leaf"],
        });
    });

    it("gives nothing without either entry", () => {
        expect(
            walletUnitReference({ maintainedUntil: 2_000 }, ["leaf"]),
        ).toBeUndefined();
    });
});

describe("status list index that cannot be recorded", () => {
    const identifierList = {
        uri: "https://wp.example/wua-ids",
        id: new Uint8Array([1, 2]),
    };
    const at = (idx: number) => ({
        statusList: { uri: "https://wp.example/wua-status", idx },
    });

    it("fits up to the int4 maximum, and without a status list entry", () => {
        expect(statusIndexFits(at(MAX_WALLET_UNIT_STATUS_INDEX))).toBe(true);
        expect(statusIndexFits(at(MAX_WALLET_UNIT_STATUS_INDEX + 1))).toBe(
            false,
        );
        expect(statusIndexFits({ identifierList })).toBe(true);
        expect(statusIndexFits({})).toBe(true);
    });

    it("drops only the status list entry that does not fit", () => {
        expect(
            withoutUnfitStatusList({
                ...at(MAX_WALLET_UNIT_STATUS_INDEX + 1),
                identifierList,
                maintainedUntil: 2_000,
            }),
        ).toEqual({ identifierList, maintainedUntil: 2_000 });
        const fits = { ...at(MAX_WALLET_UNIT_STATUS_INDEX), identifierList };
        expect(withoutUnfitStatusList(fits)).toBe(fits);
    });
});
