import { DataSource, type QueryRunner } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { ClientEntity } from "../auth/client/entities/client.entity.js";
import { TenantEntity } from "../auth/tenant/entities/tenant.entity.js";
import { CredentialWalletUnit } from "../issuer/status-list/entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "../issuer/status-list/entities/status-list.entity.js";
import { FollowWalletUnitIdentifierLists1789000000000 } from "./migrations/1789000000000-FollowWalletUnitIdentifierLists.js";

const TABLE = "credential_wallet_unit";
const INDEX = "IDX_credential_wallet_unit_identifier_list";

describe("FollowWalletUnitIdentifierLists1789000000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    /**
     * The table as 10.x left it, with one record, before the migration:
     * synchronize creates the current schema, which `down` takes back.
     */
    async function before(): Promise<{
        queryRunner: QueryRunner;
        migration: FollowWalletUnitIdentifierLists1789000000000;
    }> {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [
                TenantEntity,
                ClientEntity,
                StatusListEntity,
                CredentialWalletUnit,
            ],
        });
        await dataSource.initialize();
        await dataSource.synchronize();
        const queryRunner = dataSource.createQueryRunner();
        const migration = new FollowWalletUnitIdentifierLists1789000000000();
        await migration.down(queryRunner);
        await dataSource.getRepository(TenantEntity).insert({
            id: "t",
            name: "t",
            status: "active",
        });
        await dataSource.getRepository(StatusListEntity).insert({
            id: "l",
            tenantId: "t",
            credentialConfigurationId: null,
            bits: 1,
            stack: [],
            freeCount: 0,
            elements: [0],
        });
        // A record written by 10.x, in the columns of the table before the
        // migration; the entity already has the new ones.
        await queryRunner.query(
            `INSERT INTO "${TABLE}" ("tenantId", "statusListId", "index", "attestationKind", "sessionId", "credentialConfigurationId", "walletUnitStatusUri", "walletUnitStatusIdx", "walletUnitCertificates") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                "t",
                "l",
                4,
                "key",
                "s",
                "pid",
                "https://wp.example/ka",
                7,
                JSON.stringify(["leaf"]),
            ],
        );
        return { queryRunner, migration };
    }

    test("makes the status list entry optional and adds the identifier list entry idempotently, keeping records", async () => {
        const { queryRunner, migration } = await before();
        const old = await queryRunner.getTable(TABLE);
        expect(old?.findColumnByName("walletUnitStatusUri")?.isNullable).toBe(
            false,
        );
        expect(
            old?.findColumnByName("walletUnitIdentifierListUri"),
        ).toBeUndefined();

        await migration.up(queryRunner);
        await migration.up(queryRunner);

        const table = await queryRunner.getTable(TABLE);
        for (const name of [
            "walletUnitStatusUri",
            "walletUnitStatusIdx",
            "walletUnitIdentifierListUri",
            "walletUnitIdentifierListId",
        ]) {
            expect(table?.findColumnByName(name)?.isNullable).toBe(true);
        }
        expect(table?.indices.map((index) => index.name)).toContain(INDEX);
        expect(table?.primaryColumns.map((column) => column.name)).toEqual([
            "tenantId",
            "statusListId",
            "index",
            "attestationKind",
        ]);
        expect(
            await dataSource!.getRepository(CredentialWalletUnit).find(),
        ).toEqual([
            expect.objectContaining({
                index: 4,
                walletUnitStatusUri: "https://wp.example/ka",
                walletUnitStatusIdx: 7,
                walletUnitIdentifierListUri: null,
                walletUnitIdentifierListId: null,
                walletUnitCertificates: ["leaf"],
            }),
        ]);

        await queryRunner.release();
        const pending = await dataSource!.driver.createSchemaBuilder().log();
        expect(pending.upQueries.map((query) => query.query)).toEqual([]);
    });

    test("reverts, dropping the records without a status list entry", async () => {
        const { queryRunner, migration } = await before();
        await migration.up(queryRunner);
        await dataSource!.getRepository(CredentialWalletUnit).insert({
            tenantId: "t",
            statusListId: "l",
            index: 5,
            attestationKind: "key",
            sessionId: "s",
            credentialConfigurationId: "pid",
            walletUnitStatusUri: null,
            walletUnitStatusIdx: null,
            walletUnitIdentifierListUri: "https://wp.example/ids",
            walletUnitIdentifierListId: "AQI",
            walletUnitCertificates: ["leaf"],
            credentialExpiresAt: null,
        });

        await migration.down(queryRunner);
        await migration.down(queryRunner);

        const table = await queryRunner.getTable(TABLE);
        expect(table?.findColumnByName("walletUnitStatusUri")?.isNullable).toBe(
            false,
        );
        expect(
            table?.findColumnByName("walletUnitIdentifierListId"),
        ).toBeUndefined();
        expect(table?.indices.map((index) => index.name)).not.toContain(INDEX);
        expect(
            await queryRunner.query(`SELECT "index" FROM "${TABLE}"`),
        ).toEqual([{ index: 4 }]);
        await queryRunner.release();
    });
});
