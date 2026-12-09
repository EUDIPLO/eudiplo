import { describe, expect, it } from "vitest";
import { walletUnitReference } from "./wallet-unit-reference.js";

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
