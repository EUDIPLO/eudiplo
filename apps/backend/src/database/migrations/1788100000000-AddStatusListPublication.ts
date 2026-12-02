import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * External publication of status list tokens (issue #1765, item 6):
 *
 * - `status_list_entity`: the list's URIs when it is served from the target
 *   (`uri`, `cwtUri`; null: EUDIPLO's endpoint), and the state of the push
 *   of its current tokens.
 *
 * All additions are additive. Existing lists keep EUDIPLO's URI. The
 * tenant's target is added by AddTenantStatusListPublication1788100000001,
 * apart from this one: dropping a tenant column on SQLite rebuilds the
 * tenant table, whose cascade would delete the status lists.
 */
export class AddStatusListPublication1788100000000
    implements MigrationInterface
{
    name = "AddStatusListPublication1788100000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const isPostgres = queryRunner.connection.options.type === "postgres";
        const timestamp = isPostgres ? "timestamp" : "datetime";

        const lists = await queryRunner.getTable("status_list_entity");
        if (!lists) return;
        const columns: TableColumn[] = [
            new TableColumn({ name: "uri", type: "varchar", isNullable: true }),
            new TableColumn({
                name: "cwtUri",
                type: "varchar",
                isNullable: true,
            }),
            new TableColumn({
                name: "publicationPending",
                type: "boolean",
                default: isPostgres ? true : 1,
            }),
            new TableColumn({
                name: "publishedTarget",
                type: "varchar",
                isNullable: true,
            }),
            new TableColumn({
                name: "publishedAt",
                type: timestamp,
                isNullable: true,
            }),
            new TableColumn({
                name: "publicationAttempts",
                type: "int",
                default: 0,
            }),
            new TableColumn({
                name: "publicationRetryAt",
                type: timestamp,
                isNullable: true,
            }),
            new TableColumn({
                name: "publicationError",
                type: "varchar",
                isNullable: true,
            }),
            new TableColumn({
                name: "publicationLease",
                type: "varchar",
                isNullable: true,
            }),
        ];
        for (const column of columns) {
            if (!lists.findColumnByName(column.name)) {
                await queryRunner.addColumn("status_list_entity", column);
            }
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const lists = await queryRunner.getTable("status_list_entity");
        if (lists) {
            for (const name of [
                "publicationLease",
                "publicationError",
                "publicationRetryAt",
                "publicationAttempts",
                "publishedAt",
                "publishedTarget",
                "publicationPending",
                "cwtUri",
                "uri",
            ]) {
                if (lists.findColumnByName(name)) {
                    await queryRunner.dropColumn("status_list_entity", name);
                }
            }
        }
    }
}
