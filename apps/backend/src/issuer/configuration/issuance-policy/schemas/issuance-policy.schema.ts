import { z } from "zod";
import { ISSUANCE_MODES } from "../domain/issuance-policy.js";

/**
 * An object identifier in dotted decimal notation (ITU-T X.660): a first arc
 * 0, 1 or 2 and at least one more arc, without leading zeros.
 */
const OID_PATTERN = /^[0-2](\.(0|[1-9]\d*))+$/;

const IdListSchema = z.array(z.string().min(1).max(255)).min(1).max(50);

const IssuancePolicyRulesSchema = z
    .object({
        requiredPresentationConfigId: z
            .string()
            .min(1)
            .max(255)
            .optional()
            .describe(
                "Presentation configuration (and with it the DCQL query) the wallet must complete before issuance. A credential configuration under this policy must list it as an `openid4vp_presentation` step in `iaeActions`.",
            ),
        walletAttestationRequired: z
            .boolean()
            .optional()
            .describe(
                "Require a wallet attestation. The issuance configuration must then require one (`walletAttestationRequired`) at the issuance level and at every enabled authorization server, and may not offer an external authorization server, where EUDIPLO cannot require it.",
            ),
        acceptedWalletProviderTrustListIds: IdListSchema.optional().describe(
            "Managed trust lists (by ID) of the wallet providers whose attestations are accepted. The wallet provider trust lists of the issuance configuration and of every enabled authorization server must be a non-empty subset of them.",
        ),
        keyAttestationRequired: z
            .boolean()
            .optional()
            .describe(
                "Require a key attestation for the holder key. A credential configuration under this policy must set `config.keyAttestationsRequired`.",
            ),
        acceptedKeyStorageLevels: IdListSchema.optional().describe(
            "Accepted key storage levels, for example `iso_18045_high`. A credential configuration under this policy must require key attestations whose `key_storage` is a non-empty subset of them.",
        ),
        maxCredentialLifetimeSeconds: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe(
                "Longest credential lifetime in seconds. A credential configuration under this policy must set `lifeTime` to at most this value.",
            ),
        statusManagementRequired: z
            .boolean()
            .optional()
            .describe(
                "Require status management. A credential configuration under this policy must set `statusManagement: true`.",
            ),
        issuanceMode: z
            .enum(ISSUANCE_MODES)
            .optional()
            .describe(
                "How credentials are issued: `immediate` refuses a credential request that would be deferred, by the attribute provider or a subjectBinding action `defer`, and a credential configuration with `approval`; `deferred` requires an attribute provider, which decides when the credential is ready; `deferred-with-approval` requires `approval` on the credential configuration, so every credential waits for a person with issuance:approve.",
            ),
    })
    .strict()
    .describe(
        "Declarative rules of an issuance policy. Every rule is optional; an absent rule does not restrict anything.",
    );

export const CreateIssuancePolicySchema = z
    .object({
        id: z
            .string()
            .min(1)
            .max(255)
            .regex(/^[A-Za-z0-9._-]+$/, {
                message: "may only contain letters, digits, '.', '_' and '-'",
            })
            .describe(
                "Unique identifier of the issuance policy in the tenant.",
            ),
        oid: z
            .string()
            .max(255)
            .regex(OID_PATTERN, {
                message:
                    "must be an object identifier in dotted decimal notation, such as 1.2.3.4",
            })
            .describe(
                "Object identifier of the published policy. Every credential issued under the policy carries it as `credential_policy_oid`.",
            ),
        description: z
            .string()
            .min(1)
            .max(1000)
            .optional()
            .nullable()
            .describe("Optional description of the policy."),
        rules: IssuancePolicyRulesSchema,
    })
    .describe(
        "An issuance policy: an OID and the declarative rules that every credential configuration referencing it (`policyId`) must satisfy. EUDIPLO keeps a version number that increases with every change of the OID or the rules.",
    )
    .strict();

export const UpdateIssuancePolicySchema = CreateIssuancePolicySchema.omit({
    id: true,
})
    .partial()
    .describe("Payload for partially updating an issuance policy.")
    .strict();

export type CreateIssuancePolicy = z.infer<typeof CreateIssuancePolicySchema>;
export type UpdateIssuancePolicy = z.infer<typeof UpdateIssuancePolicySchema>;
