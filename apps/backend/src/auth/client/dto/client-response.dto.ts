import { ApiProperty, ApiPropertyOptional, ApiSchema } from "@nestjs/swagger";
import {
    type SecretRefDto as SecretRef,
    SecretRefDto,
} from "../../../platform/secrets/tenant-secrets/dto/secret.dto.js";
import { schemaRef } from "../../../shared/common/zod/standard-schema-openapi.js";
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
        description:
            "The secret of the tenant that is the client's secret, when the client names one (`/api/secrets`). Absent for a client with its own secret, which is never returned.",
        ...schemaRef(SecretRefDto),
    })
    // A type-only name: SWC would reflect the schema of the same name as the
    // property's type, and @nestjs/swagger would document it as a class.
    secret?: SecretRef;
}

/**
 * The answer to `POST /api/client`. `@ApiSchema` is not inherited, so this
 * schema keeps its own name and `ClientEntity` stays without the secret.
 */
export class CreatedClientResponseDto extends ClientResponseDto {
    @ApiPropertyOptional({
        description:
            "The client secret. It is returned only now and cannot be read again. A Keycloak client that EUDIPLO takes over without having a record of it gets a new secret, or the `secret` of the request, which is returned here. Absent when the request names a secret of the tenant (`secret: { secretRef }`), which `secret` then shows.",
    })
    clientSecret?: string;
}
