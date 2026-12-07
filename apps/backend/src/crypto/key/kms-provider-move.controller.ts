import {
    Body,
    Controller,
    HttpCode,
    Optional,
    Param,
    Post,
} from "@nestjs/common";
import {
    ApiBody,
    ApiOperation,
    ApiParam,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../../audit-log/audit-log-context.util.js";
import { Role } from "../../auth/roles/role.enum.js";
import { Secured } from "../../auth/secure.decorator.js";
import { Token, TokenPayload } from "../../auth/token.decorator.js";
import {
    KmsProviderMoveDto,
    KmsProviderMoveResponseDto,
} from "./dto/kms-provider-move.dto.js";
import { KmsProviderMoveService } from "./kms/kms-provider-move.service.js";

/**
 * Operator operations on the KMS providers of one tenant. Under the tenant
 * management routes: they decide in which HSM or account the keys of a
 * tenant are looked up, which is the operator's side of the KMS catalogue,
 * not the tenant's. In the key module rather than next to TenantController,
 * because the move belongs to the KMS catalogue's rules.
 */
@ApiTags("Tenant")
// The operator, who has no tenant, names the tenant in the path.
@Secured([Role.Tenants], { tenant: "optional" })
@Controller("tenant/:id/kms-providers")
export class KmsProviderMoveController {
    constructor(
        private readonly moves: KmsProviderMoveService,
        @Optional() private readonly auditLog?: AuditLogService,
    ) {}

    @Post(":provider/move")
    @HttpCode(200)
    @ApiOperation({
        summary: "Move a tenant's key chains to another KMS provider",
        description:
            "Sets the KMS provider of every key chain of the tenant that uses `provider`, a provider of the tenant's own configuration (also one that is blocked since 11.0 because it uses the backend's host or cloud account), to `to`, a provider of the global `kms.json` whose `tenants` list only this tenant and that has the same `type`. All key chains move in one transaction, or none. The key names stay the same: the operator states with the call that the target reaches the same keys, which cannot be checked. The source stays in the tenant's configuration, and so does a `defaultProvider` that names it; remove both afterwards with `PUT /api/key-chain/providers/config`. Key chains of the tenant's configuration folder still name the source: change their `kmsProvider` in the files in the same step. Recorded in the tenant's audit log as `key_chain_provider_moved`. Requires the `tenants:manage` role.",
    })
    @ApiParam({ name: "id", description: "ID of the tenant." })
    @ApiParam({
        name: "provider",
        description: "ID of the tenant's own provider the key chains leave.",
    })
    @ApiBody({ type: KmsProviderMoveDto })
    @ApiResponse({
        status: 200,
        description: "The key chains that now use the target provider.",
        type: KmsProviderMoveResponseDto,
    })
    @ApiResponse({
        status: 400,
        description:
            "The target is not a provider of the global `kms.json` assigned to this tenant alone, a provider of the tenant's own hides it, it is the source, or its type differs from the source's.",
    })
    @ApiResponse({
        status: 403,
        description: "The caller lacks the `tenants:manage` role.",
    })
    @ApiResponse({
        status: 404,
        description:
            "The tenant does not exist, or has no provider `provider` of its own.",
    })
    @ApiResponse({
        status: 409,
        description:
            "Another configuration operation of the tenant is running or needs recovery.",
    })
    async move(
        @Param("id") tenantId: string,
        @Param("provider") provider: string,
        @Body() body: KmsProviderMoveDto,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta?: AuditLogRequestMeta,
    ): Promise<KmsProviderMoveResponseDto> {
        const result = await this.moves.move(tenantId, provider, body.to);
        await this.auditLog?.recordSafely({
            tenantId,
            actionType: "key_chain_provider_moved",
            actor: resolveAuditActor(token),
            before: { kmsProvider: result.from },
            after: { kmsProvider: result.to, keyChains: result.keyChains },
            requestMeta,
        });
        return result;
    }
}
