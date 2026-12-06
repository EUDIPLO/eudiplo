import { ApiProperty } from "@nestjs/swagger";

/** One stored version of a credential configuration. */
export class CredentialConfigVersionResponseDto {
    @ApiProperty({ description: "ID of the credential configuration" })
    credentialConfigId!: string;

    @ApiProperty({ description: "Tenant identifier" })
    tenantId!: string;

    @ApiProperty({ description: "Version number", example: 1 })
    version!: number;

    @ApiProperty({
        type: "object",
        additionalProperties: true,
        description:
            "The versioned fields of the configuration in this version: every field of the configuration except id, description, disabled, schemaMeta and webhookEndpointId; unset fields are left out.",
    })
    content!: Record<string, unknown>;

    @ApiProperty({ description: "When this version was stored" })
    createdAt!: Date;
}
