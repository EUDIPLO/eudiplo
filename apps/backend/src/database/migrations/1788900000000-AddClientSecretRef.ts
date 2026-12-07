import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * A client of the built-in authorization server can name a secret of its
 * tenant instead of holding a hashed secret: `client_entity.secretRef`, the
 * ID of that secret (null: the client has a hashed secret, or none).
 * Additive.
 */
export class AddClientSecretRef1788900000000 implements MigrationInterface {
    name = "AddClientSecretRef1788900000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const client = await queryRunner.getTable("client_entity");
        if (client && !client.findColumnByName("secretRef")) {
            await queryRunner.addColumn(
                "client_entity",
                new TableColumn({
                    name: "secretRef",
                    type: "varchar",
                    isNullable: true,
                }),
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const client = await queryRunner.getTable("client_entity");
        if (client?.findColumnByName("secretRef")) {
            await queryRunner.dropColumn("client_entity", "secretRef");
        }
    }
}
