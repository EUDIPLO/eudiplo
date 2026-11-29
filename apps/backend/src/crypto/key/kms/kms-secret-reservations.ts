import {
    parseSecretReference,
    type SecretReference,
} from "@eudiplo/config-format/config-values.js";
import { Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import {
    SECRET_REFERENCES,
    SecretReferences,
} from "../../../platform/secrets/application/secret-references.js";
import { secretIdentity } from "../../../platform/secrets/domain/secret-identity.js";
import {
    fieldKind,
    type SecretUse,
} from "../../../platform/secrets/domain/secret-use.js";
import type { SecretReservations } from "../../../platform/secrets/ports/secret-reservations.js";
import type { KmsConfig } from "../schemas/kms-config.schema.js";
import { KmsConfigService } from "./kms-config.service.js";
import {
    KMS_CONFIG_KIND,
    kmsCredentials,
} from "./kms-credential-references.js";
import { placeholderNames } from "./kms-identifier-placeholders.js";

/** The secrets a credential value names: references and placeholders. */
function namedSecrets(value: string): string[] {
    const parsed = parseSecretReference(value);
    if (parsed?.ok) return [secretIdentity(parsed.reference)];
    // A placeholder, `${VAR}` or `${VAR:default}`, reads the same variable
    // as ${env:VAR}.
    return placeholderNames(value).map((name) => `env:${name}`);
}

/**
 * Keeps the secrets of a tenant's `kms.json` to KMS provider credentials.
 * Only `keys:export` may read or write that file, so a client with fewer
 * roles must not get those values by naming the same secret in a field it
 * may write, such as the API key of a webhook endpoint that points at its
 * own server. A credential names its secret as a reference
 * (`${vault:…}`, `${env:VAR}`) or as a placeholder (`${VAR}`,
 * `${VAR:default}`).
 *
 * The file is read when a reference is checked, so a secret is reserved
 * from the moment the file names it, also for a webhook stored before.
 * While the file cannot be read, nothing tells which secrets it names:
 * then every reference of the tenant's own namespace is kept to KMS
 * credentials until the file loads again.
 */
@Injectable()
export class KmsSecretReservations implements SecretReservations, OnModuleInit {
    private readonly logger = new Logger(KmsSecretReservations.name);
    /** Tenants whose unreadable kms.json was logged, until it loads again. */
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

    reservedFor(
        reference: SecretReference,
        { scope, field }: SecretUse,
    ): string | undefined {
        // A KMS credential needs no lookup: the file is read per check.
        if (scope.type !== "tenant" || fieldKind(field) === KMS_CONFIG_KIND)
            return undefined;
        let file: KmsConfig | null;
        try {
            file = this.kmsConfig.getTenantFile(scope.tenantId);
        } catch (error) {
            if (!this.unreadable.has(scope.tenantId)) {
                this.unreadable.add(scope.tenantId);
                this.logger.warn(
                    `The kms.json of tenant '${scope.tenantId}' cannot be read, so its own secret references are kept to KMS credentials: ${error instanceof Error ? error.message : String(error)}`,
                );
            }
            return KMS_CONFIG_KIND;
        }
        this.unreadable.delete(scope.tenantId);
        if (!file) return undefined;
        const wanted = secretIdentity(reference);
        const named = file.providers.some((provider) =>
            kmsCredentials(provider).some(({ value }) =>
                namedSecrets(value).includes(wanted),
            ),
        );
        return named ? KMS_CONFIG_KIND : undefined;
    }
}
