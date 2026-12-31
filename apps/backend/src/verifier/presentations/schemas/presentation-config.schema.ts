import { z } from "zod";
import { isSerializedWebOrigin } from "../../../shared/domain/web-origin.js";
import { PresentationRegistrationCertificateSchema } from "../dto/registration-certificate.dto.js";
import { PresentationRedirectUriSchema } from "./presentation-redirect-uri.schema.js";

const CredentialIdSchema = z
    .string()
    .min(1)
    .regex(/^[A-Za-z0-9_-]+$/, {
        message:
            "Credential id must contain only alphanumeric, underscore (_), or hyphen (-) characters",
    });

const TenantUrlPlaceholderSchema = z
    .string()
    .regex(/^<TENANT_URL>(?:\/.*)?$/, "expected a URL");

const TrustListUrlSchema = z.union([z.url(), TenantUrlPlaceholderSchema]);

const LoteRefSchema = z
    .object({
        format: z
            .literal("lote")
            .optional()
            .describe(
                "Format of the list: a List of Trusted Entities (ETSI TS 119 602) as JWT. Default.",
            ),
        trustListId: z
            .string()
            .optional()
            .describe("Optional trust list id reference."),
        url: TrustListUrlSchema.optional().describe(
            "Optional trust list URL reference.",
        ),
        verifierKey: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("Optional verifier key material."),
        verifierX509Der: z
            .string()
            .optional()
            .describe("Optional verifier certificate in DER/base64 form."),
    })
    .describe(
        "Reference to a List of Trusted Entities (ETSI TS 119 602) used for authority verification.",
    )
    .strict();

const Base64CertificateSchema = z
    .string()
    .trim()
    .min(1)
    .regex(/^[A-Za-z0-9+/\s]+={0,2}$/, "expected a base64 DER certificate");

const TrustedListRefSchema = z
    .object({
        format: z
            .literal("trusted-list")
            .describe(
                "Format of the list: an ETSI TS 119 612 Trusted List or list of trusted lists as XML.",
            ),
        url: TrustListUrlSchema.describe(
            "URL of the Trusted List, or of a list of trusted lists (LOTL) whose national lists are followed.",
        ),
        signingCertificates: z
            .array(Base64CertificateSchema)
            .min(1)
            .describe(
                "Base64 DER certificates one of which must have signed the list: for a list of trusted lists, the signing certificates its operator publishes; for a national list, its scheme operator certificates.",
            ),
        schemeTerritories: z
            .array(z.string().trim().min(1))
            .min(1)
            .optional()
            .describe(
                "For a list of trusted lists: the SchemeTerritory values of the national lists to follow, such as DE. All when absent.",
            ),
    })
    .describe(
        "Reference to an ETSI TS 119 612 Trusted List whose granted qualified services for the issuance of QEAAs are trusted.",
    )
    .strict();

const TrustListRefSchema = z
    .union([LoteRefSchema, TrustedListRefSchema])
    .describe("Reference to a trust list used for authority verification.");

const TrustedAuthorityQueryEtsiTlSchema = z
    .object({
        type: z
            .literal("etsi_tl")
            .describe(
                "Trusted authority type discriminator for ETSI trust lists.",
            ),
        values: z
            .array(TrustListRefSchema)
            .describe("Trust list references for ETSI TL verification."),
    })
    .describe("ETSI trusted authority query.")
    .strict();

const TrustedAuthorityQueryOpenIdFederationSchema = z
    .object({
        type: z
            .literal("openid_federation")
            .describe(
                "Trusted authority type discriminator for OpenID Federation.",
            ),
        values: z
            .array(z.string())
            .describe("OpenID Federation authority identifiers."),
    })
    .describe("OpenID Federation trusted authority query.")
    .strict();

const ClaimsQuerySchema = z
    .object({
        id: z.string().optional().describe("Optional claim query id."),
        path: z
            .array(z.union([z.string(), z.number()]))
            .describe("Path to the claim value in presented credentials."),
        values: z
            .array(z.union([z.string(), z.number().int(), z.boolean()]))
            .min(1)
            .optional()
            .describe(
                "Optional allowed values for the claim. A disclosed value must equal one of them in type and value.",
            ),
    })
    .describe("Claim query constraint.")
    .strict();

const MsoMdocClaimsQuerySchema = ClaimsQuerySchema.extend({
    intent_to_retain: z
        .boolean()
        .optional()
        .describe("Whether relying party intends to retain the claim."),
}).strict();

const CredentialQueryBaseSchema = z
    .object({
        id: CredentialIdSchema.describe("Credential query identifier."),
        multiple: z
            .boolean()
            .optional()
            .describe("Allow multiple matching credentials."),
        claim_sets: z
            .array(z.array(z.string()))
            .optional()
            .describe("Optional claim set constraints."),
        trusted_authorities: z
            .array(
                z.discriminatedUnion("type", [
                    TrustedAuthorityQueryEtsiTlSchema,
                    TrustedAuthorityQueryOpenIdFederationSchema,
                ]),
            )
            .optional()
            .describe("Optional trusted authority constraints."),
    })
    .describe("Base credential query structure.")
    .strict();

function validateClaimSets(
    credential: z.infer<typeof CredentialQueryBaseSchema> & {
        claims?: Array<{ id?: string }>;
    },
    ctx: z.RefinementCtx,
) {
    if (!credential.claim_sets || credential.claim_sets.length === 0) {
        return;
    }

    const claimsById = new Map<string, number>();
    for (const [index, claim] of (credential.claims ?? []).entries()) {
        if (typeof claim.id !== "string" || claim.id.trim() === "") {
            continue;
        }

        const previousIndex = claimsById.get(claim.id);
        if (previousIndex !== undefined) {
            ctx.addIssue({
                code: "custom",
                path: ["claims", index, "id"],
                message: `Duplicate claim id '${claim.id}' already used at claims[${previousIndex}]`,
            });
            continue;
        }

        claimsById.set(claim.id, index);
    }

    if (claimsById.size === 0) {
        ctx.addIssue({
            code: "custom",
            path: ["claim_sets"],
            message:
                "claim_sets requires at least one claim with an id in claims",
        });
        return;
    }

    credential.claim_sets.forEach((claimSet, setIndex) => {
        claimSet.forEach((claimId, claimIndex) => {
            if (!claimsById.has(claimId)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["claim_sets", setIndex, claimIndex],
                    message: `claim_sets references unknown claim id '${claimId}' for credential '${credential.id}'`,
                });
            }
        });
    });
}

const CredentialQueryDcSdJwtSchema = CredentialQueryBaseSchema.extend({
    format: z.literal("dc+sd-jwt").describe("Credential format discriminator."),
    meta: z
        .object({
            vct_values: z
                .array(z.string())
                .min(1)
                .describe("Accepted VCT values."),
        })
        .describe("Format-specific metadata for dc+sd-jwt queries.")
        .strict(),
    claims: z
        .array(ClaimsQuerySchema)
        .optional()
        .describe("Optional claim-level constraints."),
})
    .strict()
    .superRefine((credential, ctx) => validateClaimSets(credential, ctx));

const CredentialQueryMsoMdocSchema = CredentialQueryBaseSchema.extend({
    format: z.literal("mso_mdoc").describe("Credential format discriminator."),
    meta: z
        .object({
            doctype_value: z
                .string()
                .min(1)
                .describe("Expected mDoc doctype value."),
        })
        .describe("Format-specific metadata for mso_mdoc queries.")
        .strict(),
    claims: z
        .array(MsoMdocClaimsQuerySchema)
        .optional()
        .describe("Optional mDoc claim-level constraints."),
})
    .strict()
    .superRefine((credential, ctx) => validateClaimSets(credential, ctx));

const CredentialSetQuerySchema = z
    .object({
        options: z
            .array(z.array(z.string()).min(1))
            .min(1)
            .describe("Alternative credential query id combinations."),
        required: z
            .boolean()
            .optional()
            .describe("Whether this credential set is mandatory."),
    })
    .describe("Credential set query constraints.")
    .strict();

export const DCQLSchema = z
    .object({
        credentials: z
            .array(
                z.discriminatedUnion("format", [
                    CredentialQueryDcSdJwtSchema,
                    CredentialQueryMsoMdocSchema,
                ]),
            )
            .min(1)
            .describe("Credential queries requested by the verifier."),
        credential_sets: z
            .array(CredentialSetQuerySchema)
            .optional()
            .describe("Optional higher-level credential set requirements."),
    })
    .describe("Digital Credential Query Language payload.")
    .strict()
    .superRefine((dcql, ctx) => {
        const seen = new Map<string, number>();

        dcql.credentials.forEach((credential, index) => {
            const firstIndex = seen.get(credential.id);
            if (firstIndex !== undefined) {
                ctx.addIssue({
                    code: "custom",
                    path: ["credentials", index, "id"],
                    message: `Duplicate credential id '${credential.id}' already used at credentials[${firstIndex}]`,
                });
                return;
            }

            seen.set(credential.id, index);
        });

        // Every option entry references a credential query by id (OID4VP
        // 1.0 §6.2); an unknown id makes the option impossible to satisfy.
        dcql.credential_sets?.forEach((credentialSet, setIndex) => {
            credentialSet.options.forEach((option, optionIndex) => {
                option.forEach((credentialId, idIndex) => {
                    if (!seen.has(credentialId)) {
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
    });

export const TransactionDataSchema = z
    .object({
        type: z.string().describe("Transaction data type identifier."),
        credential_ids: z
            .array(z.string())
            .describe("Credential query ids this transaction data applies to."),
        payload: z
            .unknown()
            .optional()
            .describe(
                "Transaction details. Required for TS12 SCA transaction data.",
            ),
    })
    .describe("Transaction data request descriptor.")
    .catchall(z.unknown())
    .superRefine((transactionData, ctx) => {
        if (!transactionData.type.startsWith("urn:eudi:sca:")) {
            return;
        }

        if (!isTs12TransactionDataType(transactionData.type)) {
            ctx.addIssue({
                code: "custom",
                path: ["type"],
                message: "Unsupported TS12 transaction data type.",
            });
        }

        validateTs12TransactionPayload(transactionData, ctx);
    });

function validateTs12TransactionPayload(
    transactionData: Record<string, unknown>,
    ctx: z.RefinementCtx,
): void {
    if (
        !transactionData.payload ||
        typeof transactionData.payload !== "object" ||
        Array.isArray(transactionData.payload)
    ) {
        ctx.addIssue({
            code: "custom",
            path: ["payload"],
            message: "TS12 transaction data requires an object payload.",
        });
        return;
    }

    const payload = transactionData.payload as Record<string, unknown>;
    const requireString = (field: string) => {
        if (typeof payload[field] !== "string" || !payload[field]) {
            ctx.addIssue({
                code: "custom",
                path: ["payload", field],
                message: `TS12 ${transactionData.type} requires payload.${field}.`,
            });
        }
    };

    requireString("transaction_id");

    if (transactionData.type === "urn:eudi:sca:payment:1") {
        validateTs12PaymentPayload(payload, ctx);
    }

    if (transactionData.type === "urn:eudi:sca:login_risk_transaction:1") {
        requireString("action");
    }
}

function validateTs12PaymentPayload(
    payload: Record<string, unknown>,
    ctx: z.RefinementCtx,
): void {
    const payee = payload.payee;
    if (!payee || typeof payee !== "object" || Array.isArray(payee)) {
        ctx.addIssue({
            code: "custom",
            path: ["payload", "payee"],
            message: "TS12 payment requires a payee object.",
        });
    } else {
        const payeeRecord = payee as Record<string, unknown>;
        for (const field of ["name", "id"]) {
            if (typeof payeeRecord[field] !== "string" || !payeeRecord[field]) {
                ctx.addIssue({
                    code: "custom",
                    path: ["payload", "payee", field],
                    message: `TS12 payment requires payee.${field}.`,
                });
            }
        }
    }
    if (!/^[A-Z]{3}$/.test(String(payload.currency ?? ""))) {
        ctx.addIssue({
            code: "custom",
            path: ["payload", "currency"],
            message: "TS12 payment requires a three-letter uppercase currency.",
        });
    }
    if (typeof payload.amount !== "number") {
        ctx.addIssue({
            code: "custom",
            path: ["payload", "amount"],
            message: "TS12 payment requires a numeric amount.",
        });
    }
}

function isTs12TransactionDataType(type: string): boolean {
    return [
        "urn:eudi:sca:payment:1",
        "urn:eudi:sca:login_risk_transaction:1",
        "urn:eudi:sca:account_access:1",
        "urn:eudi:sca:emandate:1",
    ].includes(type);
}

const PresentationAttachmentSchema = z
    .object({
        format: z.string().describe("Attachment format identifier."),
        data: z.unknown().describe("Attachment payload."),
        credential_ids: z
            .array(z.string())
            .optional()
            .describe(
                "Optional credential query ids bound to this attachment.",
            ),
    })
    .describe("Additional presentation attachment.")
    .strict();

export const PresentationConfigCreateSchema = z
    .object({
        id: z
            .string()
            .min(1)
            .describe("Presentation configuration identifier."),
        description: z
            .string()
            .nullable()
            .optional()
            .describe("Optional presentation configuration description."),
        lifeTime: z.coerce
            .number()
            .int()
            .min(1)
            .optional()
            .describe("Presentation request lifetime in seconds."),
        skewSeconds: z.coerce
            .number()
            .int()
            .min(0)
            .optional()
            .describe("Clock skew tolerance in seconds."),
        statusCheckMode: z
            .enum(["strict", "best_effort", "disabled"])
            .optional()
            .describe("Revocation/status check mode."),
        dcql_query: DCQLSchema.describe(
            "DCQL query defining requested credentials and claims.",
        ),
        transaction_data: z
            .array(TransactionDataSchema)
            .nullable()
            .optional()
            .describe("Optional transaction data descriptors."),
        registration_cert: PresentationRegistrationCertificateSchema.nullable()
            .optional()
            .describe(
                "Registration certificate from a registrar, with the purpose and privacy policy it is requested with.",
            ),
        webhookEndpointId: z
            .string()
            .nullable()
            .optional()
            .describe(
                "Optional webhook endpoint id for presentation callbacks.",
            ),
        attached: z
            .array(PresentationAttachmentSchema)
            .nullable()
            .optional()
            .describe(
                "Optional attachments included with presentation requests.",
            ),
        redirectUri: PresentationRedirectUriSchema.nullable()
            .optional()
            .describe(
                "Redirect URI after presentation completion: absolute URI with any scheme except javascript, data, vbscript, file, blob and about. {sessionId} is replaced with the session ID; an empty string means no redirect.",
            ),
        accessKeyChainId: z
            .string()
            .nullable()
            .optional()
            .describe(
                "Optional key chain id for access token/auth operations.",
            ),
        allowedOrigins: z
            .array(
                z
                    .string()
                    .regex(
                        // Also in the published JSON Schema: lower-case host
                        // or IP address, a port only if it is not the default
                        // (443, 80), spelled out without lookahead so that
                        // RE2-based validators accept the pattern
                        /^(?:https:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::(?:[1-9]|[1-9][0-9]|[1-35-9][0-9]{2}|4[0-35-9][0-9]|44[0-24-9]|[1-9][0-9]{3,4}))?|http:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::(?:[1-9]|[1-79][0-9]|8[1-9]|[1-9][0-9]{2,4}))?)$/,
                        "expected an origin such as https://shop.example",
                    )
                    .refine(isSerializedWebOrigin, {
                        message:
                            "expected an origin in serialized form: lower-case host, no default port, path or trailing slash",
                    }),
            )
            .max(100)
            .nullable()
            .optional()
            .describe(
                "Origins (http(s)://host[:port]) of the web pages allowed to request this presentation over the Digital Credentials API. When set, dc-api and iso-18013-7 offers are refused for any other expected_origin, and an offer without expected_origin uses the only listed origin. Unset: any expected_origin is accepted. Not used for uri requests.",
            ),
        readerAuth: z
            .boolean()
            .nullable()
            .optional()
            .describe(
                "Whether reader authentication is required for mDoc requests.",
            ),
        allowUntrustedIssuers: z
            .boolean()
            .optional()
            .describe(
                "Accept DCQL credential queries without trusted_authorities. Credentials of such queries are verified without checking their issuer: any issuer with a valid signature is accepted. For development and interoperability tests only. Defaults to false.",
            ),
        allowOverasking: z
            .boolean()
            .optional()
            .describe(
                "Attach a registration certificate (registration_cert.jwt) that does not authorize every credential the DCQL query requests: the overasking check is skipped, the certificate's other checks still apply. Without a registration certificate it has no effect. For development and interoperability tests only. Defaults to false.",
            ),
        dropUnrequestedClaims: z
            .boolean()
            .optional()
            .describe(
                "Drop the claims a wallet presents beyond what the DCQL query requests before the result is stored and published; the presentation is still accepted. Raw tokens requested with includeRawTokensFor are not changed. Defaults to false: every presented claim is returned.",
            ),
    })
    .describe("Payload for creating presentation verifier configuration.")
    .strict();

export const PresentationConfigUpdateSchema =
    PresentationConfigCreateSchema.partial()
        .describe("Payload for updating presentation verifier configuration.")
        .strict();
