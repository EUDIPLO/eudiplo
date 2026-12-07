import { byteFormatForMdocImageFields } from "@eudiplo/config-format/mdoc-image-elements.js";
import type { MigrationInterface, QueryRunner } from "typeorm";

/** SQLite returns stored JSON as text, PostgreSQL as the parsed value. */
function parseStored(value: unknown): unknown {
    if (typeof value !== "string") return value;
    try {
        return JSON.parse(value);
    } catch {
        return undefined;
    }
}

/**
 * Since 11.0 mDOC issues image data elements (`portrait` and the others of
 * `MDOC_IMAGE_ELEMENTS`) only as byte strings, from fields with type
 * `string` and format `byte`. Stored mDOC configurations get `format: "byte"`
 * on such `string` fields without a format, as the CredentialConfig v8 to v9
 * file migration does, so they keep issuing after the upgrade. Image fields
 * typed otherwise are left as they are and logged: issuance refuses them
 * until the configuration is changed.
 */
export class MdocImageFieldsByteFormat1788210000000
    implements MigrationInterface
{
    name = "MdocImageFieldsByteFormat1788210000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (!(await queryRunner.hasTable("credential_config"))) return;
        const escape = (identifier: string) =>
            queryRunner.connection.driver.escape(identifier);
        const postgres = queryRunner.connection.options.type === "postgres";
        const [fieldsParam, idParam, tenantParam] = postgres
            ? ["$1", "$2", "$3"]
            : ["?", "?", "?"];
        const rows: Array<Record<string, unknown>> = await queryRunner.query(
            `SELECT ${["id", "tenantId", "config", "fields"].map(escape).join(", ")} FROM ${escape("credential_config")}`,
        );
        for (const row of rows) {
            const { fields, changed, refused } = byteFormatForMdocImageFields(
                parseStored(row.config),
                parseStored(row.fields),
            );
            const name = `${String(row.tenantId)}/${String(row.id)}`;
            for (const field of refused) {
                console.warn(
                    `[Migration] Credential configuration ${name}: field ${field.pointer} (${field.namespace}/${field.element}) carries an image but is not a string field without a format; mDOC issuance refuses it until it has type "string" and format "byte".`,
                );
            }
            if (changed.length === 0) continue;
            await queryRunner.query(
                `UPDATE ${escape("credential_config")} SET ${escape("fields")} = ${fieldsParam} WHERE ${escape("id")} = ${idParam} AND ${escape("tenantId")} = ${tenantParam}`,
                [JSON.stringify(fields), row.id, row.tenantId],
            );
            console.log(
                `[Migration] Credential configuration ${name}: set format "byte" on ${changed.map((field) => `${field.namespace}/${field.element}`).join(", ")}.`,
            );
        }
    }

    /** Leaves the format: 10.x refuses `byte`, so a downgrade needs a restore. */
    public async down(): Promise<void> {}
}
