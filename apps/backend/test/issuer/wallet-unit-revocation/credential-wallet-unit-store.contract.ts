import type { DataSource } from "typeorm";
import { beforeEach, describe, expect, it } from "vitest";
import { ClientEntity } from "../../../src/auth/client/entities/client.entity.js";
import { TenantEntity } from "../../../src/auth/tenant/entities/tenant.entity.js";
import { CredentialWalletUnit } from "../../../src/issuer/status-list/entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "../../../src/issuer/status-list/entities/status-list.entity.js";
import { TypeOrmCredentialWalletUnitStore } from "../../../src/issuer/wallet-unit-revocation/adapters/typeorm-credential-wallet-unit-store.js";
import type {
    WalletUnitListMechanism,
    WalletUnitRecordKey,
} from "../../../src/issuer/wallet-unit-revocation/ports/wallet-unit-revocation.ports.js";

export const credentialWalletUnitEntities = [
    ClientEntity,
    TenantEntity,
    StatusListEntity,
    CredentialWalletUnit,
];

const TENANT = "tenant-1";
const OTHER_TENANT = "tenant-2";
const STATUS_URI = "https://wp.example/wua-status";
const ID_LIST = { uri: "https://wp.example/wua-ids", id: "AQIDBA" };
const NOW = new Date("2026-11-09T12:00:00Z");

interface Row {
    tenantId?: string;
    statusListId?: string;
    index: number;
    attestationKind?: "key" | "wallet";
    statusList?: boolean;
    identifierList?: boolean;
    expiresAt?: Date | null;
}

/**
 * The queries of the wallet unit store, against real SQLite and PostgreSQL:
 * the list column is chosen per mechanism, and a record without an entry of
 * a mechanism is never among that mechanism's records.
 */
export function credentialWalletUnitStoreContract(
    getDataSource: () => DataSource,
) {
    describe("credential wallet unit store contract", () => {
        let store: TypeOrmCredentialWalletUnitStore;

        beforeEach(async () => {
            const db = getDataSource();
            // Child tables first: PostgreSQL cannot truncate a referenced
            // table.
            for (const entity of [
                CredentialWalletUnit,
                StatusListEntity,
                ClientEntity,
                TenantEntity,
            ])
                await db.createQueryBuilder().delete().from(entity).execute();
            for (const id of [TENANT, OTHER_TENANT]) {
                await db
                    .getRepository(TenantEntity)
                    .save({ id, name: id, status: "active" });
                await db.getRepository(StatusListEntity).save({
                    id: "list-1",
                    tenantId: id,
                    credentialConfigurationId: null,
                    bits: 1,
                    stack: [],
                    allocationOrder: [],
                    freeCount: 0,
                    elements: [0, 0, 0, 0, 0, 0, 0, 0],
                });
            }
            await db.getRepository(StatusListEntity).save({
                id: "list-2",
                tenantId: TENANT,
                credentialConfigurationId: null,
                bits: 1,
                stack: [],
                allocationOrder: [],
                freeCount: 0,
                elements: [0, 0, 0, 0, 0, 0, 0, 0],
            });
            store = new TypeOrmCredentialWalletUnitStore(
                db.getRepository(CredentialWalletUnit),
            );
        });

        const insert = (...rows: Row[]) =>
            getDataSource()
                .getRepository(CredentialWalletUnit)
                .insert(
                    rows.map((row) => ({
                        tenantId: row.tenantId ?? TENANT,
                        statusListId: row.statusListId ?? "list-1",
                        index: row.index,
                        attestationKind: row.attestationKind ?? "key",
                        sessionId: "session-1",
                        credentialConfigurationId: "pid",
                        walletUnitStatusUri:
                            row.statusList === false ? null : STATUS_URI,
                        walletUnitStatusIdx:
                            row.statusList === false ? null : row.index,
                        walletUnitIdentifierListUri: row.identifierList
                            ? ID_LIST.uri
                            : null,
                        walletUnitIdentifierListId: row.identifierList
                            ? ID_LIST.id
                            : null,
                        walletUnitCertificates: ["leaf"],
                        credentialExpiresAt: row.expiresAt ?? null,
                    })),
                );
        const found = (
            mechanism: WalletUnitListMechanism,
            uri: string,
            page: { after?: WalletUnitRecordKey; limit: number } = {
                limit: 10,
            },
            tenantId = TENANT,
        ) => store.findByList({ tenantId, mechanism, uri }, NOW, page);
        const records = () =>
            getDataSource().getRepository(CredentialWalletUnit).find();

        it("lists each list once per mechanism and tenant", async () => {
            await insert(
                { index: 0 },
                { index: 1, identifierList: true },
                { index: 2, statusList: false, identifierList: true },
                {
                    index: 3,
                    tenantId: OTHER_TENANT,
                    statusList: false,
                    identifierList: true,
                },
            );

            const lists = await store.listLists(NOW);
            expect(
                lists.sort((a, b) =>
                    `${a.tenantId}${a.mechanism}`.localeCompare(
                        `${b.tenantId}${b.mechanism}`,
                    ),
                ),
            ).toEqual([
                {
                    tenantId: TENANT,
                    mechanism: "identifierList",
                    uri: ID_LIST.uri,
                },
                {
                    tenantId: TENANT,
                    mechanism: "statusList",
                    uri: STATUS_URI,
                },
                // The same list of another tenant is read for that tenant.
                {
                    tenantId: OTHER_TENANT,
                    mechanism: "identifierList",
                    uri: ID_LIST.uri,
                },
            ]);
        });

        it("finds a record by the list of each mechanism it names, with its entries", async () => {
            await insert(
                { index: 0 },
                { index: 1, identifierList: true },
                { index: 2, statusList: false, identifierList: true },
            );

            expect(
                (await found("statusList", STATUS_URI)).map((record) => [
                    record.index,
                    record.walletUnit,
                ]),
            ).toEqual([
                [
                    0,
                    {
                        statusUri: STATUS_URI,
                        statusIdx: 0,
                        certificates: ["leaf"],
                    },
                ],
                [
                    1,
                    {
                        statusUri: STATUS_URI,
                        statusIdx: 1,
                        identifierList: ID_LIST,
                        certificates: ["leaf"],
                    },
                ],
            ]);
            expect(
                (await found("identifierList", ID_LIST.uri)).map((record) => [
                    record.index,
                    record.walletUnit,
                ]),
            ).toEqual([
                [
                    1,
                    {
                        statusUri: STATUS_URI,
                        statusIdx: 1,
                        identifierList: ID_LIST,
                        certificates: ["leaf"],
                    },
                ],
                [2, { identifierList: ID_LIST, certificates: ["leaf"] }],
            ]);
            // The URI of one mechanism does not match the other's column.
            expect(await found("identifierList", STATUS_URI)).toEqual([]);
            // Another tenant's records with the same list are not found.
            expect(
                await found(
                    "identifierList",
                    ID_LIST.uri,
                    { limit: 10 },
                    OTHER_TENANT,
                ),
            ).toEqual([]);
        });

        it("pages through the records in order of status list, index and attestation", async () => {
            await insert(
                { index: 2, identifierList: true },
                { index: 0, identifierList: true },
                { statusListId: "list-2", index: 0, identifierList: true },
                { index: 1, attestationKind: "wallet", identifierList: true },
                { index: 1, attestationKind: "key", identifierList: true },
            );
            const seen: string[] = [];
            let after: WalletUnitRecordKey | undefined;
            for (let i = 0; i < 10; i++) {
                const [record] = await found("identifierList", ID_LIST.uri, {
                    after,
                    limit: 1,
                });
                if (!record) break;
                seen.push(
                    `${record.statusListId}:${record.index}:${record.attestationKind}`,
                );
                after = record;
            }

            expect(seen).toEqual([
                "list-1:0:key",
                "list-1:1:key",
                "list-1:1:wallet",
                "list-1:2:key",
                "list-2:0:key",
            ]);
        });

        it("pages through the records of one entry that follow two attestations", async () => {
            await insert(
                { index: 0, attestationKind: "key", identifierList: true },
                { index: 0, attestationKind: "wallet", identifierList: true },
            );
            const page = (after?: WalletUnitRecordKey) =>
                found("identifierList", ID_LIST.uri, { after, limit: 1 }).then(
                    (page) => page.map((record) => record.attestationKind),
                );

            expect(await page()).toEqual(["key"]);
            expect(
                await page({
                    statusListId: "list-1",
                    index: 0,
                    attestationKind: "key",
                }),
            ).toEqual(["wallet"]);
            expect(
                await page({
                    statusListId: "list-1",
                    index: 0,
                    attestationKind: "wallet",
                }),
            ).toEqual([]);
        });

        it("leaves out records of expired credentials and deletes them", async () => {
            await insert(
                { index: 0, statusList: false, identifierList: true },
                {
                    index: 1,
                    statusList: false,
                    identifierList: true,
                    expiresAt: new Date("2026-11-10T00:00:00Z"),
                },
                {
                    index: 2,
                    identifierList: true,
                    expiresAt: new Date("2026-11-09T11:00:00Z"),
                },
            );

            // Only the expired record names a status list.
            expect(await store.listLists(NOW)).toEqual([
                {
                    tenantId: TENANT,
                    mechanism: "identifierList",
                    uri: ID_LIST.uri,
                },
            ]);
            expect(
                (await found("identifierList", ID_LIST.uri)).map(
                    (record) => record.index,
                ),
            ).toEqual([0, 1]);

            await store.deleteExpired(NOW);
            expect(
                (await records()).map((record) => record.index).sort(),
            ).toEqual([0, 1]);
        });

        it("deletes every record of the given entries of the tenant, and nothing else", async () => {
            await insert(
                { index: 0, attestationKind: "key" },
                {
                    index: 0,
                    attestationKind: "wallet",
                    statusList: false,
                    identifierList: true,
                },
                { index: 1 },
                { index: 2, statusList: false, identifierList: true },
                { index: 0, tenantId: OTHER_TENANT },
            );

            await store.delete(TENANT, [
                { statusListId: "list-1", index: 0 },
                { statusListId: "list-1", index: 2 },
            ]);

            expect(
                (await records())
                    .map((r) => `${r.tenantId}:${r.index}:${r.attestationKind}`)
                    .sort(),
            ).toEqual(["tenant-1:1:key", "tenant-2:0:key"]);
        });
    });
}
