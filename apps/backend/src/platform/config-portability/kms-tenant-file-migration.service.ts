import { existsSync, readFileSync } from "node:fs";
import {
    Injectable,
    Logger,
    type OnApplicationBootstrap,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import {
    KmsConfigService,
    reasonOf,
} from "../../crypto/key/kms/kms-config.service.js";
import {
    kmsConfigFilePath,
    parseKmsConfigFile,
} from "../../crypto/key/kms/kms-config-file.js";
import { KmsTenantConfigService } from "../../crypto/key/kms/kms-tenant-config.service.js";
import { KmsTenantImportGate } from "../../crypto/key/kms/kms-tenant-import-gate.js";
import { KmsTenantProviderStore } from "../../crypto/key/kms/kms-tenant-provider.store.js";
import { parseRawKmsConfig } from "../../crypto/key/schemas/kms-config.schema.js";
import { ConfigImportOrchestratorService } from "../config-import/config-import-orchestrator.service.js";

/**
 * Before 11.0 the backend read a tenant's own KMS providers from
 * `<CONFIG_FOLDER>/<tenant>/kms.json` while it ran; now they are stored in
 * the database. The startup config import applies that file like every
 * other file of the tenant folder. After it, this imports the file once for
 * every tenant whose KMS configuration nothing wrote: with
 * `CONFIG_IMPORT_MODE=disabled`, or when the tenant's folder plan did not
 * apply. It is imported as the operator's file, with its placeholders. Of
 * several replicas that start together, one writes it. The file is never
 * written and no longer read.
 *
 * Afterwards, in every mode, the startup logs the tenants whose providers do
 * not load or hide a provider of the global `kms.json`
 * (KmsConfigService.reportTenantProviders).
 */
@Injectable()
export class KmsTenantFileMigrationService implements OnApplicationBootstrap {
    private readonly logger = new Logger(KmsTenantFileMigrationService.name);

    constructor(
        private readonly configService: ConfigService,
        private readonly orchestrator: ConfigImportOrchestratorService,
        private readonly kmsConfigService: KmsConfigService,
        private readonly kmsTenantConfigService: KmsTenantConfigService,
        private readonly store: KmsTenantProviderStore,
        private readonly importGate: KmsTenantImportGate,
        @InjectRepository(TenantEntity)
        private readonly tenants: Repository<TenantEntity>,
    ) {}

    async onApplicationBootstrap(): Promise<void> {
        let tenantIds: string[];
        try {
            // After the startup import, which applies the files in other
            // modes.
            await this.orchestrator.runImports();
            tenantIds = (
                await this.tenants.find({
                    select: { id: true },
                    order: { id: "ASC" },
                })
            ).map((tenant) => tenant.id);
            // In the other modes the startup import applies the file; this
            // only imports it for a tenant whose folder plan did not, for
            // example because another file of the folder blocked it, so that
            // the tenant does not lose the providers 10.x read from the file.
            for (const tenantId of tenantIds) {
                await this.importOnce(tenantId);
            }
        } finally {
            this.importGate.markImported();
        }
        await this.kmsConfigService.reportTenantProviders(tenantIds);
    }

    /**
     * Import the tenant's `kms.json` while nothing else wrote the tenant's
     * configuration: neither an earlier import nor the API, also not a
     * `DELETE`. A failed import is recorded, so that the tenant's key chains
     * on its own providers fail with the reason, and is tried again at the
     * next start.
     */
    private async importOnce(tenantId: string): Promise<void> {
        const configFolder = this.configService.get<string>("CONFIG_FOLDER");
        if (!configFolder) return;
        const path = kmsConfigFilePath(configFolder, tenantId);
        if (!path) {
            this.logger.warn(
                `[${tenantId}] The tenant ID is not a folder name, so the tenant has no configuration folder and cannot reattach resources. Move its configuration to a tenant with a valid ID.`,
            );
            return;
        }
        if (!existsSync(path)) return;
        const stored = await this.store.read(tenantId);
        if (stored.revision !== 0 && !stored.fileImportError) return;
        const source = `tenant '${tenantId}' kms.json`;
        try {
            const config = parseRawKmsConfig(
                parseKmsConfigFile(readFileSync(path, "utf8"), source, {
                    type: "tenant",
                    tenantId,
                }),
                source,
            );
            const written = await this.kmsTenantConfigService.saveTenantConfig(
                tenantId,
                config,
                { operator: true, fileImport: true },
            );
            if (written) {
                this.logger.log(
                    `[${tenantId}] Imported the tenant's KMS providers from ${path} into the database. The backend no longer reads this file: change the providers with PUT /api/key-chain/providers/config, or through the startup config import (CONFIG_IMPORT_MODE).`,
                );
            }
        } catch (error) {
            // One tenant's file must not stop the startup of the others. The
            // reason never quotes the file, which holds credentials, and is
            // shown to the tenant without the path.
            const reason = reasonOf(error);
            this.logger.error(
                `[${tenantId}] ${path} could not be imported: ${reason}`,
            );
            await this.store.recordFileImportError(tenantId, reason);
        }
    }
}
