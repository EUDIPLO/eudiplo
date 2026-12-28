import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { z } from "zod";
import { KEY_CHAIN_TYPES } from "../domain/key-chain-import-type.js";
import { KMS_SIGNING_ALGS } from "../domain/signing-algs.js";
import { KeyUsageType } from "../types/key-usage-type.js";

export const RotationPolicyCreateSchema = z
    .object({
        enabled: z
            .boolean()
            .describe("Enable or disable automatic key rotation."),
        intervalDays: z
            .number()
            .min(1)
            .max(3650)
            .optional()
            .describe(
                "Rotation interval in days. Required when `enabled` is true.",
            ),
        certValidityDays: z
            .number()
            .min(1)
            .max(3650)
            .optional()
            .describe(
                "Certificate validity period in days for generated leaf certificates.",
            ),
    })
    .refine((policy) => !policy.enabled || policy.intervalDays !== undefined, {
        message: "intervalDays is required when rotation is enabled.",
        path: ["intervalDays"],
    })
    .describe("Rotation policy used when creating key chains.")
    .strict();

const KeyChainTypeSchema = z.enum(KEY_CHAIN_TYPES);

/** Descriptions shared by the schema and the OpenAPI DTOs. */
export const CREDENTIAL_HEADERS_DESCRIPTIONS = {
    x5u: "Add `x5u`, the URL where EUDIPLO serves the certificate chain of the signing key: a PEM chain in SD-JWT VC (RFC 7515, section 4.1.5), a COSE_X509 chain in the protected header of the mDOC IssuerAuth (RFC 9360), as ETSI TS 119 472-1 requires for QEAA and PuB-EAA. Needs `thumbprint`.",
    thumbprint:
        "Add the SHA-256 thumbprint of the signing certificate: `x5t#S256` in SD-JWT VC (RFC 7515, section 4.1.8), `x5t` in the protected header of the mDOC IssuerAuth (RFC 9360). ISO/IEC 18013-5 (first edition) expects only `alg` in that protected header; its second edition and ETSI TS 119 472-1 add `x5t`.",
    protectedX5chain:
        "Put `x5chain`, the certificate chain, into the protected header of the mDOC IssuerAuth instead of the unprotected header, as ETSI TS 119 472-1 QEAA-6.6.2-04 recommends for QEAA. ISO/IEC 18013-5 places it in the unprotected header: verifiers that read it only there cannot find the chain. SD-JWT VC credentials are not affected.",
    object: "Headers that credentials signed with this attestation key chain carry besides the certificate chain (`x5c`, `x5chain`), which they always carry. Only for usage type `attestation`; SD-JWT VC credentials that use OpenID Federation instead of `x5c` get neither.",
    update: "Replaces the headers credentials signed with this attestation key chain carry besides the certificate chain; `{}` removes them. Only for usage type `attestation`.",
};

export const CredentialHeadersSchema = z
    .object({
        x5u: z
            .boolean()
            .optional()
            .describe(CREDENTIAL_HEADERS_DESCRIPTIONS.x5u),
        thumbprint: z
            .boolean()
            .optional()
            .describe(CREDENTIAL_HEADERS_DESCRIPTIONS.thumbprint),
        protectedX5chain: z
            .boolean()
            .optional()
            .describe(CREDENTIAL_HEADERS_DESCRIPTIONS.protectedX5chain),
    })
    .strict()
    .refine((headers) => !headers.x5u || headers.thumbprint === true, {
        message:
            "x5u needs thumbprint: the thumbprint binds the certificate x5u points at to the signature (RFC 9360, ETSI TS 119 472-1).",
        path: ["thumbprint"],
    })
    .describe(CREDENTIAL_HEADERS_DESCRIPTIONS.object);

/** Only attestation key chains sign credentials. */
const credentialHeadersOnAttestation = {
    check: (value: { usageType?: string; credentialHeaders?: unknown }) =>
        value.credentialHeaders === undefined ||
        value.usageType === KeyUsageType.Attestation,
    message: "credentialHeaders is only allowed for usage type attestation.",
    path: ["credentialHeaders"],
};

export const KeyChainCreateSchema = z
    .object({
        usageType: z
            .enum(KeyUsageType)
            .describe("Key usage category for the key chain."),
        type: KeyChainTypeSchema.describe("Key chain mode."),
        description: z
            .string()
            .optional()
            .describe("Optional key chain description."),
        kmsProvider: z
            .string()
            .optional()
            .describe("Optional KMS provider id for key storage operations."),
        alg: z
            .enum(KMS_SIGNING_ALGS)
            .optional()
            .describe(
                "Signing algorithm, which also selects the curve: ES256 (P-256), ES384 (P-384) or ES512 (P-521). Must be one of the KMS provider's supportedAlgs; defaults to its defaultAlg. Rotation keeps it.",
            ),
        rotationPolicy: RotationPolicyCreateSchema.optional().describe(
            "Optional rotation policy.",
        ),
        credentialHeaders: CredentialHeadersSchema.optional(),
    })
    .describe("Payload for creating a key chain.")
    .strict()
    .refine(credentialHeadersOnAttestation.check, {
        message: credentialHeadersOnAttestation.message,
        path: credentialHeadersOnAttestation.path,
    });

export const EcJwkSchema = z
    .object({
        kty: z.string().describe("Key type (for example EC)."),
        x: z.string().describe("Elliptic curve public x coordinate."),
        y: z.string().describe("Elliptic curve public y coordinate."),
        crv: z.string().describe("Elliptic curve name."),
        d: z.string().describe("Private key value."),
        alg: z.string().optional().describe("Optional algorithm hint."),
        kid: z.string().optional().describe("Optional key identifier."),
    })
    .describe("EC private key in JWK format.")
    .strict();

export const RotationPolicyImportSchema = z
    .object({
        enabled: z
            .boolean()
            .describe("Enable automatic rotation for imported key chains."),
        intervalDays: z
            .number()
            .min(1)
            .max(3650)
            .optional()
            .describe("Rotation interval in days."),
        certValidityDays: z
            .number()
            .min(1)
            .max(3650)
            .optional()
            .describe("Certificate validity period in days."),
    })
    .describe("Rotation policy used when importing key chains.")
    .strict();

export const KeyChainImportSchema = z
    .object({
        id: z
            .string()
            .optional()
            .describe("Optional key chain id. If omitted, one is generated."),
        key: EcJwkSchema.optional().describe(
            "Private key material in JWK format.",
        ),
        keyPem: z
            .string()
            .min(1)
            .optional()
            .describe("PKCS#8 PEM-encoded EC private key material."),
        description: z
            .string()
            .optional()
            .describe("Optional key chain description."),
        usageType: z
            .enum(KeyUsageType)
            .describe("Key usage category for the imported key chain."),
        type: KeyChainTypeSchema.optional().describe(
            "Key chain type. `standalone`: `key` is the signing key and `crt` its chain, leaf first. `internalChain`: `key` is a CA key and the last `crt` entry its CA certificate (created if `crt` is omitted); the import generates a new signing key with a certificate issued by it. Without `type`, `key` is a CA key only if `rotationPolicy.enabled` is true and `crt` is not a single self-signed certificate that is not a CA.",
        ),
        crt: z
            .array(z.string())
            .optional()
            .describe(
                "Optional certificate chain values in PEM or base64 DER.",
            ),
        kmsProvider: z
            .string()
            .optional()
            .describe("Optional KMS provider id."),
        rotationPolicy: RotationPolicyImportSchema.optional().describe(
            "Optional rotation policy for imported key chains.",
        ),
        credentialHeaders: CredentialHeadersSchema.optional(),
    })
    .refine((value) => Boolean(value.key) !== Boolean(value.keyPem), {
        message: "Provide exactly one of key or keyPem.",
        path: ["key"],
    })
    .refine(credentialHeadersOnAttestation.check, {
        message: credentialHeadersOnAttestation.message,
        path: credentialHeadersOnAttestation.path,
    })
    .describe("Payload for importing key chains from JSON configuration.")
    .strict();

const EcPublicJwkSchema = z
    .object({
        kty: z.string(),
        x: z.string(),
        y: z.string(),
        crv: z.string(),
        alg: z.string().optional(),
        kid: z.string().optional(),
    })
    .strict();

const PortableKeySourceSchema = z.discriminatedUnion("type", [
    z
        .object({
            type: z.literal("private-jwk"),
            jwk: EcJwkSchema,
            activeJwk: EcJwkSchema.optional(),
        })
        .strict(),
    z
        .object({
            type: z.literal("external-reference"),
            provider: z.string(),
            externalKeyId: z.string(),
            publicJwk: EcPublicJwkSchema,
            activeExternalKeyId: z.string().optional(),
            activePublicJwk: EcPublicJwkSchema.optional(),
        })
        .strict(),
    z
        .object({
            type: z.literal("required"),
            publicJwk: EcPublicJwkSchema.optional(),
        })
        .strict(),
    z
        .object({
            type: z.literal("regenerate"),
            keyChainType: KeyChainTypeSchema.optional(),
        })
        .strict(),
]);

const PortableRotationPolicySchema = z
    .object({
        enabled: z.boolean(),
        intervalDays: z.number().min(1).max(3650).nullable().optional(),
        certValidityDays: z.number().min(1).max(3650).nullable().optional(),
    })
    .strict();

const PortableKeyChainSpecSchema = z
    .object({
        id: z.string().optional(),
        description: z.string().optional(),
        usageType: z.enum(KeyUsageType),
        type: KeyChainTypeSchema.optional().describe(
            "Key chain type. For a `private-jwk` key source without `activeJwk`, `standalone` makes `jwk` the signing key and `crt` its chain, leaf first; `internalChain` makes `jwk` a CA key and the last `crt` entry its CA certificate (created if `crt` is omitted), and the import generates a new signing key with a certificate issued by it. Without `type`, `jwk` is a CA key only if `rotationPolicy.enabled` is true and `crt` is not a single self-signed certificate that is not a CA. For `regenerate`, it is the type of the new key chain and must equal `keySource.keyChainType` if both are set. For the other key sources, it must match the key chain they describe.",
        ),
        keySource: PortableKeySourceSchema,
        crt: z.array(z.string()).optional(),
        activeCertificate: z
            .string()
            .optional()
            .describe("Active certificate for an internal key chain."),
        kmsProvider: z.string().optional(),
        rotationPolicy: PortableRotationPolicySchema.optional(),
        credentialHeaders: CredentialHeadersSchema.optional(),
    })
    .strict()
    .refine(credentialHeadersOnAttestation.check, {
        message: credentialHeadersOnAttestation.message,
        path: credentialHeadersOnAttestation.path,
    });

const ConfigDocumentMetadataSchema = z
    .object({
        generation: z.number().int().min(1).optional(),
        ownership: z.enum(["unmanaged", "file-managed"]).optional(),
    })
    .strict();

export const KeyChainConfigFileSchema = z.union([
    z.strictObject({
        $schema: z.literal(schemaUrl("KeyChain")),
        metadata: ConfigDocumentMetadataSchema,
        spec: PortableKeyChainSpecSchema,
    }),
    KeyChainImportSchema,
]);

export const RotationPolicyUpdateSchema = z
    .object({
        enabled: z
            .boolean()
            .optional()
            .describe("Optional replacement for rotation enabled flag."),
        intervalDays: z
            .number()
            .min(1)
            .max(3650)
            .optional()
            .describe("Optional replacement for rotation interval in days."),
        certValidityDays: z
            .number()
            .min(1)
            .max(3650)
            .optional()
            .describe(
                "Optional replacement for certificate validity period in days.",
            ),
    })
    .describe("Payload fragment for updating key chain rotation policy.")
    .strict();

export const KeyChainUpdateSchema = z
    .object({
        description: z
            .string()
            .optional()
            .describe("Optional replacement description."),
        rotationPolicy: RotationPolicyUpdateSchema.optional().describe(
            "Optional rotation policy updates.",
        ),
        activeCertificate: z
            .string()
            .optional()
            .describe("Optional active certificate override."),
        credentialHeaders: CredentialHeadersSchema.optional().describe(
            CREDENTIAL_HEADERS_DESCRIPTIONS.update,
        ),
    })
    .describe("Payload for updating key chain metadata and rotation settings.")
    .strict();
