import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * `webhook_endpoint_entity.sides` records the sides an endpoint is kept for
 * (`issuance`, `presentation` or `issuance,presentation`; null for none),
 * so that a side can keep an endpoint before anything names it and a
 * credential offer cannot take one of the presentation side.
 *
 * Existing endpoints get the issuance side when a credential offer named
 * their ID (`webhook_endpoint_offer_use`). All others start without a
 * side: who created them is not stored, and the presentation side uses an
 * endpoint only through a presentation configuration, which is always
 * found. Recording it here would refuse the offers of a caller without
 * `presentation:manage` for an endpoint both sides have shared so far.
 */
export class AddWebhookEndpointSides1790500000000
    implements MigrationInterface
{
    name = "AddWebhookEndpointSides1790500000000";

    private readonly table = "webhook_endpoint_entity";
    private readonly column = "sides";
    private readonly offerUse = "webhook_endpoint_offer_use";

    async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(this.table);
        // Fresh install: the baseline creates the table with the column.
        if (!table || table.findColumnByName(this.column)) return;

        await queryRunner.addColumn(
            table,
            new TableColumn({
                name: this.column,
                type: "varchar",
                isNullable: true,
            }),
        );

        if (!(await queryRunner.hasTable(this.offerUse))) return;
        const endpoint = this.path(queryRunner, this.table);
        await queryRunner.query(
            `UPDATE ${endpoint} SET "${this.column}" = 'issuance' WHERE EXISTS (
                SELECT 1 FROM ${this.path(queryRunner, this.offerUse)} u
                WHERE u."tenantId" = "${this.table}"."tenantId"
                  AND u."endpointId" = "${this.table}"."id")`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(this.table);
        if (table?.findColumnByName(this.column)) {
            await queryRunner.dropColumn(table, this.column);
        }
    }

    /** The escaped table name, with its schema on PostgreSQL. */
    private path(queryRunner: QueryRunner, name: string): string {
        const { driver } = queryRunner.connection;
        const { schema, tableName } = driver.parseTableName(name);
        return [schema, tableName]
            .filter((part): part is string => !!part)
            .map((part) => driver.escape(part))
            .join(".");
    }
}
