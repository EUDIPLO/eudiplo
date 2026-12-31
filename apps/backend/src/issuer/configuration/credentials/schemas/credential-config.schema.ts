import {
    CLAIM_FIELD_FORMAT_TYPE_MESSAGE,
    CLAIM_FIELD_FORMATS,
    claimFieldFormatAllowed,
} from "@eudiplo/config-format/claim-formats.js";
import {
    DISPLAY_COLOR_MESSAGE,
    DISPLAY_COLOR_PATTERN,
    DISPLAY_DESCRIPTION_DESCRIPTION,
    DISPLAY_LOCALE_DESCRIPTION,
    DISPLAY_NAME_DESCRIPTION,
    displayColorDescription,
    duplicateDisplayLocaleMessage,
    findDuplicateDisplayLocales,
} from "@eudiplo/config-format/display-entries.js";
import { z } from "zod";
import {
    ACTIVE_CREDENTIALS_REQUIRE_STATUS_MANAGEMENT,
    activeCredentialsLackStatusManagement,
} from "../domain/active-credential-policy.js";
import { MAX_CREDENTIAL_TIME_GRANULARITY_SECONDS } from "../domain/credential-lifetime.js";
import { mdocImageFieldProblems } from "../domain/mdoc-image-elements.js";
import { typeMetadataClaimProblems } from "../domain/type-metadata-claims.js";
import { walletUnitRevocationProblems } from "../domain/wallet-unit-revocation-policy.js";
import {
    AttestationLoS,
    SchemaMetaBindingType,
    SchemaMetaFrameworkType,
} from "../dto/schema-meta-config.schema.js";
import type { ClaimFieldDefinition } from "../utils/types.js";
import { ClaimConstraintsSchema } from "./claim-constraints.schema.js";
import { ClaimSourcesSchema } from "./claim-sources.schema.js";
import { SubjectBindingSchema } from "./subject-binding.schema.js";
import { VctSchema } from "./type-metadata.schema.js";

const FieldDisplaySchema = z
    .object({
        locale: z.string().min(1).describe("Locale tag for the display entry."),
        name: z.string().min(1).describe("Human-readable field name."),
        description: z
            .string()
            .optional()
            .describe("Optional field description for this locale."),
    })
    .describe("Localized display metadata for a claim field.")
    .strict();

const ClaimFieldDefinitionSchema: z.ZodTypeAny = z.lazy(() =>
    z
        .object({
            path: z
                .array(z.union([z.string(), z.number(), z.null()]))
                .describe("Path to this claim inside the credential payload."),
            type: z
                .enum([
                    "string",
                    "number",
                    "integer",
                    "boolean",
                    "object",
                    "array",
                ])
                .describe("Data type of the claim value."),
            format: z
                .enum(CLAIM_FIELD_FORMATS)
                .optional()
                .describe(
                    'JSON Schema format of a "string" claim: "date" for an RFC 3339 full-date (YYYY-MM-DD), "date-time" for an RFC 3339 date-time, "byte" for a base64 or base64url value (not a data URL). Claims that do not match are refused at issuance. mDOC credentials encode the claim as full-date (CBOR tag 1004, RFC 8943), tdate (CBOR tag 0, in UTC with whole seconds) or a byte string (bstr) of the decoded bytes; SD-JWT VC credentials issue the string unchanged. Only allowed with type "string". mDOC image elements (portrait and signature_usual_mark of the mDL, portrait of org.iso.23220.1 and of the PID) require "byte".',
                ),
            defaultValue: z
                .unknown()
                .optional()
                .describe("Optional default value for this field."),
            mandatory: z
                .boolean()
                .optional()
                .describe("Whether the field is required at issuance time."),
            disclosable: z
                .boolean()
                .optional()
                .describe("Whether the claim is selectively disclosable."),
            namespace: z
                .string()
                .optional()
                .describe("Optional namespace for claim grouping."),
            display: z
                .array(FieldDisplaySchema)
                .optional()
                .describe("Localized display metadata for this field."),
            constraints: ClaimConstraintsSchema.optional().describe(
                "Optional JSON Schema 2020-12 validation keywords for the claim value. Only the JSON Schema keywords listed under Constraints in the claims documentation are accepted (validation keywords such as pattern, minLength or enum, subschemas such as items or properties, and annotations); other keys, such as $ref or format (use the field's format instead), are refused.",
            ),
            children: z
                .array(ClaimFieldDefinitionSchema)
                .optional()
                .describe(
                    "Nested child claim definitions for object or array fields.",
                ),
        })
        .describe("Claim field definition.")
        .strict()
        .refine(claimFieldFormatAllowed, {
            path: ["format"],
            message: CLAIM_FIELD_FORMAT_TYPE_MESSAGE,
        }),
);

const KeyAttestationsRequiredSchema = z
    .object({
        key_storage: z
            .array(z.string())
            .optional()
            .describe("Required key storage attestations."),
        user_authentication: z
            .array(z.string())
            .optional()
            .describe("Required user authentication attestations."),
    })
    .describe("Required key attestation capabilities.")
    .strict();

const IaeActionOpenid4vpPresentationSchema = z
    .object({
        type: z
            .literal("openid4vp_presentation")
            .describe("Trigger an OpenID4VP presentation action."),
        label: z
            .string()
            .optional()
            .describe("Optional UI label for the action."),
        presentationConfigId: z
            .string()
            .min(1)
            .describe("Presentation configuration id to execute."),
    })
    .describe("IAE action to request a presentation.")
    .strict();

const IaeActionRedirectToWebSchema = z
    .object({
        type: z
            .literal("redirect_to_web")
            .describe("Trigger a redirect-to-web action."),
        label: z
            .string()
            .optional()
            .describe("Optional UI label for the action."),
        url: z.url().describe("Destination URL for the redirect action."),
        callbackUrl: z
            .url()
            .optional()
            .describe("Optional callback URL after redirect completion."),
        description: z
            .string()
            .optional()
            .describe("Optional action description."),
    })
    .describe("IAE action to redirect to an external web flow.")
    .strict();

const IaeActionAuthenticSourceAuthorizationSchema = z
    .object({
        type: z
            .literal("authentic_source_authorization")
            .describe(
                "The person signs in at an authentic source (ETSI TS 119 478) and authorizes EUDIPLO to verify or retrieve their attributes there.",
            ),
        authenticSourceId: z
            .string()
            .min(1)
            .max(255)
            .describe(
                "ID of the authentic source in `authenticSources` of the issuance configuration.",
            ),
        label: z
            .string()
            .optional()
            .describe("Optional UI label for the action."),
        description: z
            .string()
            .optional()
            .describe("Optional action description."),
    })
    .describe(
        "IAE action in which the person authorizes EUDIPLO at an authentic source. The wallet opens it as a redirect_to_web interaction; it needs an offer of the issuer (issuer_state).",
    )
    .strict();

const PolicyCredentialSchema = z
    .object({
        claims: z
            .array(z.unknown())
            .optional()
            .describe("Claims constraints considered by policy evaluation."),
        credentials: z
            .array(z.unknown())
            .describe(
                "Credential constraints considered by policy evaluation.",
            ),
        credential_sets: z
            .array(z.unknown())
            .optional()
            .describe("Optional credential set constraints."),
    })
    .describe("Credential policy requirement entry.")
    .strict()
    .superRefine((entry, ctx) => validatePolicyCredentialSetIds(entry, ctx));

/**
 * Refuses an id in the `options` of `credential_sets` that names no entry of
 * `credentials`, as OpenID4VP 1.0 §6.2 requires of the DCQL it follows; such
 * an option could never be met, so a wallet would disclose to no relying
 * party. The entries are not validated otherwise, so the check runs only
 * when every `credentials` entry is an object with a string `id`, and only
 * looks at the string ids in options that are arrays.
 */
function validatePolicyCredentialSetIds(
    entry: { credentials: unknown[]; credential_sets?: unknown[] },
    ctx: z.RefinementCtx,
): void {
    const ids = new Set<string>();
    for (const credential of entry.credentials) {
        const id = isRecord(credential) ? credential["id"] : undefined;
        if (typeof id !== "string") {
            return;
        }
        ids.add(id);
    }

    entry.credential_sets?.forEach((credentialSet, setIndex) => {
        const options = isRecord(credentialSet)
            ? credentialSet["options"]
            : undefined;
        if (!Array.isArray(options)) {
            return;
        }
        options.forEach((option, optionIndex) => {
            if (!Array.isArray(option)) {
                return;
            }
            option.forEach((credentialId, idIndex) => {
                if (
                    typeof credentialId === "string" &&
                    !ids.has(credentialId)
                ) {
                    ctx.addIssue({
                        code: "custom",
                        path: [
                            "credential_sets",
                            setIndex,
                            "options",
                            optionIndex,
                            idIndex,
                        ],
                        message: `Unknown credential id '${credentialId}': credential_sets options must reference an id in credentials`,
                    });
                }
            });
        });
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

const AllowListPolicySchema = z
    .object({
        policy: z
            .literal("allowList")
            .describe("Allow-list based policy discriminator."),
        values: z
            .array(z.string())
            .describe("Allowed values for policy checks."),
    })
    .describe("Allow-list disclosure policy.")
    .strict();

const RootOfTrustPolicySchema = z
    .object({
        policy: z
            .literal("rootOfTrust")
            .describe("Root-of-trust policy discriminator."),
        values: z.string().describe("Root-of-trust identifier or reference."),
    })
    .describe("Root-of-trust disclosure policy.")
    .strict();

const NoneTrustPolicySchema = z
    .object({
        policy: z.literal("none").describe("No disclosure policy enforcement."),
    })
    .describe("No disclosure policy.")
    .strict();

const AttestationBasedPolicySchema = z
    .object({
        policy: z
            .literal("attestationBased")
            .describe("Attestation-based policy discriminator."),
        values: z
            .array(PolicyCredentialSchema)
            .describe("Attestation requirements used for policy enforcement."),
    })
    .describe("Attestation-based disclosure policy.")
    .strict();

const SchemaUriEntrySchema = z
    .object({
        credentialConfigId: z
            .string()
            .optional()
            .describe(
                "Optional credential configuration id this schema URI applies to.",
            ),
        format: z
            .string()
            .optional()
            .describe("Optional credential format for this schema URI."),
        uri: z.string().optional().describe("Schema URI reference."),
        meta: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("Optional metadata attached to the schema URI."),
    })
    .describe("Schema URI mapping entry.")
    .strict();

const TrustAuthorityEntrySchema = z
    .object({
        trustListId: z.string().optional().describe("Optional trust list id."),
        frameworkType: z
            .enum(SchemaMetaFrameworkType)
            .optional()
            .describe(
                "Trust framework type. `x509` takes a root certificate in `value` and no `verificationMethod`.",
            ),
        value: z
            .string()
            .optional()
            .describe(
                "Framework-specific authority value, for example the trust list URL for `etsi_tl` or the root certificate (base64 DER or PEM) for `x509`.",
            ),
        verificationMethod: z
            .union([z.record(z.string(), z.unknown()), z.string()])
            .optional()
            .describe("Verification method descriptor."),
    })
    .describe("Trusted authority mapping entry.")
    .strict();

const SchemaMetaConfigSchema = z
    .object({
        id: z
            .string()
            .optional()
            .describe("Optional schema metadata identifier."),
        name: z.string().optional().describe("Optional schema metadata name."),
        version: z.string().describe("Schema metadata version."),
        rulebookURI: z
            .string()
            .optional()
            .describe("Optional rulebook URI reference."),
        attestationLoS: z
            .enum(AttestationLoS)
            .describe("Assurance level for attestation requirements."),
        bindingType: z
            .enum(SchemaMetaBindingType)
            .describe("Subject binding type."),
        schemaURIs: z
            .array(SchemaUriEntrySchema)
            .optional()
            .describe("Optional schema URI entries."),
        trustedAuthorities: z
            .array(TrustAuthorityEntrySchema)
            .optional()
            .describe("Optional trusted authority entries."),
    })
    .describe("Schema metadata configuration.")
    .strict();

const DisplayImageSchema = z
    .object({
        uri: z.string().min(1).describe("Image URI."),
    })
    .describe("Display image reference.")
    .strict();

const DisplayColorSchema = (what: "background" | "text") =>
    z
        .string()
        .regex(new RegExp(DISPLAY_COLOR_PATTERN), DISPLAY_COLOR_MESSAGE)
        .optional()
        .describe(displayColorDescription(what));

const CredentialDisplaySchema = FieldDisplaySchema.extend({
    locale: z.string().min(1).describe(DISPLAY_LOCALE_DESCRIPTION),
    name: z.string().min(1).describe(DISPLAY_NAME_DESCRIPTION),
    description: z
        .string()
        .optional()
        .describe(DISPLAY_DESCRIPTION_DESCRIPTION),
    background_color: DisplayColorSchema("background"),
    text_color: DisplayColorSchema("text"),
    background_image: DisplayImageSchema.optional().describe(
        "Optional background image.",
    ),
    logo: DisplayImageSchema.optional().describe("Optional logo image."),
}).strict();

const CredentialReusePolicyOptionSchema = z
    .object({
        details: z
            .array(
                z.enum([
                    "once_only",
                    "limited_time",
                    "limited-time",
                    "rotating-batch",
                    "per-relying-party",
                ]),
            )
            .min(1),
        batch_size: z.number().int().min(2).optional(),
        reissue_trigger_unused: z.number().int().min(0).optional(),
        reissue_trigger_lifetime_left: z.number().int().min(0).optional(),
    })
    .strict()
    .superRefine((option, context) => {
        const details = new Set(option.details);
        if (
            (details.has("once_only") ||
                details.has("rotating-batch") ||
                details.has("per-relying-party")) &&
            option.batch_size === undefined
        ) {
            context.addIssue({
                code: "custom",
                path: ["batch_size"],
                message: "batch_size is required for this reuse policy",
            });
        }
        if (details.has("once_only")) {
            if (option.reissue_trigger_unused === undefined) {
                context.addIssue({
                    code: "custom",
                    path: ["reissue_trigger_unused"],
                    message: "reissue_trigger_unused is required for once_only",
                });
            } else if (
                option.batch_size !== undefined &&
                option.reissue_trigger_unused >= option.batch_size
            ) {
                context.addIssue({
                    code: "custom",
                    path: ["reissue_trigger_unused"],
                    message: "must be lower than batch_size",
                });
            }
        }
        if (
            (details.has("limited_time") ||
                details.has("limited-time") ||
                details.has("rotating-batch") ||
                details.has("per-relying-party")) &&
            option.reissue_trigger_lifetime_left === undefined
        ) {
            context.addIssue({
                code: "custom",
                path: ["reissue_trigger_lifetime_left"],
                message:
                    "reissue_trigger_lifetime_left is required for this reuse policy",
            });
        }
    });

export const CredentialReusePolicySchema = z
    .object({
        id: z.string().min(1),
        options: z.array(CredentialReusePolicyOptionSchema).optional(),
    })
    .strict()
    .superRefine((policy, context) => {
        if (policy.id === "arf_annex_ii" && !policy.options) {
            context.addIssue({
                code: "custom",
                path: ["options"],
                message: "options is required for arf_annex_ii",
            });
        }
    });

export const ActiveCredentialPolicySchema = z
    .object({
        enabled: z
            .boolean()
            .describe(
                "Ensure a subject has at most one active credential of this configuration.",
            ),
        tracking: z
            .enum(["internal"])
            .optional()
            .describe(
                "How the subject's active credential set is tracked. Only 'internal' (pseudonymous, issuer-side) is currently supported.",
            ),
    })
    .strict()
    .describe(
        "Issuer-side policy limiting the number of simultaneously active credentials per subject.",
    );

export const DeferredApprovalRuleSchema = z
    .object({
        fourEyes: z
            .boolean()
            .optional()
            .describe(
                "Require two approvals by different people. The second approver may not be the person who created the offer.",
            ),
    })
    .strict()
    .describe(
        "Hold every credential of this configuration for approval: issuance is deferred (OID4VCI Section 9) until a person with issuance:approve approves the dataset. Deferred issuance takes exactly one key proof per request.",
    );

const IssuerMetadataCredentialConfigSchema = z
    .object({
        format: z
            .enum(["mso_mdoc", "dc+sd-jwt"])
            .describe("Credential format emitted by this configuration."),
        display: z
            .array(CredentialDisplaySchema)
            .superRefine((display, context) => {
                for (const duplicate of findDuplicateDisplayLocales(display))
                    context.addIssue({
                        code: "custom",
                        path: [duplicate.index, "locale"],
                        message: duplicateDisplayLocaleMessage(duplicate),
                    });
            })
            .describe(
                "Display metadata shown by wallets, one entry per locale.",
            ),
        scope: z
            .string()
            .optional()
            .describe(
                "Optional OAuth scope associated with this credential type.",
            ),
        docType: z.string().optional().describe("Optional mDoc document type."),
        keyAttestationsRequired:
            KeyAttestationsRequiredSchema.optional().describe(
                "Optional key attestation requirements.",
            ),
        proofTypesSupported: z
            .array(z.enum(["jwt", "attestation"]))
            .optional()
            .describe("Supported proof types for issuance requests."),
        credentialReusePolicy: CredentialReusePolicySchema.optional().describe(
            "Optional PID/EAA reuse policy published in credential metadata.",
        ),
    })
    .describe("Credential metadata configuration exposed by issuer metadata.")
    .strict();

const IaeActionSchema = z
    .discriminatedUnion("type", [
        IaeActionOpenid4vpPresentationSchema,
        IaeActionRedirectToWebSchema,
        IaeActionAuthenticSourceAuthorizationSchema,
    ])
    .describe("In-app experience action definitions.");

export const EmbeddedDisclosurePolicySchema = z
    .discriminatedUnion("policy", [
        AttestationBasedPolicySchema,
        NoneTrustPolicySchema,
        AllowListPolicySchema,
        RootOfTrustPolicySchema,
    ])
    .describe("Embedded disclosure policy configuration.");

export const CredentialConfigCreateSchema = z
    .object({
        id: z.string().min(1).describe("Credential configuration identifier."),
        description: z
            .string()
            .nullable()
            .optional()
            .describe("Optional description for operators and tooling."),
        config: IssuerMetadataCredentialConfigSchema.describe(
            "Issuer metadata-facing credential configuration.",
        ),
        fields: z
            .array(ClaimFieldDefinitionSchema)
            .describe("Claim field definitions for credential issuance."),
        attributeProviderId: z
            .string()
            .nullable()
            .optional()
            .describe(
                "Optional attribute provider id used to resolve claim values.",
            ),
        webhookEndpointId: z
            .string()
            .nullable()
            .optional()
            .describe(
                "Webhook endpoint for the events of credentials of this configuration: wallet unit revocation (revokeWithWalletUnit), credential status and deferred transactions. Without it, they go to the webhook endpoint of the offer, as notifications always do.",
            ),
        policyId: z
            .string()
            .min(1)
            .max(255)
            .regex(/^[A-Za-z0-9._-]+$/, {
                message: "may only contain letters, digits, '.', '_' and '-'",
            })
            .nullable()
            .optional()
            .describe(
                "Optional issuance policy (ID) whose rules this configuration must meet; a configuration that contradicts it is rejected. Every credential issued under it carries the policy OID as `credential_policy_oid`, and the session records the policy ID and version.",
            ),
        vct: z
            .union([z.string(), VctSchema, z.null()])
            .optional()
            .describe("Optional VCT value or structured VCT metadata."),
        keyBinding: z
            .boolean()
            .optional()
            .describe("Enable key binding requirements."),
        keyChainId: z
            .string()
            .min(1)
            .optional()
            .describe("Optional key chain id used for credential signing."),
        statusManagement: z
            .boolean()
            .optional()
            .describe("Enable status management for issued credentials."),
        activeCredentials: ActiveCredentialPolicySchema.nullable()
            .optional()
            .describe(
                "Optional issuer-side policy limiting simultaneously active credentials per subject. Requires statusManagement.",
            ),
        revokeWithWalletUnit: z
            .boolean()
            .optional()
            .describe(
                "Revoke issued credentials when a wallet unit attestation they were bound to is revoked: the key attestation of the proof, or the wallet attestation accepted at the token endpoint of the built-in authorization server. Requires statusManagement, and config.keyAttestationsRequired or a wallet attestation required by the built-in authorization server.",
            ),
        iaeActions: z
            .array(IaeActionSchema)
            .nullable()
            .optional()
            .describe(
                "Interactive authorization steps (a presentation or a web flow) that the wallet completes, in order, before the credential is issued.",
            ),
        sdJwtTrustFormat: z
            .enum(["x5c", "federation"])
            .nullable()
            .optional()
            .describe("Trust format used for SD-JWT verification metadata."),
        lifeTime: z.coerce
            .number()
            .int()
            .min(1)
            .optional()
            .describe(
                "Credential lifetime in seconds. The expiry is rounded up to timeGranularity, by default to the full hour.",
            ),
        timeGranularity: z.coerce
            .number()
            .int()
            .min(1)
            .max(MAX_CREDENTIAL_TIME_GRANULARITY_SECONDS)
            .nullable()
            .optional()
            .describe(
                "Granularity in seconds of the credential's time claims, 1 to 3600: the issuance time is rounded down to a multiple of it and the expiry up. Default 3600. A smaller value keeps a short lifeTime exact (1: no rounding), but credentials of one batch, and of requests close together, can then be linked by their times.",
            ),
        schemaMeta: SchemaMetaConfigSchema.nullable()
            .optional()
            .describe("Optional schema metadata and trust bindings."),
        embeddedDisclosurePolicy: EmbeddedDisclosurePolicySchema.nullable()
            .optional()
            .describe("Optional embedded disclosure policy."),
        claimSources: ClaimSourcesSchema.nullable()
            .optional()
            .describe(
                "Optional per-claim source rules: permitted sources in order (attribute providers and authentic sources), maximum age, what happens when no source answers, and verification at an authentic source. Cannot be combined with attributeProviderId. An offer that supplies claims or a claim source replaces the rules for its session.",
            ),
        subjectBinding: SubjectBindingSchema.nullable()
            .optional()
            .describe(
                "Optional check that the claims to issue (from the attribute provider, the offer or a deferred completion) belong to the person whose credential was presented before issuance.",
            ),
        disabled: z
            .boolean()
            .optional()
            .describe(
                "Disable the configuration: it is left out of the issuer metadata, and new offers, the redemption of open offers and refresh tokens of sessions that include it are refused. Wallets that already hold an access token, deferred transactions, notifications and status changes of issued credentials keep working. Default false.",
            ),
        approval: DeferredApprovalRuleSchema.nullable()
            .optional()
            .describe(
                "Optional approval of every credential before it is issued. Without it, credentials are issued without approval.",
            ),
        authorizationServers: z
            .array(z.string().min(1))
            .min(1)
            .max(100)
            .nullable()
            .optional()
            .describe(
                "IDs of the authorization servers of the issuance configuration (authorizationServers[].id) that may authorize this credential. When set, the credential is issued only for an access token of one of them: offers use one of them, authorization requests for the configuration are refused at every other server, and so is the credential request. An ID that names no enabled server allows none. Unset: every authorization server of the tenant.",
            ),
    })
    .strict()
    .superRefine((value, context) => {
        if (
            value.authorizationServers &&
            new Set(value.authorizationServers).size !==
                value.authorizationServers.length
        ) {
            context.addIssue({
                code: "custom",
                path: ["authorizationServers"],
                message: "authorizationServers must not repeat an ID",
            });
        }
        if (activeCredentialsLackStatusManagement(value)) {
            context.addIssue({
                code: "custom",
                path: ["statusManagement"],
                message: ACTIVE_CREDENTIALS_REQUIRE_STATUS_MANAGEMENT,
            });
        }
        if (value.claimSources && value.attributeProviderId) {
            context.addIssue({
                code: "custom",
                path: ["claimSources"],
                message:
                    "claimSources and attributeProviderId cannot be combined: name the attribute provider as a source of the claims it supplies",
            });
        }
        for (const problem of walletUnitRevocationProblems(value)) {
            context.addIssue({ code: "custom", ...problem });
        }
        if (
            value.config.format !== "mso_mdoc" &&
            value.vct &&
            typeof value.vct === "object"
        ) {
            for (const problem of typeMetadataClaimProblems(
                value.fields as ClaimFieldDefinition[] | undefined,
                value.vct.claims,
            )) {
                context.addIssue({
                    code: "custom",
                    path: ["vct", "claims", ...problem.path],
                    message: problem.message,
                });
            }
        }
        if (value.config.format === "mso_mdoc") {
            for (const problem of mdocImageFieldProblems(
                value.fields as ClaimFieldDefinition[] | undefined,
                value.config.docType,
            )) {
                context.addIssue({ code: "custom", ...problem });
            }
        }
    })
    .describe("Payload for creating credential issuance configuration.");
