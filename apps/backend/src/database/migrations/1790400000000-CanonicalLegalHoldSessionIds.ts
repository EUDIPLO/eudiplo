import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * `POST /legal-hold` stored the session ID as the caller spelled it.
 * PostgreSQL finds a uuid also in upper case, in braces or without hyphens,
 * but the retention compares the hold's text with the canonical spelling, so
 * such a hold protected nothing. Stored IDs get the canonical spelling, and
 * the holds apply from then on.
 *
 * Only on PostgreSQL: on SQLite the session was found by the exact text, so
 * every stored hold already has the ID of its session.
 */
export class CanonicalLegalHoldSessionIds1790400000000
    implements MigrationInterface
{
    name = "CanonicalLegalHoldSessionIds1790400000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        if (queryRunner.connection.options.type !== "postgres") return;
        if (!(await queryRunner.hasTable("legal_hold"))) return;

        // The cast is applied only to rows whose text is 32 hex digits, so
        // no stored value can fail the migration.
        const digits = `regexp_replace("sessionId", '[{}-]', '', 'g')`;
        const [, corrected]: [unknown, number] = await queryRunner.query(
            `UPDATE "legal_hold" SET "sessionId" = CAST(CAST(${digits} AS uuid) AS varchar)
             WHERE ${digits} ~ '^[0-9a-fA-F]{32}$'
             AND "sessionId" !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'`,
        );

        if (corrected > 0) {
            console.log(
                `[Migration] Corrected the session ID of ${corrected} legal hold(s) stored in another spelling: they protected nothing until now.`,
            );
        }
    }

    async down(): Promise<void> {
        // The canonical spelling is what earlier versions compare with too.
    }
}
