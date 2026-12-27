import { z } from "zod";

/**
 * Credential issuer metadata of an external issuer, limited to the members of
 * `CredentialIssuerMetadataDto`: all others are dropped. Only the members that
 * OpenID4VCI 1.0, Section 12.2.4 requires are required; an optional member of
 * the wrong shape is dropped, since the import does not depend on it.
 */
export const CredentialIssuerMetadataSchema = z.object({
    credential_issuer: z.string(),
    credential_endpoint: z.string(),
    credential_configurations_supported: z.record(
        z.string(),
        z.looseObject({ format: z.string() }),
    ),
    authorization_servers: z.array(z.string()).optional().catch(undefined),
    authorization_server: z.string().optional().catch(undefined),
    notification_endpoint: z.string().optional().catch(undefined),
    batch_credential_issuance: z
        .object({ batch_size: z.number() })
        .optional()
        .catch(undefined),
    display: z.array(z.looseObject({})).optional().catch(undefined),
    status_list_aggregation_endpoint: z.string().optional().catch(undefined),
    credential_response_encryption: z
        .object({
            alg_values_supported: z.array(z.string()),
            enc_values_supported: z.array(z.string()),
            encryption_required: z.boolean(),
        })
        .optional()
        .catch(undefined),
});

export type CredentialIssuerMetadata = z.infer<
    typeof CredentialIssuerMetadataSchema
>;
