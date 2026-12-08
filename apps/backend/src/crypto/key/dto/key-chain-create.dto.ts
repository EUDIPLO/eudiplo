import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import {
    KMS_SIGNING_ALGS,
    type KmsSigningAlg,
} from "../domain/signing-algs.js";
import {
    CREDENTIAL_HEADERS_DESCRIPTIONS,
    CredentialHeadersSchema,
    KeyChainCreateSchema,
    RotationPolicyCreateSchema,
} from "../schemas/key-chain.schema.js";
import { KeyUsageType } from "../types/key-usage-type.js";

/**
 * DTO for rotation policy configuration.
 */
export class RotationPolicyCreateDto extends createZodDto(
    RotationPolicyCreateSchema,
) {
    @ApiProperty({
        description: "Whether automatic key rotation is enabled.",
        default: false,
    })
    enabled!: boolean;

    @ApiPropertyOptional({
        description:
            "Rotation interval in days. Required when enabled is true.",
        example: 90,
        minimum: 1,
        maximum: 3650,
    })
    intervalDays?: number;

    @ApiPropertyOptional({
        description: "Certificate validity in days. Defaults to 365.",
        example: 365,
        minimum: 1,
        maximum: 3650,
    })
    certValidityDays?: number;
}

/**
 * Headers that credentials signed with an attestation key chain carry
 * besides the certificate chain (`x5c`, `x5chain`), which they always carry.
 */
export class CredentialHeadersDto extends createZodDto(
    CredentialHeadersSchema,
) {
    @ApiPropertyOptional({
        description: CREDENTIAL_HEADERS_DESCRIPTIONS.x5u,
        default: false,
    })
    x5u?: boolean;

    @ApiPropertyOptional({
        description: CREDENTIAL_HEADERS_DESCRIPTIONS.thumbprint,
        default: false,
    })
    thumbprint?: boolean;

    @ApiPropertyOptional({
        description: CREDENTIAL_HEADERS_DESCRIPTIONS.protectedX5chain,
        default: false,
    })
    protectedX5chain?: boolean;
}

/**
 * Key chain type determines the structure of the key chain.
 */
export enum KeyChainType {
    /** Single key with self-signed certificate */
    Standalone = "standalone",
    /** Internal CA + signing key with CA-signed certificate */
    InternalChain = "internalChain",
}

/**
 * DTO for creating a new key chain.
 *
 * A key chain is a unified object that represents a complete signing key setup:
 * - For standalone type: A single key with a self-signed certificate
 * - For internalChain type: An internal root CA + signing key with CA-signed certificate
 */
export class KeyChainCreateDto extends createZodDto(KeyChainCreateSchema) {
    @ApiProperty({
        description:
            "Usage type determines the purpose of this key chain (access, attestation, etc.).",
        enum: KeyUsageType,
        example: "attestation",
    })
    usageType!: KeyUsageType;

    @ApiProperty({
        description: "Type of key chain to create.",
        enum: KeyChainType,
        example: "internalChain",
    })
    type!: KeyChainType;

    @ApiPropertyOptional({
        description: "Human-readable description for the key chain.",
        example: "Production credential signing key",
    })
    description?: string;

    @ApiPropertyOptional({
        description:
            "KMS provider to use (defaults to the configured default provider).",
        example: "vault",
    })
    kmsProvider?: string;

    @ApiPropertyOptional({
        description:
            "Signing algorithm, which also selects the curve: ES256 (P-256), ES384 (P-384) or ES512 (P-521). Must be one of the KMS provider's supportedAlgs; defaults to its defaultAlg. Rotation keeps it. Wallets are only required to support ES256 (HAIP).",
        enum: KMS_SIGNING_ALGS,
        example: "ES256",
    })
    alg?: KmsSigningAlg;

    @ApiPropertyOptional({
        description:
            "Rotation policy configuration. Only applicable for the signing key (root CA never rotates).",
        type: RotationPolicyCreateDto,
    })
    rotationPolicy?: RotationPolicyCreateDto;

    @ApiPropertyOptional({
        description: CREDENTIAL_HEADERS_DESCRIPTIONS.object,
        type: CredentialHeadersDto,
    })
    credentialHeaders?: CredentialHeadersDto;
}
