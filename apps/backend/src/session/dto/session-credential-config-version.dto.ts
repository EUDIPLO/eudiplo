import { ApiProperty } from "@nestjs/swagger";
import type { SessionCredentialConfigVersion } from "../domain/session-data.js";

/** OpenAPI schema of {@link SessionCredentialConfigVersion}. */
export class SessionCredentialConfigVersionDto
    implements SessionCredentialConfigVersion
{
    @ApiProperty({ description: "ID of the credential configuration." })
    credentialConfigurationId!: string;

    @ApiProperty({
        description:
            "Version of the credential configuration when the offer was created or, once a credential of it was issued, the version it was issued under. Each version is readable under /issuer/credentials/{id}/versions/{version}.",
        example: 1,
    })
    version!: number;
}
