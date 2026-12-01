import { Readable } from "node:stream";
import { Controller, Get, Query, StreamableFile } from "@nestjs/common";
import {
    ApiOperation,
    ApiProduces,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import { Role } from "../auth/roles/role.enum.js";
import { Secured } from "../auth/secure.decorator.js";
import { requireTenantContext } from "../auth/tenant-context.util.js";
import { Token, TokenPayload } from "../auth/token.decorator.js";
import { EventChainVerificationDto } from "./dto/event-chain-verification.dto.js";
import {
    EventListQueryDto,
    EventRangeQueryDto,
} from "./dto/event-register-query.dto.js";
import { RegisterEventResponseDto } from "./dto/register-event-response.dto.js";
import { EventRegisterService } from "./event-register.service.js";

/**
 * Read access to the tenant's event register. There are no endpoints to
 * change or delete events.
 */
@ApiTags("Event Register")
@Secured([Role.AuditRead])
@Controller("events")
export class EventRegisterController {
    constructor(private readonly events: EventRegisterService) {}

    @Get()
    @ApiOperation({
        summary: "List events of the tenant's event register",
        description:
            "Events in sequence order, oldest first. Page with `afterSequence` set to the last sequence of the previous page.",
    })
    @ApiResponse({ status: 200, type: [RegisterEventResponseDto] })
    list(
        @Token() user: TokenPayload,
        @Query() query: EventListQueryDto,
    ): Promise<RegisterEventResponseDto[]> {
        const { limit, ...filter } = query;
        return this.events.list(requireTenantContext(user), filter, limit);
    }

    @Get("verify")
    @ApiOperation({
        summary: "Verify the hash chain of the tenant's event register",
        description:
            "Recomputes the hash of every event in the range and checks that sequences have no gaps and each event links to the one before it. Without a range, the whole stored register is checked.",
    })
    @ApiResponse({ status: 200, type: EventChainVerificationDto })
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
            "The first line is the manifest (format, range, count, first and last sequence, `firstPrevHash` and `headHash`), each further line one event in sequence order. The export can be verified without EUDIPLO, for example with `eudiplo events verify <file>`.",
    })
    @ApiProduces("application/jsonl")
    @ApiResponse({
        status: 200,
        description: "JSON Lines: the manifest, then one event per line",
        content: {
            "application/jsonl": { schema: { type: "string" } },
        },
    })
    export(
        @Token() user: TokenPayload,
        @Query() query: EventRangeQueryDto,
    ): StreamableFile {
        const lines = this.events.exportLines(
            requireTenantContext(user),
            query,
        );
        return new StreamableFile(Readable.from(lines), {
            type: "application/jsonl; charset=utf-8",
            disposition: 'attachment; filename="events.jsonl"',
        });
    }
}
