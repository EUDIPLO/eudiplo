import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { KmsConfig } from "../schemas/kms-config.schema.js";
import { KmsConfigDto } from "./kms-config.dto.js";

export class KmsTenantConfigResponseDto {
    @ApiPropertyOptional({
        description:
            "The tenant's own KMS providers as stored. Null when the tenant has none. Credentials are `<redacted>` or the secret reference they hold, a whole `${ENV_VAR}` as `${env:ENV_VAR}`; other `${ENV_VAR}` placeholders are returned as stored.",
        type: KmsConfigDto,
    })
    tenantConfig?: KmsConfig | null;

    @ApiProperty({
        description:
            "Effective configuration of the tenant: the providers of the global `kms.json` assigned to it and its own, which cannot share an `id` with them. Credentials are `<redacted>`; providers of the tenant are shown as stored, secret references and `${ENV_VAR}` placeholders outside credentials included, and providers from the global configuration with their non-secret settings only.",
        type: KmsConfigDto,
    })
    effectiveConfig!: KmsConfig;
}
