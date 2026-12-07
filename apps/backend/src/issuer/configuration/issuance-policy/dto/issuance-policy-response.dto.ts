import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
    ISSUANCE_MODES,
    type IssuanceMode,
    type IssuancePolicyRules,
} from "../domain/issuance-policy.js";

/** OpenAPI schema of {@link IssuancePolicyRules}. */
export class IssuancePolicyRulesDto implements IssuancePolicyRules {
    @ApiPropertyOptional({
        description:
            "Presentation configuration the wallet must complete as an `openid4vp_presentation` step in `iaeActions`.",
    })
    requiredPresentationConfigId?: string;

    @ApiPropertyOptional({
        description:
            "The issuance configuration must require a wallet attestation at the issuance level and at every enabled authorization server.",
    })
    walletAttestationRequired?: boolean;

    @ApiPropertyOptional({
        type: [String],
        description:
            "Managed trust lists (IDs) of the accepted wallet providers.",
    })
    acceptedWalletProviderTrustListIds?: string[];

    @ApiPropertyOptional({
        description:
            "Credential configurations must set `config.keyAttestationsRequired`.",
    })
    keyAttestationRequired?: boolean;

    @ApiPropertyOptional({
        type: [String],
        description:
            "Accepted `key_storage` levels of required key attestations.",
    })
    acceptedKeyStorageLevels?: string[];

    @ApiPropertyOptional({
        description:
            "Longest `lifeTime` in seconds of credential configurations under the policy.",
    })
    maxCredentialLifetimeSeconds?: number;

    @ApiPropertyOptional({
        description:
            "Credential configurations must set `statusManagement: true`.",
    })
    statusManagementRequired?: boolean;

    @ApiPropertyOptional({
        enum: ISSUANCE_MODES,
        description: "How credentials under the policy are issued.",
    })
    issuanceMode?: IssuanceMode;
}

export class IssuancePolicyResponseDto {
    @ApiProperty({ description: "Identifier of the policy" })
    id!: string;

    @ApiProperty({ description: "Tenant identifier" })
    tenantId!: string;

    @ApiProperty({
        description:
            "Object identifier of the policy, carried by issued credentials as `credential_policy_oid`",
        example: "1.3.6.1.4.1.99999.1.1",
    })
    oid!: string;

    @ApiPropertyOptional({
        description: "Description of the policy",
        nullable: true,
        type: String,
    })
    description?: string | null;

    @ApiProperty({ type: IssuancePolicyRulesDto })
    rules!: IssuancePolicyRulesDto;

    @ApiProperty({
        description:
            "Version of the policy: 1 when created, increased by every change of the OID or the rules",
        example: 1,
    })
    version!: number;
}

export class IssuancePolicyVersionResponseDto {
    @ApiProperty({ description: "Identifier of the policy" })
    policyId!: string;

    @ApiProperty({ description: "Tenant identifier" })
    tenantId!: string;

    @ApiProperty({ description: "Version number", example: 1 })
    version!: number;

    @ApiProperty({ description: "Object identifier of this version" })
    oid!: string;

    @ApiPropertyOptional({ nullable: true, type: String })
    description?: string | null;

    @ApiProperty({ type: IssuancePolicyRulesDto })
    rules!: IssuancePolicyRulesDto;

    @ApiProperty({ description: "When this version was stored" })
    createdAt!: Date;
}
