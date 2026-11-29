import {
    TRUST_LIST_COUNTRY_DESCRIPTION,
    TRUST_LIST_COUNTRY_PATTERN,
    TRUST_LIST_EMAIL_DESCRIPTION,
    TRUST_LIST_EMAIL_PATTERN,
    TRUST_LIST_LANGUAGE_DESCRIPTION,
    TRUST_LIST_LANGUAGE_TAG_PATTERN,
    TRUST_LIST_PHONE_DESCRIPTION,
    TRUST_LIST_PHONE_PATTERN,
    TRUST_LIST_URI_DESCRIPTION,
    TRUST_LIST_WEBSITE_DESCRIPTION,
    TRUST_LIST_WEBSITE_PATTERN,
} from "@eudiplo/config-format/trust-list-entity-info.js";
import {
    TRUST_LIST_MEMBER_STATE_DESCRIPTION,
    TRUST_LIST_SCHEME_DESCRIPTION,
    TRUST_LIST_STREET_ADDRESS_REQUIRED_NOTE,
    TRUST_LIST_TEXT_MAX_LENGTH,
    TRUST_LIST_TRADE_NAME_DESCRIPTION,
    TRUST_LIST_WALLET_SOLUTION_DESCRIPTION,
    TRUST_LIST_WALLET_SOLUTION_IDENTIFIER_DESCRIPTION,
    TRUST_LIST_WALLET_SOLUTION_NAME_DESCRIPTION,
} from "@eudiplo/config-format/trust-list-profile.js";
import {
    ApiExtraModels,
    ApiProperty,
    getSchemaPath,
    OmitType,
} from "@nestjs/swagger";
import { TrustList } from "../entities/trust-list.entity.js";
import { TrustListScheme } from "./trust-list-scheme.dto.js";

/**
 * The wallet solution of a wallet provider (ETSI TS 119 602 Table E.3)
 */
export class TrustListWalletSolution {
    @ApiProperty({
        description: TRUST_LIST_WALLET_SOLUTION_NAME_DESCRIPTION,
        maxLength: TRUST_LIST_TEXT_MAX_LENGTH,
    })
    name!: string;

    @ApiProperty({
        format: "uri",
        description: TRUST_LIST_WALLET_SOLUTION_IDENTIFIER_DESCRIPTION,
    })
    uniqueIdentifier!: string;
}

/**
 * Entity information for certificates (metadata for TEInformation)
 */
export class TrustListEntityInfo {
    name!: string;

    @ApiProperty({
        required: false,
        pattern: TRUST_LIST_LANGUAGE_TAG_PATTERN,
        description: TRUST_LIST_LANGUAGE_DESCRIPTION,
    })
    lang?: string;

    @ApiProperty({
        required: false,
        format: "uri",
        description: TRUST_LIST_URI_DESCRIPTION,
    })
    uri?: string;

    @ApiProperty({
        required: false,
        pattern: TRUST_LIST_COUNTRY_PATTERN,
        description: TRUST_LIST_COUNTRY_DESCRIPTION,
    })
    country?: string;

    locality?: string;

    postalCode?: string;

    @ApiProperty({
        required: false,
        description: `Optional street address. ${TRUST_LIST_STREET_ADDRESS_REQUIRED_NOTE}`,
    })
    streetAddress?: string;

    @ApiProperty({
        required: false,
        maxLength: TRUST_LIST_TEXT_MAX_LENGTH,
        description: TRUST_LIST_TRADE_NAME_DESCRIPTION,
    })
    tradeName?: string;

    @ApiProperty({
        required: false,
        pattern: "^[A-Z]{2}$",
        description: TRUST_LIST_MEMBER_STATE_DESCRIPTION,
    })
    memberState?: string;

    @ApiProperty({
        pattern: TRUST_LIST_EMAIL_PATTERN,
        description: TRUST_LIST_EMAIL_DESCRIPTION,
    })
    contactUri!: string;

    @ApiProperty({
        format: "uri",
        pattern: TRUST_LIST_WEBSITE_PATTERN,
        description: TRUST_LIST_WEBSITE_DESCRIPTION,
    })
    website!: string;

    @ApiProperty({
        required: false,
        pattern: TRUST_LIST_PHONE_PATTERN,
        description: TRUST_LIST_PHONE_DESCRIPTION,
    })
    phone?: string;
}

/**
 * Internal trust list entity - references certificates already in the system
 */
class InternalTrustListEntity {
    @ApiProperty({ enum: ["internal"] })
    type!: "internal";

    issuerKeyChainId!: string;

    revocationKeyChainId!: string;

    info!: TrustListEntityInfo;

    @ApiProperty({
        required: false,
        description: TRUST_LIST_WALLET_SOLUTION_DESCRIPTION,
    })
    walletSolution?: TrustListWalletSolution;
}

/**
 * External trust list entity - uses PEM certificates directly
 */
class ExternalTrustListEntity {
    @ApiProperty({ enum: ["external"] })
    type!: "external";

    issuerCertPem!: string;

    revocationCertPem!: string;

    info!: TrustListEntityInfo;

    @ApiProperty({
        required: false,
        description: TRUST_LIST_WALLET_SOLUTION_DESCRIPTION,
    })
    walletSolution?: TrustListWalletSolution;
}

export type TrustListEntity = InternalTrustListEntity | ExternalTrustListEntity;

/**
 * DTO for creating a new Trust List, omitting tenant-related and auto-generated fields.
 */
@ApiExtraModels(InternalTrustListEntity, ExternalTrustListEntity)
export class TrustListCreateDto extends OmitType(TrustList, [
    "tenant",
    "tenantId",
    "jwt",
    "keyChain",
    "keyChainId",
    "sequenceNumber",
    "createdAt",
    "updatedAt",
    "entityConfig",
    "id",
    "upgradeIssues",
    "warnings",
    "scheme",
] as const) {
    id?: string;

    description?: string;

    keyChainId?: string;

    /** Required on every create and update, unlike the stored list's. */
    @ApiProperty({
        type: () => TrustListScheme,
        description: TRUST_LIST_SCHEME_DESCRIPTION,
    })
    scheme!: TrustListScheme;

    @ApiProperty({
        type: "array",
        items: {
            oneOf: [
                { $ref: getSchemaPath(InternalTrustListEntity) },
                { $ref: getSchemaPath(ExternalTrustListEntity) },
            ],
            discriminator: {
                propertyName: "type",
                mapping: {
                    internal: getSchemaPath(InternalTrustListEntity),
                    external: getSchemaPath(ExternalTrustListEntity),
                },
            },
        },
    })
    entities!: TrustListEntity[];
}
