/**
 * Every field that takes a secret, as `<Kind>:<path>` with `*` for a
 * position in a list. A tenant's secret lists the fields that may use it
 * (`uses`) from these.
 */
export const SECRET_FIELDS = [
    "WebhookEndpoint:auth.config.value",
    "AttributeProvider:auth.config.value",
    "IssuanceConfig:authorizationServers.*.upstream.clientSecret",
    "Client:secret",
    "Tenant:statusListPublication.secretAccessKey",
    "KmsConfig:providers.*.vaultToken",
    "KmsConfig:providers.*.secretAccessKey",
    "KmsConfig:providers.*.pin",
    "KmsConfig:providers.*.auth.token",
    "KmsConfig:providers.*.auth.clientSecret",
    "KmsConfig:providers.*.clientSecret",
    "KmsConfig:providers.*.sad",
    "KmsConfig:providers.*.authorizeAuthData.*.value",
] as const;

export type SecretField = (typeof SECRET_FIELDS)[number];
