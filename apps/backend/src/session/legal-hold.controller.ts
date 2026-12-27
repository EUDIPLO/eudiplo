import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    ParseUUIDPipe,
    Post,
} from "@nestjs/common";
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../audit-log/audit-log-context.util.js";
import { Role } from "../auth/roles/role.enum.js";
import { Secured } from "../auth/secure.decorator.js";
import { Token, TokenPayload } from "../auth/token.decorator.js";
import { canonicalUuid } from "../shared/utils/canonical-uuid.util.js";
import { LegalHolds } from "./application/legal-holds.js";
import type { LegalHoldData } from "./domain/legal-hold.js";
import { CreateLegalHoldDto } from "./dto/create-legal-hold.dto.js";
import { LegalHold } from "./entities/legal-hold.entity.js";

/**
 * Legal holds suspend the deletion and anonymization of sessions.
 */
@ApiTags("Session")
@Secured([Role.TenantAdmin])
@Controller("legal-hold")
export class LegalHoldController {
    constructor(private readonly legalHolds: LegalHolds) {}

    @Get()
    @Secured([Role.TenantAdmin, Role.AuditRead])
    @ApiOperation({
        summary: "List legal holds",
        description: "The tenant's legal holds, newest first.",
    })
    @ApiResponse({ status: 200, type: [LegalHold] })
    list(@Token() token: TokenPayload): Promise<LegalHoldData[]> {
        return this.legalHolds.list(token.entity!.id);
    }

    @Post()
    @ApiOperation({
        summary: "Set a legal hold",
        description:
            "Holds one session, or every session of the tenant with a reference, also sessions created later. While the hold exists, the retention job neither deletes nor anonymizes these sessions or deletes their log entries, and `DELETE /api/session/{id}` answers 409. The hold is recorded in the audit log as `legal_hold_set`.",
    })
    @ApiResponse({ status: 201, type: LegalHold })
    @ApiResponse({
        status: 400,
        description:
            "The sessionId is not a UUID, or not exactly one of sessionId and reference is named",
    })
    @ApiResponse({
        status: 404,
        description: "No session with this sessionId in the tenant",
    })
    create(
        @Body() body: CreateLegalHoldDto,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<LegalHoldData> {
        return this.legalHolds.set({
            tenantId: token.entity!.id,
            target:
                body.sessionId === undefined
                    ? { reference: body.reference! }
                    : { sessionId: canonicalUuid(body.sessionId) },
            reason: body.reason,
            actor: resolveAuditActor(token),
            requestMeta,
        });
    }

    @Delete(":id")
    @ApiParam({ name: "id", description: "The legal hold ID", type: String })
    @ApiOperation({
        summary: "Lift a legal hold",
        description:
            "Deletes the hold; the retention job handles the sessions it named again at its next run, by their creation time. Recorded in the audit log as `legal_hold_lifted`.",
    })
    @ApiResponse({ status: 204, description: "Legal hold lifted" })
    @ApiResponse({
        status: 404,
        description: "No legal hold with this ID in the tenant",
    })
    @HttpCode(204)
    lift(
        @Param("id", new ParseUUIDPipe()) id: string,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        return this.legalHolds.lift({
            tenantId: token.entity!.id,
            id,
            actor: resolveAuditActor(token),
            requestMeta,
        });
    }
}
