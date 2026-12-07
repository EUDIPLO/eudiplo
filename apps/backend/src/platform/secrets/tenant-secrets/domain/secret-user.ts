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

/**
 * A stored secret field of a tenant's resource that holds a string: a value
 * or a secret reference such as `${env:…}`.
 */
export interface StoredSecretField {
    /** The kind of the resource that holds the field. */
    kind: SecretUser["kind"] | "Tenant";
    /**
     * The ID of the webhook endpoint or attribute provider, of the
     * authorization server in the issuance configuration, or the tenant's.
     */
    id: string;
    /**
     * The top-level property of the resource's spec that holds the field,
     * such as `auth`: an import that leaves it out keeps the stored value.
     */
    property: string;
    /** The field in a sentence, such as `webhook endpoint 'shop'`. */
    description: string;
    value: string;
}
