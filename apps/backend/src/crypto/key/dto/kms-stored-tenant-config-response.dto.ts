import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { KmsConfig } from "../schemas/kms-config.schema.js";
import { KmsConfigDto } from "./kms-config.dto.js";

/**
 * The tenant's stored `kms.json`, also when the backend refuses to load it,
 * so that the tenant can correct or remove it.
 */
export class KmsStoredTenantConfigResponseDto {
    @ApiProperty({
        description:
            "Whether the tenant has a `kms.json` in <CONFIG_FOLDER>/<tenantId>/, also one that is not loaded.",
    })
    stored!: boolean;

    @ApiProperty({
        description:
            "The stored tenant configuration as `GET /api/key-chain/providers/config` returns `tenantConfig`: credentials are `<redacted>` or the secret reference they hold (a whole `${ENV_VAR}` as `${env:ENV_VAR}`), other `${ENV_VAR}` placeholders are returned as stored, never resolved. Null when the tenant has no `kms.json`, or when the file is not JSON or no valid KMS configuration.",
        type: KmsConfigDto,
        nullable: true,
    })
    tenantConfig!: KmsConfig | null;

    @ApiPropertyOptional({
        description:
            "Why the backend does not load the stored file, for example a variable a tenant file may not use, a file of the backend's host or a server the tenant may not use; the same reason `GET /api/key-chain/providers/config` answers with 400. Absent when the file loads or the tenant has none. While it is set, the tenant's key operations fail until the file is replaced with `PUT` or removed with `DELETE /api/key-chain/providers/config`.",
    })
    refusedReason?: string;
}
