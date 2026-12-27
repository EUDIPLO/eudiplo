import { Readable } from "node:stream";
import { Controller, Get, Query, StreamableFile } from "@nestjs/common";
import {
    ApiOperation,
    ApiProduces,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import {
    type AuditLogRequestMeta,
    AuditLogService,
} from "../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../audit-log/audit-log-context.util.js";
import {
    Audited,
    type AuditedOptions,
} from "../audit-log/audited.decorator.js";
import { Role } from "../auth/roles/role.enum.js";
import { Secured } from "../auth/secure.decorator.js";
import { requireTenantContext } from "../auth/tenant-context.util.js";
import { Token, TokenPayload } from "../auth/token.decorator.js";
import { canonicalUuid } from "../shared/utils/canonical-uuid.util.js";
import { EventChainVerificationDto } from "./dto/event-chain-verification.dto.js";
import {
    EventListQueryDto,
    EventRangeQueryDto,
} from "./dto/event-register-query.dto.js";
import { RegisterEventResponseDto } from "./dto/register-event-response.dto.js";
import { EventRegisterService } from "./event-register.service.js";

/**
 * The session whose events were listed. Taken from an event found, not from
 * the query: that value is free text the caller chooses.
 */
const listedSession: AuditedOptions["objectId"] = ({ query, result }) =>
    query.sessionId
        ? ((result as RegisterEventResponseDto[] | undefined)?.[0]?.sessionId ??
          undefined)
        : undefined;

/**
 * Read access to the tenant's event register. There are no endpoints to
 * change or delete events.
 */
@ApiTags("Event Register")
@Secured([Role.AuditRead])
@Controller("events")
export class EventRegisterController {
    constructor(
        private readonly events: EventRegisterService,
        private readonly auditLog: AuditLogService,
    ) {}

    @Get()
    @ApiOperation({
        summary: "List events of the tenant's event register",
        description:
            "Events in sequence order, oldest first. Page with `afterSequence` set to the last sequence of the previous page.",
    })
    @ApiResponse({ status: 200, type: [RegisterEventResponseDto] })
    @Audited("event_register_read", { kind: "read", objectId: listedSession })
    list(
        @Token() user: TokenPayload,
        @Query() query: EventListQueryDto,
    ): Promise<RegisterEventResponseDto[]> {
        const { limit, ...filter } = query;
        // The register keeps the session ID as text.
        if (filter.sessionId)
            filter.sessionId = canonicalUuid(filter.sessionId);
        return this.events.list(requireTenantContext(user), filter, limit);
    }

    @Get("verify")
    @ApiOperation({
        summary: "Verify the hash chain of the tenant's event register",
        description:
            "Recomputes the hash of every event in the range and checks that sequences have no gaps and each event links to the one before it. Without a range, the whole stored register is checked.",
    })
    @ApiResponse({ status: 200, type: EventChainVerificationDto })
    @Audited("event_register_verified", { kind: "read" })
    verify(
        @Token() user: TokenPayload,
        @Query() query: EventRangeQueryDto,
    ): Promise<EventChainVerificationDto> {
        return this.events.verify(requireTenantContext(user), query);
    }

    @Get("export")
    @ApiOperation({
        summary: "Export events of the tenant's event register as JSON Lines",
        description:
            "The first line is the manifest (format, range, count, first and last sequence, `firstPrevHash` and `headHash`), each further line one event in sequence order. The export can be verified without EUDIPLO, for example with `eudiplo events verify <file>`. Every export is recorded in the audit log before the first byte is sent.",
    })
    @ApiProduces("application/jsonl")
    @ApiResponse({
        status: 200,
        description: "JSON Lines: the manifest, then one event per line",
        content: {
            "application/jsonl": { schema: { type: "string" } },
        },
    })
    async export(
        @Token() user: TokenPayload,
        @Query() query: EventRangeQueryDto,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<StreamableFile> {
        const tenantId = requireTenantContext(user);
        // Not `@Audited`, which lets the request pass when the entry cannot be
        // written: like a tenant export, an unrecorded one is refused.
        await this.auditLog.record({
            tenantId,
            actionType: "event_register_exported",
            actor: resolveAuditActor(user),
            // The range as the manifest states it, `null` for an open end.
            after: {
                from: query.from?.toISOString() ?? null,
                to: query.to?.toISOString() ?? null,
            },
            requestMeta,
        });
        const lines = this.events.exportLines(tenantId, query);
        return new StreamableFile(Readable.from(lines), {
            type: "application/jsonl; charset=utf-8",
            disposition: 'attachment; filename="events.jsonl"',
        });
    }
}
