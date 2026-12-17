import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { beforeAll, describe, expect, test } from "vitest";
import { ClientEntity } from "../../src/auth/client/entities/client.entity.js";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { CredentialWalletUnit } from "../../src/issuer/status-list/entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "../../src/issuer/status-list/entities/status-list.entity.js";
import { StatusMapping } from "../../src/issuer/status-list/entities/status-mapping.entity.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { SessionLogEntry } from "../../src/session/entities/session-log-entry.entity.js";
import { keysetRows } from "../../src/tenant-export/keyset-rows.js";

/** Entities the contract needs; runners create their tables. */
export const TENANT_EXPORT_CONTRACT_ENTITIES = [
    TenantEntity,
    ClientEntity,
    Session,
    SessionLogEntry,
    StatusListEntity,
    StatusMapping,
    CredentialWalletUnit,
];

/** More rows than one batch (200). */
const ROWS = 450;

async function all<T>(batches: AsyncIterable<T[]>): Promise<T[]> {
    const rows: T[] = [];
    for await (const batch of batches) rows.push(...batch);
    return rows;
}

/**
 * The keyset paging of the tenant export against a real database: every row
 * of the tenant once, in key order, past several batches, for a uuid key, a
 * join and composite keys. Runs on SQLite in the unit tests and on
 * PostgreSQL in the E2E tests, where uuid and camelCase columns behave
 * differently.
 */
export function tenantExportContract(getDb: () => DataSource): void {
    let db: DataSource;

    beforeAll(async () => {
        db = getDb();
        const repository = <T extends object>(entity: new () => T) =>
            db.getRepository(entity);
        for (const tenantId of ["t1", "t2"]) {
            await repository(TenantEntity).save({
                id: tenantId,
                name: tenantId,
            } as TenantEntity);
        }
        const sessions = Array.from({ length: ROWS }, () => ({
            id: randomUUID(),
            tenantId: "t1",
        }));
        await repository(Session).save(
            [...sessions, { id: randomUUID(), tenantId: "t2" }] as Session[],
            { chunk: 100 },
        );
        await repository(SessionLogEntry).save(
            sessions.map((session) => ({
                sessionId: session.id,
                level: "info",
                message: "m",
            })) as SessionLogEntry[],
            { chunk: 100 },
        );
        for (const [tenantId, id] of [
            ["t1", "a"],
            ["t1", "b"],
            ["t2", "a"],
        ]) {
            await repository(StatusListEntity).save({
                id,
                tenantId,
                elements: [],
                stack: [],
                allocationOrder: [],
                freeCount: 0,
                bits: 1,
            } as unknown as StatusListEntity);
        }
        const entry = (i: number) => ({
            tenantId: "t1",
            statusListId: i % 2 === 0 ? "a" : "b",
            index: Math.floor(i / 2),
            sessionId: sessions[i].id,
            credentialConfigurationId: "pid",
        });
        await repository(StatusMapping).save(
            [
                ...Array.from({ length: ROWS }, (_, i) => ({
                    ...entry(i),
                    list: "uri",
                })),
                { ...entry(0), tenantId: "t2", list: "uri" },
            ] as StatusMapping[],
            { chunk: 100 },
        );
        await repository(CredentialWalletUnit).save(
            Array.from({ length: ROWS }, (_, i) => ({
                ...entry(Math.floor(i / 2) * 2),
                attestationKind: i % 2 === 0 ? "wallet" : "key",
                walletUnitStatusUri: "uri",
                walletUnitStatusIdx: i,
                walletUnitCertificates: [],
            })) as CredentialWalletUnit[],
            { chunk: 100 },
        );
    });

    describe("keysetRows", () => {
        test("reads every session of the tenant once, by id", async () => {
            const rows = await all(
                keysetRows("t1", {
                    repository: db.getRepository(Session),
                    keys: ["id"],
                    select: ["tenantId"],
                }),
            );
            expect(rows).toHaveLength(ROWS);
            expect(rows.every((row) => row.tenantId === "t1")).toBe(true);
            const ids = rows.map((row) => row.id);
            expect(new Set(ids).size).toBe(ROWS);
        });

        test("reads the log entries of the tenant's sessions through a join", async () => {
            const rows = await all(
                keysetRows("t1", {
                    repository: db.getRepository(SessionLogEntry),
                    keys: ["id"],
                    scope: (query, tenantId) =>
                        query
                            .innerJoin(Session, "s", "s.id = t.sessionId")
                            .where("s.tenantId = :tenantId", { tenantId }),
                }),
            );
            expect(rows).toHaveLength(ROWS);
            expect(new Set(rows.map((row) => row.id)).size).toBe(ROWS);
        });

        test("pages status entries by list and numeric index", async () => {
            const rows = await all(
                keysetRows("t1", {
                    repository: db.getRepository(StatusMapping),
                    keys: ["statusListId", "index"],
                }),
            );
            expect(
                rows.map((row) => `${row.statusListId}/${row.index}`),
            ).toEqual([
                ...Array.from({ length: ROWS / 2 }, (_, i) => `a/${i}`),
                ...Array.from({ length: ROWS / 2 }, (_, i) => `b/${i}`),
            ]);
        });

        test("pages wallet units by three keys", async () => {
            const rows = await all(
                keysetRows("t1", {
                    repository: db.getRepository(CredentialWalletUnit),
                    keys: ["statusListId", "index", "attestationKind"],
                }),
            );
            expect(rows).toHaveLength(ROWS);
            expect(
                new Set(
                    rows.map(
                        (row) =>
                            `${row.statusListId}/${row.index}/${row.attestationKind}`,
                    ),
                ).size,
            ).toBe(ROWS);
        });
    });
}
