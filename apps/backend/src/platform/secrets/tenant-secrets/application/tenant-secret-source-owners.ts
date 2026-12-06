import type { SecretReference } from "@eudiplo/config-format/config-values.js";
import {
    secretIdentity,
    secretSourceIdentity,
} from "../../domain/secret-identity.js";
import type { SecretSourceOwners } from "../../ports/secret-source-owners.js";
import type { TenantSecretRepository } from "../ports/tenant-secret.repository.js";

/**
 * The tenant's secrets that read a source (`env`, `vault`), looked up in the
 * database each time, so a secret another replica stored counts at once.
 */
export class TenantSecretSourceOwners implements SecretSourceOwners {
    constructor(private readonly repo: TenantSecretRepository) {}

    async ownerOf(
        tenantId: string,
        reference: SecretReference,
    ): Promise<string | undefined> {
        const identity = secretIdentity(reference);
        const secrets = await this.repo.listForTenant(tenantId);
        return secrets.find(
            (secret) => secretSourceIdentity(secret.source) === identity,
        )?.id;
    }
}
