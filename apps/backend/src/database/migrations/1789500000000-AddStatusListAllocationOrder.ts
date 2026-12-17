import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * `status_list_entity.allocationOrder` and `freeCount`: a list's indexes in
 * the order they are handed out, and how many at the start are still free.
 * Issuing a credential lowers the count instead of writing the whole array
 * back, which was most of the database work of an issuance.
 *
 * Until now `stack` held exactly the free indexes. They move to
 * `allocationOrder`, and `stack` is left empty: an instance of the release
 * before that still runs during a rolling update then finds no free index
 * and creates a list of its own, instead of taking an index this release
 * handed out. `down` moves the free indexes back.
 */
export class AddStatusListAllocationOrder1789500000000
    implements MigrationInterface
{
    name = "AddStatusListAllocationOrder1789500000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("status_list_entity");
        if (!table) {
            console.log(
                "[Migration] status_list_entity table not found — skipping allocationOrder.",
            );
            return;
        }
        if (table.findColumnByName("freeCount")) return;
        await queryRunner.addColumns("status_list_entity", [
            new TableColumn({
                name: "allocationOrder",
                type: "json",
                isNullable: true,
            }),
            new TableColumn({
                name: "freeCount",
                // As both databases report the entity's `int` column.
                type: "integer",
                isNullable: true,
            }),
        ]);
        // `json_array_length` exists under this name on PostgreSQL (json)
        // and SQLite (text). The right-hand sides read the stored row.
        await queryRunner.query(
            `UPDATE "status_list_entity" SET "allocationOrder" = "stack", "freeCount" = json_array_length("stack"), "stack" = '[]'`,
        );
        console.log(
            "[Migration] Moved the free indexes of status_list_entity to allocationOrder.",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("status_list_entity");
        if (!table?.findColumnByName("freeCount")) return;
        const isPostgres = queryRunner.connection.options.type === "postgres";
        // Lists without a count were written by the release before and
        // still have their free indexes in `stack`.
        const lists: {
            id: string;
            tenantId: string;
            allocationOrder: unknown;
            freeCount: number;
        }[] = await queryRunner.query(
            `SELECT "id", "tenantId", "allocationOrder", "freeCount" FROM "status_list_entity" WHERE "freeCount" IS NOT NULL`,
        );
        for (const list of lists) {
            const order: number[] =
                typeof list.allocationOrder === "string"
                    ? JSON.parse(list.allocationOrder)
                    : ((list.allocationOrder as number[] | null) ?? []);
            await queryRunner.query(
                `UPDATE "status_list_entity" SET "stack" = ${isPostgres ? "$1" : "?"} WHERE "id" = ${isPostgres ? "$2" : "?"} AND "tenantId" = ${isPostgres ? "$3" : "?"}`,
                [
                    JSON.stringify(order.slice(0, list.freeCount)),
                    list.id,
                    list.tenantId,
                ],
            );
        }
        await queryRunner.dropColumns("status_list_entity", [
            "freeCount",
            "allocationOrder",
        ]);
    }
}
