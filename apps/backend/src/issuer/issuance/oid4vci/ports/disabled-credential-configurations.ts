export const DISABLED_CREDENTIAL_CONFIGURATIONS = Symbol(
    "DISABLED_CREDENTIAL_CONFIGURATIONS",
);

/** Which credential configurations of a tenant are disabled. */
export interface DisabledCredentialConfigurations {
    /** The IDs among `ids` whose configuration is disabled. */
    disabledAmong(tenantId: string, ids: readonly string[]): Promise<string[]>;
}

/** No configuration is disabled; for callers without configurations. */
export const NONE_DISABLED: DisabledCredentialConfigurations = {
    disabledAmong: async () => [],
};
