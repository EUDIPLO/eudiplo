import { ApiProperty, ApiPropertyOptional, ApiSchema } from "@nestjs/swagger";
import { SecretRefDto } from "../../../platform/secrets/tenant-secrets/dto/secret.dto.js";
import { Role } from "../../roles/role.enum.js";

/**
 * Public client representation. The OpenAPI schema keeps its historical name
 * `ClientEntity` so generated SDKs and existing consumers remain compatible.
 */
@ApiSchema({ name: "ClientEntity" })
export class ClientResponseDto {
    @ApiProperty({ description: "Unique client identifier" })
    clientId!: string;

    @ApiPropertyOptional({
        description: "Tenant identifier the client belongs to",
    })
    tenantId?: string | null;

    @ApiPropertyOptional({ description: "Client description" })
    description?: string | null;

    @ApiProperty({
        enum: Role,
        isArray: true,
        description: "Roles assigned to the client",
    })
    roles!: Role[];

    @ApiPropertyOptional({
        type: [String],
        nullable: true,
        description:
            "List of presentation config IDs this client can use. Absent or null: all of them, including those created later. An empty list: none, so every presentation request of the client answers 403.",
    })
    allowedPresentationConfigs?: string[] | null;

    @ApiPropertyOptional({
        type: [String],
        nullable: true,
        description:
            "List of issuance (credential) config IDs this client can use. Absent or null: all of them, including those created later. An empty list: none, so every credential offer of the client answers 403.",
    })
    allowedIssuanceConfigs?: string[] | null;

    @ApiPropertyOptional({
        type: () => SecretRefDto,
        description:
            "The secret of the tenant that is the client's secret, when the client names one (`/api/secrets`). Absent for a client with its own secret, which is never returned.",
    })
    secret?: SecretRefDto;
}

/**
 * The answer to `POST /api/client`. `@ApiSchema` is not inherited, so this
 * schema keeps its own name and `ClientEntity` stays without the secret.
 */
export class CreatedClientResponseDto extends ClientResponseDto {
    @ApiPropertyOptional({
        description:
            "The client secret. It is returned only now and cannot be read again. Absent when EUDIPLO takes over an existing Keycloak client without a `secret` in the request: that client keeps its secret. Absent too when the request names a secret of the tenant (`secret: { secretRef }`), which `secret` then shows.",
    })
    clientSecret?: string;
}
