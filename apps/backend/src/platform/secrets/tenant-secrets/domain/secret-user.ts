/** The kinds of resources that hold a field that can name a secret. */
export const SECRET_USER_KINDS = [
    "WebhookEndpoint",
    "AttributeProvider",
    "IssuanceConfig",
] as const;

/** A resource of a tenant that names a secret. */
export interface SecretUser {
    /** The kind of the resource that holds the field. */
    kind: (typeof SECRET_USER_KINDS)[number];
    /**
     * The ID of the webhook endpoint or attribute provider, or of the
     * authorization server in the issuance configuration.
     */
    id: string;
    /** The resource in a sentence, such as `webhook endpoint 'shop'`. */
    description: string;
}
