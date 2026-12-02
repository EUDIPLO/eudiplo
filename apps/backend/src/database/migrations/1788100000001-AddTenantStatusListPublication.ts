import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * External publication of status list tokens (issue #1765, item 6):
 * `tenant_entity.statusListPublication`, the tenant's publication target
 * (null: none), its secret encrypted at rest. Additive.
 */
export class AddTenantStatusListPublication1788100000001
    implements MigrationInterface
{
    name = "AddTenantStatusListPublication1788100000001";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const tenant = await queryRunner.getTable("tenant_entity");
        if (tenant && !tenant.findColumnByName("statusListPublication")) {
            await queryRunner.addColumn(
                "tenant_entity",
                new TableColumn({
                    name: "statusListPublication",
                    type: "json",
                    isNullable: true,
                }),
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const tenant = await queryRunner.getTable("tenant_entity");
        if (tenant?.findColumnByName("statusListPublication")) {
            await queryRunner.dropColumn(
                "tenant_entity",
                "statusListPublication",
            );
        }
    }
}
