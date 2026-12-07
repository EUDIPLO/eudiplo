import type { CredentialConfigVersionData } from "../domain/credential-config-version.js";
import type { CredentialConfiguration } from "../domain/credential-configuration.js";

export const CREDENTIAL_CONFIGURATION_REPOSITORY = Symbol(
    "CREDENTIAL_CONFIGURATION_REPOSITORY",
);

/**
 * Tenant-scoped persistence for credential configurations, shared by
 * configuration management and credential issuance.
 */
export interface CredentialConfigurationRepository {
    /** Lists the tenant's configurations, optionally restricted to `ids`. */
    listForTenant(
        tenantId: string,
        ids?: string[],
    ): Promise<CredentialConfiguration[]>;
    findForTenant(
        tenantId: string,
        id: string,
    ): Promise<CredentialConfiguration | null>;
    /** @throws CredentialConfigurationNotFound */
    getForTenant(
        tenantId: string,
        id: string,
    ): Promise<CredentialConfiguration>;
    /** Whether the tenant has a configuration with this ID, without loading it. */
    existsForTenant(tenantId: string, id: string): Promise<boolean>;
    /**
     * Stores a new configuration and its version `config.version`; never
     * replaces a stored one, also not under concurrent creates of the same
     * ID.
     * @throws ResourceIdTaken when the tenant has a configuration with this ID.
     */
    create(
        config: Partial<CredentialConfiguration> & {
            id: string;
            tenantId: string;
        },
    ): Promise<CredentialConfiguration>;
    /**
     * Stores a configuration, replacing a stored one with the same ID. With
     * `newVersion`, it also stores the content of `config.version` as a new
     * version, in the same transaction.
     * @throws CredentialConfigVersionTaken when a concurrent change stored
     * this version first.
     */
    save(
        config: Partial<CredentialConfiguration> & {
            id: string;
            tenantId: string;
        },
        newVersion?: boolean,
    ): Promise<CredentialConfiguration>;
    /** Deletes the configuration; its versions are kept. */
    deleteForTenant(tenantId: string, id: string): Promise<void>;
    /** Highest stored version of the configuration ID, 0 when it has none. */
    latestVersion(tenantId: string, id: string): Promise<number>;
    /**
     * Stores the content of a configuration's current version unless a
     * version with that number is stored: configurations created before
     * versions were kept get their version row this way.
     */
    ensureVersionStored(config: CredentialConfiguration): Promise<void>;
    /** Every stored version, oldest first; also those of a deleted ID. */
    listVersions(
        tenantId: string,
        id: string,
    ): Promise<CredentialConfigVersionData[]>;
    findVersion(
        tenantId: string,
        id: string,
        version: number,
    ): Promise<CredentialConfigVersionData | null>;
}
