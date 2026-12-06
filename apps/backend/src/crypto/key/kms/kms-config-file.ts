import { join, resolve } from "node:path";
import {
    isConfigDocument,
    migrateDocument,
    normalizeDocument,
} from "@eudiplo/config-format/config-format.js";
import { validateConfigDocument } from "@eudiplo/config-format/config-validator.js";
import { secretFieldReferences } from "@eudiplo/config-format/secret-fields.js";
import type { SecretScope } from "@eudiplo/config-format/secret-policy.js";
import { BadRequestException } from "@nestjs/common";
import { tenantConfigFolder } from "../../../shared/utils/tenant-config-folder.util.js";

/**
 * Content of a `kms.json` file as the KMS configuration schema expects it.
 *
 * The file is either a configuration document (`$schema` + `spec`, any
 * supported KmsConfig version, migrated to the current one) or a bare file
 * holding only the `spec` content, which is returned unchanged.
 */
export function kmsConfigFileSpec(payload: unknown, source: string): unknown {
    if (!isConfigDocument(payload)) {
        return payload;
    }
    let migrated: ReturnType<typeof migrateDocument>;
    try {
        const { kind } = normalizeDocument(payload);
        if (kind !== "KmsConfig") {
            throw new Error(`expected a KmsConfig document, got ${kind}`);
        }
        migrated = migrateDocument(payload, validateConfigDocument);
    } catch (error) {
        throw new BadRequestException(
            `${source}: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
    const blocking = migrated.issues.filter(
        (issue) => issue.severity !== "warning",
    );
    if (blocking.length > 0) {
        throw new BadRequestException(
            `${source}: ${blocking.map((issue) => issue.message).join("; ")}`,
        );
    }
    return migrated.document.spec;
}

/**
 * Content of a `kms.json` file read from disk, as the KMS configuration
 * schema expects it (see kmsConfigFileSpec).
 *
 * A file that is not JSON is refused like one that is no valid KMS
 * configuration. The reason names only where parsing stopped: the message
 * of the parser quotes the file, which holds credentials.
 */
export function parseKmsConfigFile(
    text: string,
    source: string,
    scope: SecretScope,
): unknown {
    let payload: unknown;
    try {
        payload = JSON.parse(text);
    } catch (error) {
        const position = /\(line \d+ column \d+\)/.exec(
            (error as SyntaxError).message,
        )?.[0];
        throw new BadRequestException(
            `${source}: the file is not valid JSON${position ? ` ${position}` : ""}`,
        );
    }
    return kmsCredentialReferences(
        kmsConfigFileSpec(payload, source),
        source,
        scope,
    );
}

/**
 * The KMS configuration with each credential that is a whole `${NAME}` read
 * as the secret reference `${env:NAME}`, as in every secret field: the
 * provider reads it when it is used, and the file keeps the placeholder.
 * `scope` is the instance for the global `kms.json`.
 *
 * @throws BadRequestException naming each credential with a default, which
 * a reference does not have
 */
export function kmsCredentialReferences(
    spec: unknown,
    source: string,
    scope: SecretScope,
): unknown {
    const read = secretFieldReferences("KmsConfig", spec, scope);
    if (read.issues.length > 0)
        throw new BadRequestException(
            `${source}: ${read.issues
                .map((issue) => `${issue.path}: ${issue.message}`)
                .join("; ")}`,
        );
    return read.spec;
}

/**
 * Path of the global `kms.json` in `configFolder`, or of the tenant's
 * `<configFolder>/<tenantId>/kms.json`. Null for a tenant ID that is no
 * folder name (see tenantConfigFolder): such a tenant has no `kms.json`.
 */
export function kmsConfigFilePath(
    configFolder: string,
    tenantId?: string,
): string | null {
    if (tenantId === undefined) {
        return join(resolve(configFolder), "kms.json");
    }
    const folder = tenantConfigFolder(configFolder, tenantId);
    return folder ? join(folder, "kms.json") : null;
}
