import { ApiProperty } from "@nestjs/swagger";
import type { IssuanceError } from "../domain/issuance-error.js";

/** OpenAPI schema of {@link IssuanceError}. */
export class IssuanceErrorDto implements IssuanceError {
    @ApiProperty({
        description: "Credential configuration the wallet requested.",
    })
    credentialConfigurationId!: string;

    @ApiProperty({
        description: "Error code the wallet received.",
        example: "credential_request_denied",
    })
    error!: string;

    @ApiProperty({
        description:
            "Why the request was refused, without claim values; `Internal error` for an unexpected failure, whose details are in the server log.",
    })
    message!: string;

    @ApiProperty({ description: "Time of the request (ISO 8601)." })
    occurredAt!: string;
}
