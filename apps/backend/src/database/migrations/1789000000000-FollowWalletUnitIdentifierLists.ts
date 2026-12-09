import {
    type MigrationInterface,
    type QueryRunner,
    type Table,
    TableColumn,
    TableIndex,
} from "typeorm";

/**
 * Revocation of credentials with their wallet unit through identifier lists
 * (ETSI TS 119 472-1 EAA-6.2.10.1-14 and -16):
 *
 * - `credential_wallet_unit.walletUnitIdentifierListUri` and
 *   `walletUnitIdentifierListId`: the `identifier_list` entry of the wallet
 *   or key attestation, with an index per tenant and list for the
 *   background check.
 * - `walletUnitStatusUri` and `walletUnitStatusIdx` may be null: an
 *   attestation may name only an identifier list.
 *
 * Existing rows keep their status list entry and get no identifier list
 * entry: the attestations they were recorded from are not stored.
 */
export class FollowWalletUnitIdentifierLists1789000000000
    implements MigrationInterface
{
    name = "FollowWalletUnitIdentifierLists1789000000000";

    private readonly table = "credential_wallet_unit";
    private readonly index = "IDX_credential_wallet_unit_identifier_list";
    private readonly statusColumns = [
        "walletUnitStatusUri",
        "walletUnitStatusIdx",
    ];
    private readonly identifierListColumns = [
        "walletUnitIdentifierListUri",
        "walletUnitIdentifierListId",
    ];

    async up(queryRunner: QueryRunner): Promise<void> {
        // Fresh install: synchronize creates the table with the columns.
        let table = await queryRunner.getTable(this.table);
        if (!table) return;

        await this.setStatusColumnsNullable(queryRunner, table, true);

        table = (await queryRunner.getTable(this.table))!;
        const missing = this.identifierListColumns.filter(
            (name) => !table!.findColumnByName(name),
        );
        if (missing.length > 0) {
            await queryRunner.addColumns(
                table,
                missing.map(
                    (name) =>
                        new TableColumn({
                            name,
                            type: "varchar",
                            isNullable: true,
                        }),
                ),
            );
            console.log(
                `[Migration] Added ${missing.join(", ")} to ${this.table}.`,
            );
        }

        table = (await queryRunner.getTable(this.table))!;
        if (!table.indices.some((index) => index.name === this.index)) {
            await queryRunner.createIndex(
                table,
                new TableIndex({
                    name: this.index,
                    columnNames: ["tenantId", "walletUnitIdentifierListUri"],
                }),
            );
        }
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        let table = await queryRunner.getTable(this.table);
        if (!table) return;

        if (table.indices.some((index) => index.name === this.index)) {
            await queryRunner.dropIndex(table, this.index);
        }
        // Without these columns, only rows with a status list entry can be
        // kept; their credentials are then no longer followed.
        if (
            this.statusColumns.some(
                (name) => table!.findColumnByName(name)?.isNullable,
            )
        ) {
            await queryRunner.manager
                .createQueryBuilder()
                .delete()
                .from(this.table)
                .where(`"walletUnitStatusUri" IS NULL`)
                .orWhere(`"walletUnitStatusIdx" IS NULL`)
                .execute();
        }

        table = (await queryRunner.getTable(this.table))!;
        const present = this.identifierListColumns.filter((name) =>
            table!.findColumnByName(name),
        );
        if (present.length > 0) {
            await queryRunner.dropColumns(table, present);
        }

        table = (await queryRunner.getTable(this.table))!;
        await this.setStatusColumnsNullable(queryRunner, table, false);
    }

    /**
     * Change only the nullability of the status list columns: the columns
     * as read keep their type, so that neither driver recreates them.
     */
    private async setStatusColumnsNullable(
        queryRunner: QueryRunner,
        table: Table,
        nullable: boolean,
    ): Promise<void> {
        const changes = this.statusColumns
            .map((name) => table.findColumnByName(name))
            .filter(
                (column): column is TableColumn =>
                    !!column && column.isNullable !== nullable,
            )
            .map((oldColumn) => {
                const newColumn = oldColumn.clone();
                newColumn.isNullable = nullable;
                return { oldColumn, newColumn };
            });
        if (changes.length === 0) return;
        await queryRunner.changeColumns(table, changes);
        console.log(
            `[Migration] ${changes.map((c) => c.oldColumn.name).join(", ")} of ${this.table} ${nullable ? "may now be null" : "are required again"}.`,
        );
    }
}
