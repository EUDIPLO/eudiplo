import {
    Controller,
    Get,
    Logger,
    Param,
    Sse,
    SseSignal,
    UnauthorizedException,
    UseGuards,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Observable } from "rxjs";
import { Audited } from "../audit-log/audited.decorator.js";
import { JwtStrategy } from "../auth/jwt.strategy.js";
import { Role } from "../auth/roles/role.enum.js";
import {
    meetsRoleRequirement,
    ROLES_KEY,
    type RoleRequirement,
} from "../auth/roles/roles.decorator.js";
import { Secured } from "../auth/secure.decorator.js";
import {
    type InternalTokenPayload,
    Token,
    TokenPayload,
} from "../auth/token.decorator.js";
import { SessionNotFound } from "./application/session-errors.js";
import { SessionStore } from "./application/session-store.js";
import type { SessionData } from "./domain/session-data.js";
import { SessionEventsService } from "./session-events.service.js";
import { auditedSessionId, SessionIdPipe } from "./session-id.pipe.js";
import {
    readOnlySessionTypes,
    sessionConfigLimits,
    sessionReadScope,
} from "./session-scope.js";
import {
    MAX_SESSION_STREAMS_PER_CLIENT,
    MAX_SESSION_STREAMS_PER_TENANT,
    SessionStreamLimitGuard,
    SessionStreamSlots,
} from "./session-stream-slots.js";

/**
 * Controller for Server-Sent Events (SSE) based session status updates.
 * Provides real-time session status notifications as an alternative to polling.
 *
 * The stream is a plain `GET` authorized like `GET /session/{id}`: a bearer
 * token in the `Authorization` header with the same roles and the same
 * session scope. Tokens in the URL are not accepted, so management tokens do
 * not end up in access logs. The browser's `EventSource` cannot send headers;
 * read the stream with `fetch` from a backend instead.
 *
 * @example
 * ```typescript
 * const response = await fetch(`${baseUrl}/api/session/${sessionId}/events`, {
 *   headers: { Authorization: `Bearer ${token}` },
 * });
 * for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
 *   console.log(chunk); // "data: {\"id\":\"…\",\"status\":\"active\",…}\n\n"
 * }
 * ```
 */
@ApiTags("Session Events")
@Secured([Role.IssuanceOffer, Role.PresentationRequest, Role.SessionsRead])
@Controller("session")
export class SessionEventsController {
    private readonly logger = new Logger(SessionEventsController.name);

    constructor(
        private readonly sessionEventsService: SessionEventsService,
        private readonly sessionStore: SessionStore,
        private readonly slots: SessionStreamSlots,
        private readonly jwtStrategy: JwtStrategy,
        private readonly reflector: Reflector,
    ) {}

    /**
     * Subscribe to real-time session status updates via Server-Sent Events.
     *
     * The stream starts with the current status and emits an event whenever
     * the session status changes:
     * - active: Session created, waiting for wallet interaction
     * - fetched: Credential offer/presentation request fetched by wallet
     * - completed: Session successfully completed
     * - expired: Session expired
     * - failed: Session failed
     * - cancelled: Session cancelled through the API
     *
     * After a terminal status (completed, expired, failed, cancelled) the
     * stream ends. It also ends when the session is deleted, when the access
     * token expires and, within half a minute, when the token no longer
     * gives access to the session.
     * Changes processed by another backend instance arrive within a few
     * seconds.
     *
     * @param id - The session ID to subscribe to
     * @returns Observable stream of session status events
     */
    @Get(":id/events")
    @Sse()
    @UseGuards(SessionStreamLimitGuard)
    @Audited("session_events_read", {
        kind: "read",
        objectId: auditedSessionId,
    })
    @ApiOperation({
        summary: "Subscribe to session status updates",
        description:
            "Server-Sent Events endpoint for real-time session status updates. " +
            "The first event carries the current status; the stream ends after " +
            "a terminal status (completed, expired, failed, cancelled), when the " +
            "session is deleted, when the access token expires, and within 30 seconds after the token is no " +
            "longer accepted or no longer covers the session. " +
            "Authorized like GET /session/{id}: send the token in the Authorization header.",
    })
    @ApiParam({
        name: "id",
        description: "Session ID to subscribe to",
        type: String,
    })
    @ApiResponse({
        status: 200,
        description: "Server-Sent Events stream of session updates",
        content: {
            "text/event-stream": {
                schema: {
                    type: "string",
                    example:
                        'event: message\ndata: {"id":"session-1","status":"active","updatedAt":"2026-01-01T00:00:00.000Z"}\n\n',
                },
            },
        },
    })
    @ApiResponse({
        status: 404,
        description:
            "No session with this ID in the tenant, or a session of the other type than the client's roles cover or of a configuration outside the client's limits",
    })
    @ApiResponse({
        status: 429,
        description: `The client already has ${MAX_SESSION_STREAMS_PER_CLIENT} open streams, or its tenant ${MAX_SESSION_STREAMS_PER_TENANT}, on this backend instance`,
    })
    async subscribeToSessionEvents(
        @Param("id", SessionIdPipe) id: string,
        @Token() token: TokenPayload,
        @SseSignal() signal: AbortSignal,
    ): Promise<Observable<MessageEvent>> {
        // Before anything is awaited, so that parallel requests count. The
        // signal aborts however the stream ends, also when this throws.
        this.slots.take(token, signal);
        const claims = token.claims;
        if (typeof claims?.exp !== "number") {
            throw new UnauthorizedException("Access token has no expiry");
        }
        const tenantId = token.entity!.id;
        // Throws SessionNotFound (404) for unknown and out-of-scope sessions.
        const session = await this.readSession(id, token);
        this.logger.debug(`Client subscribed to session ${id} events`);

        // The stream starts with the current status itself.
        return this.sessionEventsService.getSessionEvents(
            tenantId,
            session.id,
            {
                expiresAt: claims.exp * 1000,
                isAllowed: () => this.isStillAllowed(id, tenantId, claims),
            },
        );
    }

    private readSession(id: string, token: TokenPayload): Promise<SessionData> {
        return this.sessionStore.getForReader(
            token.entity!.id,
            id,
            sessionReadScope(token),
            readOnlySessionTypes(token),
            sessionConfigLimits(token),
        );
    }

    /**
     * The checks of a new subscription with the same token: its client still
     * exists with the same credentials, and its current roles and limits
     * cover the session.
     */
    private async isStillAllowed(
        id: string,
        tenantId: string,
        claims: InternalTokenPayload,
    ): Promise<boolean> {
        try {
            const token = await this.jwtStrategy.validate(claims);
            // The roles of @Secured, resolved like in the RolesGuard.
            const requirement =
                this.reflector.getAllAndOverride<RoleRequirement>(ROLES_KEY, [
                    this.subscribeToSessionEvents,
                    SessionEventsController,
                ]);
            if (
                token.entity?.id !== tenantId ||
                !meetsRoleRequirement(requirement, token.roles)
            ) {
                return false;
            }
            await this.readSession(id, token);
            return true;
        } catch (error) {
            if (
                error instanceof UnauthorizedException ||
                error instanceof SessionNotFound
            ) {
                return false;
            }
            throw error;
        }
    }
}
