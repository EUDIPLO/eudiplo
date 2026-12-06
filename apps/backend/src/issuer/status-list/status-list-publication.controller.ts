import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Put,
} from "@nestjs/common";
import {
    ApiConflictResponse,
    ApiNoContentResponse,
    ApiOkResponse,
    ApiOperation,
    ApiTags,
} from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import { AuditMeta } from "../../audit-log/audit-log-context.util.js";
import { Role } from "../../auth/roles/role.enum.js";
import { Secured } from "../../auth/secure.decorator.js";
import type { StatusListPublication } from "../../auth/tenant/schemas/status-list-publication.schema.js";
import { Token, TokenPayload } from "../../auth/token.decorator.js";
import { StatusListPublicationTargetDto } from "./dto/status-list-publication-target.dto.js";
import { StatusListPublicationService } from "./status-list-publication.service.js";

/**
 * The tenant's status list publication target: where EUDIPLO pushes every
 * signed status list token.
 */
@ApiTags("status-list-config")
@Controller("status-list-config/publication")
@Secured([Role.Issuances])
export class StatusListPublicationController {
    constructor(private readonly publication: StatusListPublicationService) {}

    @Secured([Role.IssuanceRead])
    @Get()
    @ApiOperation({
        summary: "Get the status list publication target",
        description:
            "The target the tenant's status list tokens are pushed to, or null. A literal secret access key is shown as `<redacted>`.",
    })
    @ApiOkResponse({ type: StatusListPublicationTargetDto })
    getTarget(
        @Token() token: TokenPayload,
    ): Promise<StatusListPublication | null> {
        return this.publication.getTarget(token.entity!.id);
    }

    @Put()
    @ApiOperation({
        summary: "Set the status list publication target",
        description:
            "Replaces the target. Every status list is pushed to it after this and after every token update. `<redacted>` as secretAccessKey keeps the stored secret while endpoint and bucket stay the same. With `publicBaseUrl`, status lists created afterwards carry URIs at the target; lists created before keep theirs.",
    })
    @ApiOkResponse({ type: StatusListPublicationTargetDto })
    setTarget(
        @Token() token: TokenPayload,
        @Body() body: StatusListPublicationTargetDto,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<StatusListPublication> {
        return this.publication.setTarget(
            token.entity!.id,
            body as StatusListPublication,
            token,
            requestMeta,
        );
    }

    @Delete()
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({
        summary: "Remove the status list publication target",
        description:
            "Stops pushing status list tokens. Refused while a status list's URI points to the target.",
    })
    @ApiNoContentResponse({ description: "Target removed" })
    @ApiConflictResponse({
        description: "Status lists are served from the target.",
    })
    removeTarget(
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        return this.publication.removeTarget(
            token.entity!.id,
            token,
            requestMeta,
        );
    }
}
