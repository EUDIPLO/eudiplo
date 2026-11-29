import {
    acceptsBareConfigFile,
    bareConfigFileIssue,
    bareFileVersion,
    isConfigDocument,
    migrateDocument,
    normalizeDocument,
    resourceId,
    retiredConfigIssue,
    schemaUrl,
} from "@eudiplo/config-format/config-format.js";
import {
    validateConfigDocument,
    validateConfigFile,
} from "@eudiplo/config-format/config-validator.js";
import { BadRequestException, Injectable } from "@nestjs/common";
import { ConfigResourceRegistry } from "./config-resource.registry.js";
import type {
    ConfigDocument,
    ConfigFile,
    ConfigMigrationIssue,
    ConfigMigrationResult,
    ConfigResourceKind,
} from "./config-resource.types.js";
import { withoutNullRotationValues } from "./key-chain-document.js";

type Spec = Record<string, any>;

/**
 * A configuration folder file without the document envelope, which EUDIPLO
 * 11.0 no longer reads (`BARE_CONFIG_FILE`). The message names the file.
 */
export class BareConfigFileError extends Error {
    constructor(
        readonly file: string,
        readonly issue: ConfigMigrationIssue,
    ) {
        super(`${file}: ${issue.message}`);
    }
}

@Injectable()
export class ConfigMigrationService {
    constructor(private readonly registry: ConfigResourceRegistry) {}

    isDocument(input: unknown): input is ConfigFile {
        return isConfigDocument(input);
    }

    normalize(input: unknown): ConfigDocument {
        try {
            return normalizeDocument(input);
        } catch (error) {
            throw new BadRequestException(String(error));
        }
    }

    /**
     * The document a configuration folder file holds. A file without
     * `$schema` is refused with {@link BareConfigFileError}, except a bare
     * `kms.json`, which the backend writes itself (acceptsBareConfigFile)
     * and which is read as the version {@link bareFileVersion} gives it.
     *
     * @param file the file as the error names it, such as `info.json`.
     */
    documentOfFile(
        kind: ConfigResourceKind,
        payload: unknown,
        file: string,
    ): ConfigFile {
        if (this.isDocument(payload)) return payload;
        if (!payload || typeof payload !== "object" || Array.isArray(payload))
            throw new Error("The file holds no JSON object");
        if (!acceptsBareConfigFile(kind))
            throw new BareConfigFileError(file, bareConfigFileIssue(kind));
        const spec = payload as Spec;
        return {
            $schema: schemaUrl(kind, bareFileVersion(kind, spec)),
            kind,
            metadata: { generation: 1 },
            spec,
        } as ConfigFile;
    }

    upgrade(input: ConfigFile): ConfigMigrationResult {
        return this.migrate(input, validateConfigDocument);
    }

    /**
     * Upgrades a document of a configuration file, such as one of a bundle
     * or of a tenant folder. The schema checks the values the file holds
     * (validateConfigFile), not their escaped form. The document is returned
     * as the file holds it.
     */
    upgradeFile(input: ConfigFile): ConfigMigrationResult {
        return this.migrate(input, validateConfigFile);
    }

    private migrate(
        input: ConfigFile,
        validate: typeof validateConfigDocument,
    ): ConfigMigrationResult {
        const retired = retiredConfigIssue(input);
        if (retired) throw new BadRequestException(retired.message);
        try {
            return migrateDocument(input, validate);
        } catch (error) {
            throw new BadRequestException(String(error));
        }
    }

    /**
     * The spec of a document as the importers of the resource services read
     * it: a private key chain key as `key`, and the resource ID in `id`.
     */
    importerSpec(document: ConfigDocument): Record<string, unknown> {
        let spec = structuredClone(document.spec) as Spec;
        if (document.kind === "KeyChain")
            spec = withoutNullRotationValues(spec);
        if (
            document.kind === "KeyChain" &&
            spec.keySource?.type === "private-jwk"
        ) {
            spec.key = spec.keySource.jwk;
            delete spec.keySource;
        }
        if (
            spec.id === undefined &&
            document.kind !== "Client" &&
            !this.registry.get(document.kind).singletonId
        ) {
            spec.id = resourceId(document);
        }
        return spec;
    }
}
