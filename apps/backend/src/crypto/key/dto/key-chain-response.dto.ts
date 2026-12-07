import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
    KMS_SIGNING_ALGS,
    type KmsSigningAlg,
} from "../domain/signing-algs.js";
import { CREDENTIAL_HEADERS_DESCRIPTIONS } from "../schemas/key-chain.schema.js";
import { KeyUsageType } from "../types/key-usage-type.js";
import { CredentialHeadersDto, KeyChainType } from "./key-chain-create.dto.js";

/**
 * Certificate info in the response.
 */
export class CertificateInfoDto {
    @ApiProperty({
        description: "Certificate in PEM format.",
    })
    pem!: string;

    @ApiPropertyOptional({
        description: "Certificate subject (CN).",
    })
    subject?: string;

    @ApiPropertyOptional({
        description: "Certificate issuer (CN).",
    })
    issuer?: string;

    @ApiPropertyOptional({
        description: "Certificate not before date.",
    })
    notBefore?: Date;

    @ApiPropertyOptional({
        description: "Certificate not after date.",
    })
    notAfter?: Date;

    @ApiPropertyOptional({
        description: "Serial number.",
    })
    serialNumber?: string;
}

/**
 * Public key of a key chain as a JWK (RFC 7517). Holds the public key
 * parameters, never private members such as `d`.
 */
export class PublicKeyInfoDto {
    @ApiProperty({
        description: "Key type (e.g., EC).",
        example: "EC",
    })
    kty!: string;

    @ApiPropertyOptional({
        description: "Key algorithm (e.g., ES256).",
        example: "ES256",
    })
    alg?: string;

    @ApiPropertyOptional({
        description: "Key ID.",
    })
    kid?: string;

    @ApiPropertyOptional({
        description: "Curve (for EC and OKP keys).",
        example: "P-256",
    })
    crv?: string;

    @ApiPropertyOptional({
        description:
            "Public key coordinate (base64url): x coordinate for EC keys, public key for OKP keys.",
        example: "pmn8SKQKZ0t2zFlrUXzJaJwwQ0WnQxcSYoS_D6ZSGho",
    })
    x?: string;

    @ApiPropertyOptional({
        description: "y coordinate (base64url, for EC keys).",
        example: "rMd9JTAovcOI_OvOXWCWZ1yVZieVYK2UgvB2IPuSk2o",
    })
    y?: string;

    @ApiPropertyOptional({
        description: "Modulus (base64url, for RSA keys).",
    })
    n?: string;

    @ApiPropertyOptional({
        description: "Public exponent (base64url, for RSA keys).",
        example: "AQAB",
    })
    e?: string;
}

/**
 * Rotation policy in the response.
 */
export class RotationPolicyResponseDto {
    @ApiProperty({
        description: "Whether automatic key rotation is enabled.",
    })
    enabled!: boolean;

    @ApiPropertyOptional({
        description: "Rotation interval in days.",
    })
    intervalDays?: number;

    @ApiPropertyOptional({
        description: "Certificate validity in days.",
    })
    certValidityDays?: number;

    @ApiPropertyOptional({
        description: "Next scheduled rotation date.",
    })
    nextRotationAt?: Date;
}

/**
 * A signing key a rotation replaced, still published so that what it signed
 * keeps verifying.
 */
export class RetiredKeyInfoDto {
    @ApiPropertyOptional({
        description:
            "Key ID. Pass it to `DELETE /api/key-chain/{id}/retired-keys/{kid}` to stop publishing the key.",
    })
    kid?: string;

    @ApiProperty({
        description: "Public key.",
        type: PublicKeyInfoDto,
    })
    publicKey!: PublicKeyInfoDto;

    @ApiProperty({
        description: "When the key was replaced.",
    })
    retiredAt!: Date;

    @ApiProperty({
        description:
            "End of the key's certificate chain: until then the key stays published.",
    })
    expiresAt!: Date;
}

/**
 * Response DTO for a key chain.
 */
export class KeyChainResponseDto {
    @ApiProperty({
        description: "Unique identifier for the key chain.",
    })
    id!: string;

    @ApiProperty({
        description: "Usage type of the key chain.",
        enum: KeyUsageType,
    })
    usageType!: KeyUsageType;

    @ApiProperty({
        description: "Type of key chain (standalone or internalChain).",
        enum: KeyChainType,
    })
    type!: KeyChainType;

    @ApiPropertyOptional({
        description: "Human-readable description.",
    })
    description?: string;

    @ApiProperty({
        description: "KMS provider used for this key chain.",
    })
    kmsProvider!: string;

    @ApiPropertyOptional({
        description:
            "Signing algorithm of the active key, following its curve: ES256 (P-256), ES384 (P-384) or ES512 (P-521). Absent for keys on other curves.",
        enum: KMS_SIGNING_ALGS,
        example: "ES256",
    })
    alg?: KmsSigningAlg;

    @ApiPropertyOptional({
        description: "Root CA certificate (only for internalChain type).",
        type: CertificateInfoDto,
    })
    rootCertificate?: CertificateInfoDto;

    @ApiProperty({
        description: "Active signing key's public key info.",
        type: PublicKeyInfoDto,
    })
    activePublicKey!: PublicKeyInfoDto;

    @ApiPropertyOptional({
        description:
            "Active signing key's certificate. Not present for encryption keys.",
        type: CertificateInfoDto,
    })
    activeCertificate?: CertificateInfoDto;

    @ApiPropertyOptional({
        description:
            "Public key info of the signing key the last rotation replaced. It stays published until its certificate chain expires.",
        type: PublicKeyInfoDto,
    })
    previousPublicKey?: PublicKeyInfoDto;

    @ApiPropertyOptional({
        description:
            "Certificate of the signing key the last rotation replaced.",
        type: CertificateInfoDto,
    })
    previousCertificate?: CertificateInfoDto;

    @ApiPropertyOptional({
        description:
            "End of the previous key's certificate chain: until then the key stays published.",
    })
    previousKeyExpiry?: Date;

    @ApiPropertyOptional({
        description:
            "Every signing key a rotation replaced that is still published, oldest first, including the previous key.",
        type: [RetiredKeyInfoDto],
    })
    retiredKeys?: RetiredKeyInfoDto[];

    @ApiProperty({
        description: "Rotation policy configuration.",
        type: RotationPolicyResponseDto,
    })
    rotationPolicy!: RotationPolicyResponseDto;

    @ApiPropertyOptional({
        description: `${CREDENTIAL_HEADERS_DESCRIPTIONS.object} Absent when none is set.`,
        type: CredentialHeadersDto,
    })
    credentialHeaders?: CredentialHeadersDto;

    @ApiProperty({
        description: "Timestamp when the key chain was created.",
    })
    createdAt!: Date;

    @ApiProperty({
        description: "Timestamp when the key chain was last updated.",
    })
    updatedAt!: Date;
}
