import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
    kmsConfigFilePath,
    parseKmsConfigFile,
} from "../../src/crypto/key/kms/kms-config-file.js";
import type {
    KmsTenantProviderStore,
    StoredTenantKms,
} from "../../src/crypto/key/kms/kms-tenant-provider.store.js";
import type { KmsConfig } from "../../src/crypto/key/schemas/kms-config.schema.js";
import { parseRawKmsConfig } from "../../src/crypto/key/schemas/kms-config.schema.js";

type Store = Pick<
    KmsTenantProviderStore,
    "revision" | "read" | "replace" | "recordFileImportError"
>;

/** A KmsTenantProviderStore in memory, for unit tests. */
export class InMemoryKmsTenantProviderStore implements Store {
    private readonly stored = new Map<string, StoredTenantKms>();
    private nextRevision = 1;

    /** Store `config` as another process would, with a new revision. */
    set(
        tenantId: string,
        config: KmsConfig | null,
        fileImportError?: string,
    ): void {
        this.stored.set(tenantId, {
            revision: this.nextRevision++,
            config: config && structuredClone(config),
            ...(fileImportError ? { fileImportError } : {}),
        });
    }

    async recordFileImportError(
        tenantId: string,
        reason: string,
    ): Promise<boolean> {
        if (!this.mayImportFile(tenantId)) return false;
        this.set(tenantId, null, reason);
        return true;
    }

    private mayImportFile(tenantId: string): boolean {
        const stored = this.stored.get(tenantId);
        return !stored || stored.fileImportError !== undefined;
    }

    async revision(tenantId: string): Promise<number> {
        return this.stored.get(tenantId)?.revision ?? 0;
    }

    async read(tenantId: string): Promise<StoredTenantKms> {
        const stored = this.stored.get(tenantId);
        return {
            revision: stored?.revision ?? 0,
            config: stored?.config ? structuredClone(stored.config) : null,
            ...(stored?.fileImportError
                ? { fileImportError: stored.fileImportError }
                : {}),
        };
    }

    async replace(
        tenantId: string,
        config: KmsConfig | null,
        { fileImport = false }: { fileImport?: boolean } = {},
    ): Promise<boolean> {
        if (fileImport && !this.mayImportFile(tenantId)) return false;
        this.set(tenantId, config);
        return true;
    }
}

/**
 * A KmsTenantProviderStore whose stored configuration of a tenant is the
 * file `<configFolder>/<tenant>/kms.json` a test writes (or mocks with
 * `node:fs`), for tests of what a stored configuration gives. The revision
 * follows the file's content. A file that is not a valid KMS configuration
 * makes the read fail, as a database that cannot be read would.
 */
export class FileKmsTenantProviderStore implements Store {
    constructor(private readonly configFolder: string) {}

    private text(tenantId: string): string | null {
        // Only a tenant ID that is one folder name, inside the folder.
        const path = kmsConfigFilePath(this.configFolder, tenantId);
        if (!path) return null;
        return existsSync(path) ? String(readFileSync(path, "utf8")) : null;
    }

    async revision(tenantId: string): Promise<number> {
        const text = this.text(tenantId);
        return text === null
            ? 0
            : createHash("sha256").update(text).digest().readUInt32BE(0) + 1;
    }

    async read(tenantId: string): Promise<StoredTenantKms> {
        const text = this.text(tenantId);
        if (text === null) return { revision: 0, config: null };
        const source = `tenant '${tenantId}' kms.json`;
        return {
            revision: await this.revision(tenantId),
            config: parseRawKmsConfig(
                parseKmsConfigFile(text, source, { type: "tenant", tenantId }),
                source,
            ),
        };
    }

    async replace(): Promise<boolean> {
        throw new Error("FileKmsTenantProviderStore is read-only");
    }

    async recordFileImportError(): Promise<boolean> {
        throw new Error("FileKmsTenantProviderStore is read-only");
    }
}
