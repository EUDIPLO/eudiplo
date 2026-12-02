import {
    Body,
    Controller,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Post,
} from "@nestjs/common";
import {
    ApiAcceptedResponse,
    ApiBadRequestResponse,
    ApiConflictResponse,
    ApiNotFoundResponse,
    ApiOkResponse,
    ApiOperation,
    ApiParam,
    ApiTags,
} from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../../audit-log/audit-log-context.util.js";
import { Role } from "../../auth/roles/role.enum.js";
import { Secured } from "../../auth/secure.decorator.js";
import { Token, TokenPayload } from "../../auth/token.decorator.js";
import { BulkRevocationService } from "./bulk-revocation.service.js";
import {
    BulkRevocationDto,
    CreateBulkRevocationDto,
} from "./dto/bulk-revocation.dto.js";

/** Who a client limited to some configurations sees jobs of: only its own. */
function visibleCreator(token: TokenPayload): string | undefined {
    return token.client?.allowedIssuanceConfigs == null
        ? undefined
        : resolveAuditActor(token).id;
}

const LIMITED_NOTE =
    "A client limited to some credential configurations (`allowedIssuanceConfigs`) revokes only credentials of those and sees only the jobs it created.";

/**
 * Bulk revocation of issued credentials, for example after a key compromise
 * or an attribute error.
 */
@ApiTags("Session")
@Controller("bulk-revocations")
// Changing credential status is an issuer action of its own, like POST /session/revoke.
@Secured([Role.CredentialStatus])
export class BulkRevocationController {
    constructor(private readonly bulkRevocations: BulkRevocationService) {}

    @Post()
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiOperation({
        summary: "Revoke credentials in bulk",
        description: `Creates a job that revokes every credential of the tenant that matches all given filters (key chain, credential configuration, issuance time range, references) and was issued before the job was created, one status list at a time. Credentials that are revoked already count as processed and stay as they are, so a job may be repeated. The job continues after a restart. Every revoked credential carries the reason, comment and requester, is recorded in the audit log and reported with \`credentials.status_changed\`. ${LIMITED_NOTE}`,
    })
    @ApiAcceptedResponse({ type: BulkRevocationDto })
    @ApiConflictResponse({
        description:
            "Another bulk revocation of the tenant is pending or running",
    })
    @ApiBadRequestResponse({
        description:
            "No filter given, an invalid time range, or a reason not in `STATUS_CHANGE_REASONS`",
    })
    create(
        @Body() body: CreateBulkRevocationDto,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<BulkRevocationDto> {
        return this.bulkRevocations.create(
            token.entity!.id,
            body,
            token.client?.allowedIssuanceConfigs,
            resolveAuditActor(token),
            requestMeta,
        );
    }

    @Get()
    @ApiOperation({
        summary: "List bulk revocations",
        description: `The tenant's 100 newest bulk revocation jobs with their progress, newest first. ${LIMITED_NOTE}`,
    })
    @ApiOkResponse({ type: [BulkRevocationDto] })
    list(@Token() token: TokenPayload): Promise<BulkRevocationDto[]> {
        return this.bulkRevocations.list(
            token.entity!.id,
            visibleCreator(token),
        );
    }

    @Get(":id")
    @ApiParam({ name: "id", description: "The job ID" })
    @ApiOperation({ summary: "Get a bulk revocation and its progress" })
    @ApiOkResponse({ type: BulkRevocationDto })
    @ApiNotFoundResponse({
        description: "No such job in the tenant, or one the client may not see",
    })
    get(
        @Param("id") id: string,
        @Token() token: TokenPayload,
    ): Promise<BulkRevocationDto> {
        return this.bulkRevocations.get(
            token.entity!.id,
            id,
            visibleCreator(token),
        );
    }
}
