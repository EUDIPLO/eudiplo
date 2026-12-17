import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { ClientEntity } from "../auth/client/entities/client.entity.js";
import { TenantEntity } from "../auth/tenant/entities/tenant.entity.js";
import { freeStatusIndexes } from "../issuer/status-list/domain/free-status-indexes.js";
import { StatusListEntity } from "../issuer/status-list/entities/status-list.entity.js";
import { AddStatusListAllocationOrder1789500000000 } from "./migrations/1789500000000-AddStatusListAllocationOrder.js";

describe("AddStatusListAllocationOrder1789500000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        if (dataSource?.isInitialized) await dataSource.destroy();
        dataSource = undefined;
    });

    async function schema() {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [TenantEntity, ClientEntity, StatusListEntity],
        });
        await dataSource.initialize();
        await dataSource.synchronize();
        await dataSource
            .getRepository(TenantEntity)
            .save({ id: "t", name: "T", status: "active" });
        return dataSource;
    }

    const stacks = async (source: DataSource) =>
        (
            await source.query(
                `SELECT "id", "stack" FROM "status_list_entity" ORDER BY "id"`,
            )
        ).map((row: { id: string; stack: string }) => [
            row.id,
            JSON.parse(row.stack),
        ]);

    /** The schema of the release before: `stack` is the free indexes. */
    const before = (queryRunner: ReturnType<DataSource["createQueryRunner"]>) =>
        queryRunner.dropColumns("status_list_entity", [
            "freeCount",
            "allocationOrder",
        ]);

    test("moves the free indexes of every list and counts them", async () => {
        const source = await schema();
        const queryRunner = source.createQueryRunner();
        const migration = new AddStatusListAllocationOrder1789500000000();
        await before(queryRunner);
        for (const [id, stack] of [
            ["full", "[2,0,1]"],
            ["partly", "[1]"],
            ["used-up", "[]"],
        ]) {
            await queryRunner.query(
                `INSERT INTO "status_list_entity" ("id", "tenantId", "elements", "stack", "bits", "version") VALUES (?, 't', '[0,0,0]', ?, 1, 1)`,
                [id, stack],
            );
        }

        await migration.up(queryRunner);
        await migration.up(queryRunner);

        const lists = await source
            .getRepository(StatusListEntity)
            .find({ order: { id: "ASC" } });
        expect(
            lists.map((list) => [
                list.id,
                list.stack,
                list.allocationOrder,
                list.freeCount,
            ]),
        ).toEqual([
            ["full", [], [2, 0, 1], 3],
            ["partly", [], [1], 1],
            ["used-up", [], [], 0],
        ]);
        expect(freeStatusIndexes(lists[0] as StatusListEntity)).toEqual([
            2, 0, 1,
        ]);
        await queryRunner.release();
    });

    test("matches the schema the entity produces", async () => {
        const source = await schema();
        const drift = async () =>
            (await source.driver.createSchemaBuilder().log()).upQueries
                .map((query) => query.query)
                .sort();
        const driftAfterSynchronize = await drift();
        const queryRunner = source.createQueryRunner();
        await before(queryRunner);

        await new AddStatusListAllocationOrder1789500000000().up(queryRunner);

        expect(await drift()).toEqual(driftAfterSynchronize);
        await queryRunner.release();
    });

    test("reverting puts only the free indexes back", async () => {
        const source = await schema();
        await source.getRepository(StatusListEntity).save([
            {
                id: "handed-out",
                tenantId: "t",
                elements: [0, 0, 0],
                stack: [],
                // Index 1 was handed out by this release.
                allocationOrder: [2, 0, 1],
                freeCount: 2,
                bits: 1,
            },
            {
                // Written by an instance of the release before.
                id: "earlier-release",
                tenantId: "t",
                elements: [0, 0],
                stack: [1, 0],
                allocationOrder: null,
                freeCount: null,
                bits: 1,
            },
        ]);
        const queryRunner = source.createQueryRunner();
        const migration = new AddStatusListAllocationOrder1789500000000();

        await migration.down(queryRunner);
        await migration.down(queryRunner);

        const table = await queryRunner.getTable("status_list_entity");
        expect(table?.findColumnByName("freeCount")).toBeUndefined();
        expect(table?.findColumnByName("allocationOrder")).toBeUndefined();
        expect(await stacks(source)).toEqual([
            ["earlier-release", [1, 0]],
            ["handed-out", [2, 0]],
        ]);
        await queryRunner.release();
    });
});
