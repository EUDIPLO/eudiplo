import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * Adds `deferred_transaction_entity.claimsValidUntil`: when the claims
 * waiting for approval stop being valid, as their source gave it. Existing
 * rows stay null.
 */
export class AddDeferredClaimsValidUntil1790200000000
    implements MigrationInterface
{
    name = "AddDeferredClaimsValidUntil1790200000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("deferred_transaction_entity");
        if (!table || table.findColumnByName("claimsValidUntil")) return;
        const isPostgres = queryRunner.connection.options.type === "postgres";
        await queryRunner.addColumn(
            "deferred_transaction_entity",
            new TableColumn({
                name: "claimsValidUntil",
                type: isPostgres ? "timestamp" : "datetime",
                isNullable: true,
            }),
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable("deferred_transaction_entity");
        if (table?.findColumnByName("claimsValidUntil"))
            await queryRunner.dropColumn(
                "deferred_transaction_entity",
                "claimsValidUntil",
            );
    }
}
