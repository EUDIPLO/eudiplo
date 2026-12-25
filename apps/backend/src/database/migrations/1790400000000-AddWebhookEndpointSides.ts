import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * `webhook_endpoint_entity.sides` records the sides an endpoint belongs to
 * (`issuance`, `presentation` or `issuance,presentation`; null for none),
 * so that changing it still needs their manage role once no configuration,
 * session or event names it any more.
 *
 * Existing endpoints get the issuance side when a credential configuration,
 * a stored issuance session or a stored event of an issuance session names
 * them: an offer names an endpoint for its session alone, and the refresh
 * tokens of its wallets keep naming it after the session is removed. All
 * other endpoints start without a side; the first offer that names one
 * records it. The presentation side is not recorded here: it uses an
 * endpoint only through a presentation configuration, which is always
 * found, and recording it would refuse the offers of a caller without
 * `presentation:manage` for an endpoint both sides have shared so far.
 */
export class AddWebhookEndpointSides1790400000000
    implements MigrationInterface
{
    name = "AddWebhookEndpointSides1790400000000";

    private readonly table = "webhook_endpoint_entity";
    private readonly column = "sides";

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

        const users = await this.issuanceUsers(queryRunner);
        if (users.length === 0) return;
        const endpoint = this.path(queryRunner, this.table);
        await queryRunner.query(
            `UPDATE ${endpoint} SET "${this.column}" = 'issuance' WHERE ${users.join(" OR ")}`,
        );
        const [{ count }] = await queryRunner.query(
            `SELECT COUNT(*) AS "count" FROM ${endpoint} WHERE "${this.column}" IS NOT NULL`,
        );
        console.log(
            `[Migration] Recorded the issuance side on ${count} webhook endpoint(s) that issuance uses.`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(this.table);
        if (table?.findColumnByName(this.column)) {
            await queryRunner.dropColumn(table, this.column);
        }
    }

    /**
     * One condition for each table that can name an endpoint for the
     * issuance side, as far as the table and its columns exist. Each
     * compares with the row of the endpoint table that is updated.
     */
    private async issuanceUsers(queryRunner: QueryRunner): Promise<string[]> {
        const endpoint = `"${this.table}"`;
        const sameTenant = (alias: string) =>
            `${alias}."tenantId" = ${endpoint}."tenantId"`;
        const candidates: [table: string, columns: string[], where: string][] =
            [
                [
                    "credential_config",
                    ["tenantId", "webhookEndpointId"],
                    `${sameTenant("c")} AND c."webhookEndpointId" = ${endpoint}."id"`,
                ],
                [
                    // A session without a presentation request is an
                    // issuance session.
                    "session",
                    ["tenantId", "webhookEndpointId", "requestId"],
                    `${sameTenant("c")} AND c."webhookEndpointId" = ${endpoint}."id" AND c."requestId" IS NULL`,
                ],
                [
                    // Delivered events count too: they show that an offer
                    // named the endpoint, also after its session is gone.
                    "webhook_event",
                    ["tenantId", "targetKey", "sessionType"],
                    `${sameTenant("c")} AND c."targetKey" = 'endpoint:' || ${endpoint}."id" AND c."sessionType" = 'issuance'`,
                ],
            ];
        const conditions: string[] = [];
        for (const [name, columns, where] of candidates) {
            const table = await queryRunner.getTable(name);
            if (!table || columns.some((c) => !table.findColumnByName(c)))
                continue;
            conditions.push(
                `EXISTS (SELECT 1 FROM ${this.path(queryRunner, name)} c WHERE ${where})`,
            );
        }
        return conditions;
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
