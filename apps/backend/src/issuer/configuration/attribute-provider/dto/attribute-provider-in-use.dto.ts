import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { CodedErrorBody } from "../../../../shared/common/coded-error-body.dto.js";

/** A configuration of the tenant that names the attribute provider. */
export class AttributeProviderReferenceDto {
    @ApiProperty({
        enum: ["CredentialConfig"],
        description: "Kind of configuration that names the attribute provider.",
    })
    kind!: "CredentialConfig";

    @ApiProperty({ description: "ID of the credential config." })
    id!: string;

    @ApiPropertyOptional({
        description: "Description of the credential config.",
    })
    description?: string;
}

/** Body of the 409 response when an attribute provider that is still named is deleted. */
export class AttributeProviderInUseDto extends CodedErrorBody({
    code: "ATTRIBUTE_PROVIDER_IN_USE",
    description: "Credential configs still name the attribute provider.",
    path: "/api/issuer/attribute-providers/crm",
    timestamp: "2026-11-19T12:00:00.000Z",
}) {
    @ApiProperty({
        description: "Names the credential configs that use the provider.",
        example:
            'Attribute provider "crm" is still used by 1 credential config ("pid"). Remove these references before deleting the attribute provider.',
    })
    message!: string;

    @ApiProperty({ type: [AttributeProviderReferenceDto] })
    references!: AttributeProviderReferenceDto[];
}
