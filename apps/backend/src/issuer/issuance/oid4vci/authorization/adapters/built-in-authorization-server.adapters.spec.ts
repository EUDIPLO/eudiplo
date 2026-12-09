import { describe, expect, it, vi } from "vitest";
import { RevocationCheckMode } from "../../../../../trust/types.js";
import type { WalletAttestationService } from "../../../../../trust/wallet-attestation.service.js";
import { WalletAttestationClientVerifier } from "./built-in-authorization-server.adapters.js";

describe("WalletAttestationClientVerifier", () => {
    const identifierList = {
        uri: "https://wp.example/wia-ids",
        id: new Uint8Array([1, 2, 3, 4]),
    };
    const verify = (
        entries:
            | {
                  idx?: number;
                  identifierList?: { uri: string; id: Uint8Array };
              }
            | undefined,
    ) =>
        new WalletAttestationClientVerifier({
            verifyWalletAttestation: vi.fn(async () =>
                entries === undefined
                    ? undefined
                    : {
                          ...(entries.idx !== undefined && {
                              statusList: {
                                  uri: "https://wp.example/wia",
                                  idx: entries.idx,
                              },
                          }),
                          ...(entries.identifierList && {
                              identifierList: entries.identifierList,
                          }),
                          certificates: ["wia-leaf"],
                      },
            ),
        } as unknown as WalletAttestationService).verify(
            "tenant-1",
            { clientAttestationJwt: "wia" },
            "https://as.example",
            false,
            [],
            RevocationCheckMode.Disabled,
        );

    it("gives the status entry of the accepted wallet attestation as the session keeps it", async () => {
        await expect(verify({ idx: 2_147_483_647 })).resolves.toEqual({
            statusUri: "https://wp.example/wia",
            statusIdx: 2_147_483_647,
            certificates: ["wia-leaf"],
        });
    });

    it("gives the identifier list entry, its id as base64url, next to the status entry", async () => {
        await expect(verify({ idx: 3, identifierList })).resolves.toEqual({
            statusUri: "https://wp.example/wia",
            statusIdx: 3,
            identifierList: {
                uri: "https://wp.example/wia-ids",
                id: "AQIDBA",
            },
            certificates: ["wia-leaf"],
        });
    });

    it("keeps the identifier list entry when the status list index cannot be recorded", async () => {
        await expect(
            verify({ idx: 2_147_483_648, identifierList }),
        ).resolves.toEqual({
            identifierList: {
                uri: "https://wp.example/wia-ids",
                id: "AQIDBA",
            },
            certificates: ["wia-leaf"],
        });
    });

    it.each([
        ["without entry", undefined],
        ["for an index that cannot be recorded", { idx: 2_147_483_648 }],
    ])("gives nothing %s", async (_case, entries) => {
        await expect(verify(entries)).resolves.toBeUndefined();
    });
});
