import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

/**
 * `oidc_client.requireSameDevice`: the client accepts only sign-ins whose
 * wallet returned the holder to the starting browser, whatever the request
 * says. Existing clients keep accepting both flows.
 */
export class AddOidcClientRequireSameDevice1789400000000
    implements MigrationInterface
{
    name = "AddOidcClientRequireSameDevice1789400000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("oidc_client");
        if (!table) {
            console.log(
                "[Migration] oidc_client table not found — skipping requireSameDevice.",
            );
            return;
        }
        if (table.findColumnByName("requireSameDevice")) return;
        const isPostgres = queryRunner.connection.options.type === "postgres";
        await queryRunner.addColumn(
            "oidc_client",
            new TableColumn({
                name: "requireSameDevice",
                type: "boolean",
                isNullable: false,
                // As the entity writes it, so an upgraded database matches a
                // fresh install.
                default: isPostgres ? false : 0,
            }),
        );
        console.log("[Migration] Added requireSameDevice to oidc_client.");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("oidc_client");
        if (table?.findColumnByName("requireSameDevice")) {
            await queryRunner.dropColumn("oidc_client", "requireSameDevice");
        }
    }
}
