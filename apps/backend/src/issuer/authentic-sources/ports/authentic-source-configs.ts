import type { AuthenticSourceConfig } from "../../configuration/issuance/schemas/authentic-source.schema.js";

/** The authentic sources of a tenant's issuance configuration. */
export interface AuthenticSourceConfigs {
    find(
        tenantId: string,
        sourceId: string,
    ): Promise<AuthenticSourceConfig | undefined>;
}

export const AUTHENTIC_SOURCE_CONFIGS = Symbol("AUTHENTIC_SOURCE_CONFIGS");
