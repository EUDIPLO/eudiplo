import type { MigrationInterface, QueryRunner } from "typeorm";

const COLUMNS = ["allowedIssuanceConfigs", "allowedPresentationConfigs"];

/**
 * Before 11.0 an empty `allowedIssuanceConfigs` or
 * `allowedPresentationConfigs` allowed every configuration, as null does;
 * since 11.0 an empty list allows none. Stored empty lists become null, so
 * no client loses access on the upgrade. Mirrors the Client v2 to v3
 * config-file migration. With Keycloak or a generic OIDC provider the rows
 * hold the limits as well.
 */
export class NullEmptyClientAllowLists1787300000000
    implements MigrationInterface
{
    name = "NullEmptyClientAllowLists1787300000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("client_entity");
        const columns = COLUMNS.filter((column) =>
            table?.columns.some((c) => c.name === column),
        );
        if (columns.length === 0) return;

        const escape = (identifier: string) =>
            queryRunner.connection.driver.escape(identifier);
        // Use driver-appropriate SQL placeholders (Postgres: $1 / SQLite: ?)
        const param =
            queryRunner.connection.options.type === "postgres" ? "$1" : "?";

        const rows: Array<Record<string, unknown>> = await queryRunner.query(
            `SELECT ${[escape("clientId"), ...columns.map(escape)].join(", ")} FROM ${escape("client_entity")}`,
        );

        let migrated = 0;
        for (const row of rows) {
            const emptied = columns.filter((column) => {
                const value =
                    typeof row[column] === "string"
                        ? JSON.parse(row[column])
                        : row[column];
                return Array.isArray(value) && value.length === 0;
            });
            if (emptied.length === 0) continue;
            await queryRunner.query(
                `UPDATE ${escape("client_entity")} SET ${emptied
                    .map((column) => `${escape(column)} = NULL`)
                    .join(", ")} WHERE ${escape("clientId")} = ${param}`,
                [row.clientId],
            );
            migrated++;
        }

        if (migrated > 0) {
            console.log(
                `[Migration] Replaced empty allowedIssuanceConfigs or allowedPresentationConfigs of ${migrated} client(s) with null: since 11.0 an empty list allows no configuration, null all of them.`,
            );
        }
    }

    public async down(): Promise<void> {
        // Null allowed every configuration before 11.0 as well.
    }
}
