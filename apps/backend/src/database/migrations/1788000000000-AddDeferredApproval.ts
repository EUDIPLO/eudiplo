import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

/**
 * Approval of deferred issuance (issue #1748):
 *
 * - `credential_config.approval`: the approval rule of a configuration
 *   (null: issued without approval).
 * - `deferred_transaction_entity`: the dataset waiting for approval
 *   (`claims`, `datasetDigest`), the approvals required and given, an
 *   optimistic concurrency `revision`, the outcome of the checks before
 *   deferral, and the coded reason, text and author of a rejection.
 * - `session.createdBy`: who created the offer, for the four-eyes rule.
 *
 * All additions are additive; existing transactions need no approval.
 */
export class AddDeferredApproval1788000000000 implements MigrationInterface {
    name = "AddDeferredApproval1788000000000";

    private readonly deferredColumns = (): TableColumn[] => [
        // Encrypted JSON (EncryptedJsonTransformer), as session claims.
        new TableColumn({ name: "claims", type: "text", isNullable: true }),
        new TableColumn({
            name: "datasetDigest",
            type: "varchar",
            isNullable: true,
        }),
        new TableColumn({
            name: "approvalsRequired",
            type: "int",
            isNullable: false,
            default: 0,
        }),
        new TableColumn({ name: "approvals", type: "json", isNullable: true }),
        new TableColumn({
            name: "revision",
            type: "int",
            isNullable: false,
            default: 0,
        }),
        new TableColumn({ name: "checks", type: "json", isNullable: true }),
        new TableColumn({
            name: "rejectionReason",
            type: "varchar",
            isNullable: true,
        }),
        new TableColumn({
            name: "rejectionText",
            type: "text",
            isNullable: true,
        }),
        new TableColumn({
            name: "decidedBy",
            type: "varchar",
            isNullable: true,
        }),
    ];

    async up(queryRunner: QueryRunner): Promise<void> {
        await this.addMissing(queryRunner, "credential_config", [
            new TableColumn({
                name: "approval",
                type: "json",
                isNullable: true,
            }),
        ]);
        await this.addMissing(
            queryRunner,
            "deferred_transaction_entity",
            this.deferredColumns(),
        );
        await this.addMissing(queryRunner, "session", [
            new TableColumn({
                name: "createdBy",
                type: "varchar",
                isNullable: true,
            }),
        ]);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await this.dropExisting(queryRunner, "session", ["createdBy"]);
        await this.dropExisting(
            queryRunner,
            "deferred_transaction_entity",
            this.deferredColumns().map((column) => column.name),
        );
        await this.dropExisting(queryRunner, "credential_config", ["approval"]);
    }

    private async addMissing(
        queryRunner: QueryRunner,
        tableName: string,
        columns: TableColumn[],
    ): Promise<void> {
        const table = await queryRunner.getTable(tableName);
        // Fresh install: synchronize creates the schema.
        if (!table) return;
        const missing = columns.filter(
            (column) => !table.findColumnByName(column.name),
        );
        if (missing.length === 0) return;
        await queryRunner.addColumns(tableName, missing);
        console.log(
            `[Migration] Added ${missing.map((column) => column.name).join(", ")} to ${tableName}.`,
        );
    }

    private async dropExisting(
        queryRunner: QueryRunner,
        tableName: string,
        names: string[],
    ): Promise<void> {
        const table = await queryRunner.getTable(tableName);
        if (!table) return;
        const existing = names
            .map((name) => table.findColumnByName(name))
            .filter((column) => !!column);
        if (existing.length > 0)
            await queryRunner.dropColumns(tableName, existing);
    }
}
