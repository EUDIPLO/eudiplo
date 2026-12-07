import type { SecretReference } from "@eudiplo/config-format/config-values.js";
import {
    kmsNamedSecrets,
    kmsReservedFor,
} from "@eudiplo/config-format/secret-fields.js";
import { Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import {
    SECRET_REFERENCES,
    SecretReferences,
} from "../../../platform/secrets/application/secret-references.js";
import {
    fieldKind,
    type SecretUse,
} from "../../../platform/secrets/domain/secret-use.js";
import type { SecretReservations } from "../../../platform/secrets/ports/secret-reservations.js";
import { KmsConfigService } from "./kms-config.service.js";
import { KMS_CONFIG_KIND } from "./kms-credential-references.js";

/**
 * Keeps the secrets of a tenant's own KMS configuration to KMS provider
 * credentials. Only `keys:export` may read or write that configuration, so a
 * client with fewer roles must not get those values by naming the same
 * secret in a field it may write, such as the API key of a webhook endpoint
 * that points at its own server. A credential names its secret as a
 * reference (`${vault:…}`, `${env:VAR}`) or as a placeholder (`${VAR}`).
 *
 * The configuration is loaded from the database before every check of a
 * reference for the tenant (prepare), so a secret is reserved from the
 * moment the configuration names it, also for a webhook stored before and
 * when another process wrote the configuration. Without a loaded
 * configuration, nothing tells which secrets it names: then every reference
 * of the tenant's own namespace is kept to KMS credentials.
 */
@Injectable()
export class KmsSecretReservations implements SecretReservations, OnModuleInit {
    private readonly logger = new Logger(KmsSecretReservations.name);
    /** Tenants whose configuration could not be loaded, until it loads. */
    private readonly unreadable = new Set<string>();

    constructor(
        private readonly kmsConfig: KmsConfigService,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
    ) {}

    /** Before any request: a webhook must not resolve a KMS credential. */
    onModuleInit(): void {
        this.secrets.reserve(this);
    }

    async prepare(tenantId: string): Promise<void> {
        try {
            await this.kmsConfig.getTenantFile(tenantId);
            this.unreadable.delete(tenantId);
        } catch (error) {
            if (!this.unreadable.has(tenantId)) {
                this.unreadable.add(tenantId);
                this.logger.warn(
                    `The KMS configuration of tenant '${tenantId}' cannot be read, so its own secret references are kept to KMS credentials: ${error instanceof Error ? error.message : String(error)}`,
                );
            }
        }
    }

    reservedFor(
        reference: SecretReference,
        { scope, field }: SecretUse,
    ): string | undefined {
        // A KMS credential needs no lookup.
        if (scope.type !== "tenant" || fieldKind(field) === KMS_CONFIG_KIND)
            return undefined;
        const file = this.unreadable.has(scope.tenantId)
            ? undefined
            : this.kmsConfig.loadedTenantFile(scope.tenantId);
        // Not loaded (prepare did not run or failed): keep them all.
        if (file === undefined) return KMS_CONFIG_KIND;
        if (!file) return undefined;
        return kmsReservedFor(kmsNamedSecrets(file), reference, {
            scope,
            field,
        });
    }
}
