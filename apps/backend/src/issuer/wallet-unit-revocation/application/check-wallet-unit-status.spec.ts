import { describe, expect, it, vi } from "vitest";
import type {
    CredentialBoundToWalletUnit,
    CredentialStatusEntry,
    WalletUnitList,
    WalletUnitRecordKey,
} from "../ports/wallet-unit-revocation.ports.js";
import { CheckWalletUnitStatus } from "./check-wallet-unit-status.js";

const TENANT = "tenant-1";
const URI = "https://wp.example/wua-status";
const ID_URI = "https://wp.example/wua-ids";
const STATUS_LIST: WalletUnitList = {
    tenantId: TENANT,
    mechanism: "statusList",
    uri: URI,
};
const IDENTIFIER_LIST: WalletUnitList = {
    tenantId: TENANT,
    mechanism: "identifierList",
    uri: ID_URI,
};
const NOW = new Date("2026-11-09T12:00:00Z");
const LIST_URI =
    "https://issuer.example/issuers/tenant-1/status-management/status-list/list-1";

function record(
    index: number,
    overrides: Partial<CredentialBoundToWalletUnit> = {},
    walletUnitIdx = 7,
    certificates = ["leaf"],
): CredentialBoundToWalletUnit {
    return {
        tenantId: TENANT,
        statusListId: "list-1",
        index,
        attestationKind: "key",
        sessionId: "session-1",
        credentialConfigurationId: "pid",
        walletUnit: { statusUri: URI, statusIdx: walletUnitIdx, certificates },
        ...overrides,
    };
}

/** A record of an attestation that names only an identifier list entry. */
function identifierListRecord(
    index: number,
    id: string,
    overrides: Partial<CredentialBoundToWalletUnit> = {},
): CredentialBoundToWalletUnit {
    return record(index, {
        walletUnit: {
            identifierList: { uri: ID_URI, id },
            certificates: ["leaf"],
        },
        ...overrides,
    });
}

/** Whether a record names `list`. */
const names = (list: WalletUnitList, r: CredentialBoundToWalletUnit) =>
    list.mechanism === "statusList"
        ? r.walletUnit.statusUri === list.uri
        : r.walletUnit.identifierList?.uri === list.uri;

const key = (entry: WalletUnitRecordKey) =>
    `${entry.statusListId}:${String(entry.index).padStart(6, "0")}:${entry.attestationKind}`;
const valueKey = (entry: CredentialStatusEntry) =>
    `${entry.statusListId}:${entry.index}`;

function setup(options: {
    records: CredentialBoundToWalletUnit[];
    walletUnitStatus?: Record<number, number>;
    /** The identifiers the identifier list holds. */
    listedIds?: string[];
    readError?: Error;
    currentValues?: Map<string, number>;
    disabledConfigurations?: string[];
    alreadyRevoked?: string[];
    pageSize?: number;
}) {
    const sorted = [...options.records].sort((a, b) =>
        key(a) < key(b) ? -1 : 1,
    );
    // Deleting an entry ends every record of it, as the database does.
    const deleted = new Set<string>();
    const store = {
        deleteExpired: vi.fn(async () => undefined),
        listLists: vi.fn(async () =>
            [STATUS_LIST, IDENTIFIER_LIST].filter((list) =>
                sorted.some((r) => names(list, r)),
            ),
        ),
        findByList: vi.fn(
            async (
                list: WalletUnitList,
                _now: Date,
                page: { after?: WalletUnitRecordKey; limit: number },
            ) => {
                const named = sorted.filter(
                    (r) => names(list, r) && !deleted.has(valueKey(r)),
                );
                const start = page.after
                    ? named.findIndex((r) => key(r) > key(page.after!))
                    : 0;
                return start < 0 ? [] : named.slice(start, start + page.limit);
            },
        ),
        delete: vi.fn(
            async (
                _tenant: string,
                entries: readonly CredentialStatusEntry[],
            ) => {
                for (const entry of entries) deleted.add(valueKey(entry));
            },
        ),
    };
    const reader = {
        read: vi.fn(
            async (
                _tenant: string,
                _uri: string,
                _certificates: string[],
                indexes: number[],
            ) => {
                if (options.readError) throw options.readError;
                return new Map(
                    indexes.map((index) => [
                        index,
                        options.walletUnitStatus?.[index] ?? 0,
                    ]),
                );
            },
        ),
        readIdentifierList: vi.fn(
            async (
                _tenant: string,
                _uri: string,
                _certificates: string[],
                ids: string[],
            ) => {
                if (options.readError) throw options.readError;
                return new Set(
                    ids.filter((id) => options.listedIds?.includes(id)),
                );
            },
        ),
    };
    const credentials = {
        currentValues: vi.fn(
            async (
                _tenant: string,
                entries: readonly CredentialStatusEntry[],
            ) =>
                options.currentValues ??
                new Map(entries.map((entry) => [valueKey(entry), 0])),
        ),
        revoke: vi.fn(
            async (
                _tenant: string,
                entries: readonly CredentialStatusEntry[],
            ) =>
                entries
                    .filter(
                        (entry) =>
                            !options.alreadyRevoked?.includes(valueKey(entry)),
                    )
                    .map(({ statusListId, index }) => ({
                        statusListId,
                        index,
                    })),
        ),
        uri: (tenantId: string, listId: string) =>
            `https://issuer.example/issuers/${tenantId}/status-management/status-list/${listId}`,
    };
    const settings = {
        walletProviderTrustLists: vi.fn(
            async (_tenant: string, kind: "key" | "wallet") => [
                { trustListId: `${kind}-providers`, url: "" },
            ],
        ),
        revokesWithWalletUnit: vi.fn(
            async (_tenant: string, id: string) =>
                !options.disabledConfigurations?.includes(id),
        ),
    };
    const notifier = { credentialsRevoked: vi.fn(async () => undefined) };
    const log = { info: vi.fn(), warn: vi.fn() };
    const check = new CheckWalletUnitStatus(
        store,
        reader,
        credentials,
        settings,
        notifier,
        log,
        () => NOW,
        options.pageSize,
    );
    return { check, store, reader, credentials, notifier, log };
}

describe("CheckWalletUnitStatus", () => {
    it("reads each kind of attestation against its own trust lists", async () => {
        const { check, reader } = setup({
            records: [
                record(0),
                record(1, { attestationKind: "wallet" }),
                identifierListRecord(2, "a"),
                identifierListRecord(3, "b", { attestationKind: "wallet" }),
            ],
        });

        await check.execute();

        const lists = (calls: unknown[][]) =>
            calls
                .map((call) => call[4])
                .sort((a, b) =>
                    JSON.stringify(a) < JSON.stringify(b) ? -1 : 1,
                );
        const expected = [
            [{ trustListId: "key-providers", url: "" }],
            [{ trustListId: "wallet-providers", url: "" }],
        ];
        expect(lists(reader.read.mock.calls)).toEqual(expected);
        expect(lists(reader.readIdentifierList.mock.calls)).toEqual(expected);
    });

    it("revokes the credentials of a revoked wallet unit, stops checking them and tells each session", async () => {
        const records = [
            record(0),
            record(1),
            record(2, { sessionId: "session-2" }),
        ];
        const { check, store, credentials, notifier } = setup({
            records,
            walletUnitStatus: { 7: 1 },
        });

        await check.execute();

        expect(store.deleteExpired).toHaveBeenCalledWith(NOW);
        expect(credentials.revoke).toHaveBeenCalledWith(TENANT, records);
        expect(store.delete).toHaveBeenCalledWith(TENANT, records);
        expect(notifier.credentialsRevoked.mock.calls).toEqual([
            [
                {
                    tenantId: TENANT,
                    sessionId: "session-1",
                    credentialConfigurationId: "pid",
                    statusEntries: [
                        { uri: LIST_URI, idx: 0 },
                        { uri: LIST_URI, idx: 1 },
                    ],
                },
            ],
            [
                {
                    tenantId: TENANT,
                    sessionId: "session-2",
                    credentialConfigurationId: "pid",
                    statusEntries: [{ uri: LIST_URI, idx: 2 }],
                },
            ],
        ]);
    });

    it("revokes a credential when its wallet attestation is revoked", async () => {
        // The key attestation (7) is valid, the wallet instance (1337) is
        // revoked; both are in this list.
        const keyRecord = record(0);
        const walletRecord = record(0, { attestationKind: "wallet" }, 1337, [
            "wia-leaf",
        ]);
        const { check, credentials, notifier, reader } = setup({
            records: [keyRecord, walletRecord],
            walletUnitStatus: { 1337: 1 },
        });

        await check.execute();

        // Each attestation is read under its own certificates.
        expect(reader.read.mock.calls.map((call) => call[2])).toEqual(
            expect.arrayContaining([["leaf"], ["wia-leaf"]]),
        );
        expect(credentials.revoke).toHaveBeenCalledWith(TENANT, [walletRecord]);
        expect(notifier.credentialsRevoked).toHaveBeenCalledWith(
            expect.objectContaining({
                statusEntries: [{ uri: LIST_URI, idx: 0 }],
            }),
        );
    });

    it("revokes a credential once when both of its attestations are revoked", async () => {
        const { check, credentials, store, notifier } = setup({
            records: [
                record(0),
                record(0, { attestationKind: "wallet" }, 1337, ["wia-leaf"]),
            ],
            walletUnitStatus: { 7: 1, 1337: 1 },
        });

        await check.execute();

        expect(credentials.revoke).toHaveBeenCalledTimes(1);
        expect(credentials.revoke.mock.calls[0][1]).toHaveLength(1);
        expect(store.delete.mock.calls[0][1]).toHaveLength(1);
        expect(notifier.credentialsRevoked).toHaveBeenCalledWith(
            expect.objectContaining({
                statusEntries: [{ uri: LIST_URI, idx: 0 }],
            }),
        );
    });

    it("reads the list once per provider and revokes only revoked wallet units", async () => {
        const valid = record(0, {}, 7);
        const revoked = record(1, {}, 8);
        const otherProvider = record(2, {}, 9, ["other-leaf"]);
        const { check, reader, credentials } = setup({
            records: [valid, revoked, record(3, {}, 7), otherProvider],
            walletUnitStatus: { 8: 1 },
        });

        await check.execute();

        expect(reader.read.mock.calls).toEqual([
            [
                TENANT,
                URI,
                ["leaf"],
                [7, 8],
                [{ trustListId: "key-providers", url: "" }],
            ],
            [
                TENANT,
                URI,
                ["other-leaf"],
                [9],
                [{ trustListId: "key-providers", url: "" }],
            ],
        ]);
        expect(credentials.revoke).toHaveBeenCalledWith(TENANT, [revoked]);
    });

    it("works through the records page by page", async () => {
        const records = [0, 1, 2, 3, 4].map((index) =>
            record(index, {}, index),
        );
        const { check, store, credentials } = setup({
            records,
            walletUnitStatus: { 1: 1, 4: 1 },
            pageSize: 2,
        });

        await check.execute();

        expect(store.findByList).toHaveBeenCalledTimes(3);
        expect(store.findByList).toHaveBeenLastCalledWith(STATUS_LIST, NOW, {
            after: {
                statusListId: "list-1",
                index: 3,
                attestationKind: "key",
            },
            limit: 2,
        });
        expect(credentials.revoke.mock.calls).toEqual([
            [TENANT, [records[1]]],
            [TENANT, [records[4]]],
        ]);
    });

    it("tells the webhook only about entries this run revoked", async () => {
        const { check, notifier } = setup({
            records: [
                record(0),
                record(1),
                record(2, { sessionId: "session-2" }),
            ],
            walletUnitStatus: { 7: 1 },
            alreadyRevoked: ["list-1:1", "list-1:2"],
        });

        await check.execute();

        expect(notifier.credentialsRevoked.mock.calls).toEqual([
            [
                expect.objectContaining({
                    sessionId: "session-1",
                    statusEntries: [{ uri: LIST_URI, idx: 0 }],
                }),
            ],
        ]);
    });

    it("revokes nothing while the wallet unit is valid", async () => {
        const { check, credentials, store, notifier } = setup({
            records: [record(0)],
        });

        await check.execute();

        expect(credentials.revoke).not.toHaveBeenCalled();
        expect(store.delete).not.toHaveBeenCalled();
        expect(notifier.credentialsRevoked).not.toHaveBeenCalled();
    });

    it("revokes nothing when the status cannot be read, and tries again next time", async () => {
        const { check, credentials, store, log } = setup({
            records: [record(0)],
            readError: new Error("status list unavailable"),
        });

        await check.execute();

        expect(credentials.revoke).not.toHaveBeenCalled();
        expect(store.delete).not.toHaveBeenCalled();
        expect(log.warn).toHaveBeenCalledWith(
            expect.stringContaining("status list unavailable"),
        );
    });

    it("only logs a status other than revoked", async () => {
        const { check, credentials, log } = setup({
            records: [record(0)],
            walletUnitStatus: { 7: 2 },
        });

        await check.execute();

        expect(credentials.revoke).not.toHaveBeenCalled();
        expect(log.warn).toHaveBeenCalledWith(
            expect.stringContaining("has status 2"),
        );
    });

    it("stops checking credentials that were revoked otherwise, whose list is gone, or whose configuration no longer follows the wallet unit", async () => {
        const revokedOtherwise = record(0);
        const listGone = record(1, { statusListId: "gone" });
        const disabled = record(2, { credentialConfigurationId: "loyalty" });
        const followed = record(3);
        const { check, store, reader } = setup({
            records: [revokedOtherwise, listGone, disabled, followed],
            // "gone" is not among the current values: its list was deleted.
            currentValues: new Map([
                ["list-1:0", 1],
                ["list-1:2", 0],
                ["list-1:3", 0],
            ]),
            disabledConfigurations: ["loyalty"],
        });

        await check.execute();

        expect(store.delete).toHaveBeenCalledWith(
            TENANT,
            expect.arrayContaining([revokedOtherwise, listGone, disabled]),
        );
        expect(reader.read).toHaveBeenCalledOnce();
        expect(reader.read.mock.calls[0][3]).toEqual([7]);
    });

    describe("through identifier lists", () => {
        it("revokes a credential once its attestation's identifier is listed", async () => {
            const listed = identifierListRecord(0, "AQI");
            const unlisted = identifierListRecord(1, "AwQ");
            const { check, store, reader, credentials, notifier } = setup({
                records: [listed, unlisted],
                listedIds: ["AQI"],
            });

            await check.execute();

            expect(reader.read).not.toHaveBeenCalled();
            expect(reader.readIdentifierList).toHaveBeenCalledOnce();
            expect(reader.readIdentifierList).toHaveBeenCalledWith(
                TENANT,
                ID_URI,
                ["leaf"],
                ["AQI", "AwQ"],
                [{ trustListId: "key-providers", url: "" }],
            );
            expect(credentials.revoke).toHaveBeenCalledWith(TENANT, [listed]);
            expect(store.delete).toHaveBeenCalledWith(TENANT, [listed]);
            expect(notifier.credentialsRevoked).toHaveBeenCalledWith({
                tenantId: TENANT,
                sessionId: "session-1",
                credentialConfigurationId: "pid",
                statusEntries: [{ uri: LIST_URI, idx: 0 }],
            });
        });

        it("revokes nothing while no identifier is listed", async () => {
            const { check, credentials, store } = setup({
                records: [identifierListRecord(0, "AQI")],
            });

            await check.execute();

            expect(credentials.revoke).not.toHaveBeenCalled();
            expect(store.delete).not.toHaveBeenCalled();
        });

        it("reads the list once per provider", async () => {
            const { check, reader } = setup({
                records: [
                    identifierListRecord(0, "AQI"),
                    identifierListRecord(1, "AQI"),
                    identifierListRecord(2, "AwQ", {
                        walletUnit: {
                            identifierList: { uri: ID_URI, id: "AwQ" },
                            certificates: ["other-leaf"],
                        },
                    }),
                ],
            });

            await check.execute();

            expect(
                reader.readIdentifierList.mock.calls.map((call) => [
                    call[2],
                    call[3],
                ]),
            ).toEqual([
                [["leaf"], ["AQI"]],
                [["other-leaf"], ["AwQ"]],
            ]);
        });

        it("revokes nothing when the list cannot be read, and tries again next time", async () => {
            const { check, credentials, store, log } = setup({
                records: [identifierListRecord(0, "AQI")],
                listedIds: ["AQI"],
                readError: new Error("identifier list unavailable"),
            });

            await check.execute();

            expect(credentials.revoke).not.toHaveBeenCalled();
            expect(store.delete).not.toHaveBeenCalled();
            expect(log.warn).toHaveBeenCalledWith(
                expect.stringContaining(
                    `identifier list ${ID_URI} of tenant ${TENANT} could not be read, their credentials stay as they are: identifier list unavailable`,
                ),
            );
        });

        describe("of an attestation that names a status list too", () => {
            const both = (index: number) =>
                record(index, {
                    walletUnit: {
                        statusUri: URI,
                        statusIdx: 7,
                        identifierList: { uri: ID_URI, id: "AQI" },
                        certificates: ["leaf"],
                    },
                });

            it("revokes when only the identifier list lists it", async () => {
                const { check, reader, credentials } = setup({
                    records: [both(0)],
                    listedIds: ["AQI"],
                });

                await check.execute();

                expect(reader.read).toHaveBeenCalledOnce();
                expect(reader.readIdentifierList).toHaveBeenCalledOnce();
                expect(credentials.revoke).toHaveBeenCalledWith(TENANT, [
                    both(0),
                ]);
            });

            it("revokes when only the status list revokes it", async () => {
                const { check, reader, credentials } = setup({
                    records: [both(0)],
                    walletUnitStatus: { 7: 1 },
                });

                await check.execute();

                expect(credentials.revoke).toHaveBeenCalledWith(TENANT, [
                    both(0),
                ]);
                // Revoked and no longer followed: the identifier list is
                // not read for it.
                expect(reader.readIdentifierList).not.toHaveBeenCalled();
            });

            it("revokes once when both revoke it", async () => {
                const { check, credentials, notifier } = setup({
                    records: [both(0)],
                    walletUnitStatus: { 7: 1 },
                    listedIds: ["AQI"],
                });

                await check.execute();

                expect(credentials.revoke).toHaveBeenCalledOnce();
                expect(notifier.credentialsRevoked).toHaveBeenCalledOnce();
            });
        });
    });

    it("goes on with the next list when one cannot be checked", async () => {
        const { check, store, log } = setup({ records: [record(0)] });
        store.listLists.mockResolvedValueOnce([
            { ...STATUS_LIST, uri: "https://wp.example/broken" },
            STATUS_LIST,
        ]);
        store.findByList.mockRejectedValueOnce(new Error("db down"));

        await check.execute();

        expect(store.findByList).toHaveBeenCalledTimes(2);
        expect(log.warn).toHaveBeenCalledWith(
            expect.stringContaining("db down"),
        );
    });
});
