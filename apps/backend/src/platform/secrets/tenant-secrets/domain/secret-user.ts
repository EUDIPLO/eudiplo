/** The kinds of resources that hold a field that can name a secret. */
export const SECRET_USER_KINDS = [
    "WebhookEndpoint",
    "AttributeProvider",
    "IssuanceConfig",
    "KmsConfig",
    "Client",
    "Tenant",
] as const;

/** A resource of a tenant that names a secret. */
export interface SecretUser {
    /** The kind of the resource that holds the field. */
    kind: (typeof SECRET_USER_KINDS)[number];
    /**
     * The ID of the webhook endpoint, attribute provider or client, of the
     * authorization server in the issuance configuration, of the KMS
     * provider in the tenant's KMS configuration, or the tenant's ID for its
     * status list publication target.
     */
    id: string;
    /** The resource in a sentence, such as `webhook endpoint 'shop'`. */
    description: string;
}
