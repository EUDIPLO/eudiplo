import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { CodedErrorBody } from "../../../shared/common/coded-error-body.dto.js";
import type { PresentationConfigReferenceKind } from "../domain/presentation-config-reference.js";

/** A configuration of the tenant that names the presentation config. */
export class PresentationConfigReferenceDto {
    @ApiProperty({
        enum: [
            "OidcClient",
            "IssuanceConfig",
            "CredentialConfig",
            "IssuancePolicy",
        ],
        description:
            "Kind of configuration that names the presentation config: an OpenID Connect client in a scope, the issuance configuration in an oid4vp authorization server, a credential config in an openid4vp_presentation step of iaeActions, an issuance policy in requiredPresentationConfigId.",
    })
    kind!: PresentationConfigReferenceKind;

    @ApiPropertyOptional({
        description:
            "ID of the configuration. Absent for the issuance configuration, of which a tenant has one, and for configurations the caller may not read.",
    })
    id?: string;

    @ApiPropertyOptional({
        description:
            "Description of the configuration, or the name of the OpenID Connect client; absent for configurations the caller may not read.",
    })
    description?: string;
}

/** Body of the 409 response when a presentation config that is still named is deleted. */
export class PresentationConfigInUseDto extends CodedErrorBody({
    code: "PRESENTATION_CONFIG_IN_USE",
    description: "Configurations still name the presentation config.",
    path: "/api/verifier/config/membership-check",
    timestamp: "2026-12-31T12:00:00.000Z",
}) {
    @ApiProperty({
        description:
            "Names the referencing configurations the caller may read and counts the others.",
        example:
            'Presentation config "membership-check" is still used by 1 OpenID Connect client ("Shop") and 1 credential config ("membership"). Remove these references before deleting the presentation config.',
    })
    message!: string;

    @ApiProperty({ type: [PresentationConfigReferenceDto] })
    references!: PresentationConfigReferenceDto[];
}
