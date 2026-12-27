import {
    Body,
    ConflictException,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    Post,
    Query,
} from "@nestjs/common";
import {
    ApiBody,
    ApiOperation,
    ApiParam,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../audit-log/audit-log-context.util.js";
import { Audited, NOT_CHANGED } from "../audit-log/audited.decorator.js";
import { effectiveRoles, Role } from "../auth/roles/role.enum.js";
import { Secured } from "../auth/secure.decorator.js";
import { Token, TokenPayload } from "../auth/token.decorator.js";
import {
    MAX_ENTRIES_PER_REQUEST,
    type StatusChangeContext,
} from "../issuer/status-list/domain/status-change.js";
import { CredentialStatusDto } from "../issuer/status-list/dto/credential-status.dto.js";
import { StatusChangeResultDto } from "../issuer/status-list/dto/status-change-result.dto.js";
import {
    StatusUpdateByReferenceDto,
    StatusUpdateDto,
} from "../issuer/status-list/dto/status-update.dto.js";
import { StatusListService } from "../issuer/status-list/status-list.service.js";
import { canonicalUuid } from "../shared/utils/canonical-uuid.util.js";
import { redactSecrets } from "../shared/utils/write-only-secrets.util.js";
import {
    CancelSession,
    SessionNotCancellable,
} from "./application/cancel-session.js";
import { SessionDeletionRefused } from "./application/session-errors.js";
import { SessionStore } from "./application/session-store.js";
import { typeOfSession } from "./domain/session-list.js";
import {
    BEARER_FIELDS,
    readOnlySessionView,
    type SessionView,
    sessionView,
} from "./domain/session-read-view.js";
import { CancelSessionDto } from "./dto/cancel-session.dto.js";
import { PaginatedSessionResponseDto } from "./dto/paginated-session-response.dto.js";
import { SessionLogEntryResponseDto } from "./dto/session-log-entry-response.dto.js";
import { SessionQueryDto } from "./dto/session-query.dto.js";
import { SessionStatsQueryDto } from "./dto/session-stats-query.dto.js";
import { SessionStatsResponseDto } from "./dto/session-stats-response.dto.js";
import { Session } from "./entities/session.entity.js";
import { SessionLogStoreService } from "./logging/session-log-store.service.js";
import { SessionConfigService } from "./session-config.service.js";
import { auditedSessionId, SessionIdPipe } from "./session-id.pipe.js";
import {
    credentialStatusScope,
    readOnlySessionTypes,
    sessionChangeScope,
    sessionConfigLimits,
    sessionReadScope,
} from "./session-scope.js";

/** How the session reads treat a client with only `sessions:read` for a type. */
const READ_ONLY_NOTE =
    "A client that reads sessions of a type through `sessions:read` but cannot cancel or delete them (that needs `issuance:offer` or `presentation:request`, and `issuance:offer` or `issuance:manage` for issuance sessions, `presentation:request` or `presentation:manage` for presentation sessions) does not get the sessions of that type that a wallet can still redeem or answer (open status, not consumed): they are left out of the list and answer 404, since their ID is enough to redeem or answer them.";

/** How the session endpoints treat a client with `allowedIssuanceConfigs` or `allowedPresentationConfigs`. */
const CONFIG_LIMITS_NOTE =
    "A client limited to some configurations (`allowedIssuanceConfigs`, `allowedPresentationConfigs`) gets only the sessions of those configurations: the others are left out of the list and the counts and answer 404.";

/** The 404 of a session the caller may not access. */
const NOT_FOUND_NOTE =
    "No session with this ID in the tenant, or a session of another type than the client's roles cover or of a configuration outside the client's limits";

/** The fields `readOnlySessionView` leaves out, for the OpenAPI description. */
const OMITTED_FIELDS = [...BEARER_FIELDS, "credentialPayload.tx_code"]
    .map((field) => "`" + field + "`")
    .join(", ");

@ApiTags("Session")
@Secured([Role.IssuanceOffer, Role.PresentationRequest, Role.SessionsRead])
@Controller("session")
export class SessionController {
    constructor(
        private readonly sessions: SessionStore,
        private readonly statusListService: StatusListService,
        private readonly logStoreService: SessionLogStoreService,
        private readonly cancelSession: CancelSession,
        private readonly sessionConfig: SessionConfigService,
    ) {}

    /**
     * Retrieves a paginated list of sessions with optional filters.
     */
    @ApiOperation({
        summary: "Get sessions (paginated)",
        description: `${READ_ONLY_NOTE} ${CONFIG_LIMITS_NOTE}`,
    })
    @ApiResponse({ status: 200, type: PaginatedSessionResponseDto })
    @Get()
    @Audited("session_listed", { kind: "read" })
    async getAllSessions(
        @Token() token: TokenPayload,
        @Query() query: SessionQueryDto,
    ): Promise<PaginatedSessionResponseDto> {
        const tenantId = token.entity!.id;
        const [page, retention] = await Promise.all([
            this.sessions.listForTenant(
                tenantId,
                {
                    ...query,
                    hideOpen: readOnlySessionTypes(token),
                    configLimits: sessionConfigLimits(token),
                },
                sessionReadScope(token),
            ),
            this.sessionConfig.getEffectiveConfig(tenantId),
        ]);
        return {
            ...page,
            items: await this.sessions.withDeletionProtection(
                tenantId,
                page.items,
                retention,
            ),
        };
    }

    /**
     * Counts the tenant's sessions per type and status, over all pages.
     */
    @ApiOperation({
        summary: "Get session counts per type and status",
        description:
            "Counts all stored sessions of the tenant, not one page, optionally only those created in a time range. Only the session types and, for a client limited to some configurations, the configurations the caller may read are included.",
    })
    @ApiResponse({ status: 200, type: SessionStatsResponseDto })
    @Get("stats")
    async getSessionStats(
        @Token() token: TokenPayload,
        @Query() query: SessionStatsQueryDto,
    ): Promise<SessionStatsResponseDto> {
        const tenantId = token.entity!.id;
        const [stats, retention] = await Promise.all([
            this.sessions.statsForTenant(
                tenantId,
                sessionReadScope(token),
                query,
                sessionConfigLimits(token),
            ),
            this.sessionConfig.getEffectiveConfig(tenantId),
        ]);
        return { ...stats, retention };
    }

    /**
     * Retrieves the session information for a given session ID.
     * @param id - The identifier of the session.
     */
    @ApiParam({ name: "id", description: "The session ID", type: String })
    @ApiOperation({
        summary: "Get a session",
        description: `${READ_ONLY_NOTE} It gets the other sessions of that type without ${OMITTED_FIELDS}. ${CONFIG_LIMITS_NOTE}`,
    })
    @ApiResponse({ status: 200, type: Session })
    @ApiResponse({ status: 404, description: NOT_FOUND_NOTE })
    @Get(":id")
    @Audited("session_read", { kind: "read", objectId: auditedSessionId })
    async getSession(
        @Param("id", SessionIdPipe) id: string,
        @Token() token: TokenPayload,
    ): Promise<SessionView> {
        const tenantId = token.entity!.id;
        const found = await this.sessions.getForReader(
            tenantId,
            id,
            sessionReadScope(token),
            readOnlySessionTypes(token),
            sessionConfigLimits(token),
        );
        const [session] = await this.sessions.withDeletionProtection(
            tenantId,
            [found],
            await this.sessionConfig.getEffectiveConfig(tenantId),
        );
        // API keys of the webhooks the session calls are write-only.
        const redacted = redactSecrets(
            sessionView(session),
            "parsedWebhook.auth.config.value",
            "credentialPayload.credentialClaims.*.webhook.auth.config.value",
        );
        return readOnlySessionTypes(token).includes(typeOfSession(session))
            ? readOnlySessionView(redacted)
            : redacted;
    }

    /**
     * Deletes a session by its ID
     * @param id
     * @param user
     * @returns
     */
    @Delete(":id")
    // sessions:read only reads sessions.
    @Secured([Role.IssuanceOffer, Role.PresentationRequest])
    @ApiOperation({
        summary: "Delete a session",
        description:
            "Deletes the session with its log entries. Sessions listed with a `deletionProtection` cannot be deleted: a session under legal hold, and, while the tenant keeps issuance records (`keepIssuanceRecords`, default true), an issuance session whose credentials carry a status.",
    })
    @ApiResponse({
        status: 204,
        description:
            "Session deleted. A missing session, a session of another type than the client's roles cover and a session of a configuration outside the client's limits are left untouched and answer 204 as well.",
    })
    @ApiResponse({
        status: 409,
        description:
            "The session is under legal hold, or it is an issuance record the tenant keeps; nothing was changed",
    })
    @HttpCode(204)
    @Audited("session_deleted", { objectId: auditedSessionId })
    async deleteSession(
        @Param("id", SessionIdPipe) id: string,
        @Token() user: TokenPayload,
    ): Promise<void | typeof NOT_CHANGED> {
        const tenantId = user.entity!.id;
        try {
            const deleted = await this.sessions.deleteForTenant(
                tenantId,
                id,
                await this.sessionConfig.getEffectiveConfig(tenantId),
                sessionChangeScope(user),
                sessionConfigLimits(user),
            );
            return deleted ? undefined : NOT_CHANGED;
        } catch (error) {
            if (error instanceof SessionDeletionRefused) {
                throw new ConflictException(error.message);
            }
            throw error;
        }
    }

    /**
     * Cancels a pending issuance offer or presentation request.
     * @param id - The session ID.
     */
    @Post(":id/cancel")
    @Secured([Role.IssuanceOffer, Role.PresentationRequest])
    @ApiParam({ name: "id", description: "The session ID", type: String })
    @ApiOperation({
        summary: "Cancel a pending offer",
        description:
            "Cancels an issuance offer or presentation request that a wallet has not redeemed yet, so it can no longer be used to start a flow. The session is kept with the status `cancelled`. Once a wallet exchanged the offer for tokens, requested a credential with a token of an external authorization server or answered the request, the session can no longer be cancelled; to revoke credentials that were already issued, use `POST /session/revoke`.",
    })
    @ApiBody({ type: CancelSessionDto, required: false })
    @ApiResponse({ status: 204, description: "Session cancelled" })
    @ApiResponse({ status: 404, description: NOT_FOUND_NOTE })
    @ApiResponse({
        status: 409,
        description:
            "A wallet already redeemed the offer, or the session is completed, failed, expired or cancelled",
    })
    @HttpCode(204)
    async cancel(
        @Param("id", SessionIdPipe) id: string,
        @Body() body: CancelSessionDto,
        @Token() token: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        try {
            await this.cancelSession.execute({
                tenantId: token.entity!.id,
                sessionId: id,
                scope: sessionChangeScope(token),
                limits: sessionConfigLimits(token),
                reason: body.reason,
                actor: resolveAuditActor(token),
                requestMeta,
            });
        } catch (error) {
            if (error instanceof SessionNotCancellable) {
                throw new ConflictException(error.message);
            }
            throw error;
        }
    }

    /**
     * Retrieves the log entries for a given session.
     * @param id - The session ID.
     */
    @ApiParam({ name: "id", description: "The session ID", type: String })
    @ApiOperation({ summary: "Get session log entries" })
    @ApiResponse({ status: 200, type: [SessionLogEntryResponseDto] })
    @ApiResponse({ status: 404, description: NOT_FOUND_NOTE })
    @Get(":id/logs")
    @Audited("session_logs_read", { kind: "read", objectId: auditedSessionId })
    async getSessionLogs(
        @Param("id", SessionIdPipe) id: string,
        @Token() token: TokenPayload,
    ): Promise<SessionLogEntryResponseDto[]> {
        await this.sessions.getForReader(
            token.entity!.id,
            id,
            sessionReadScope(token),
            readOnlySessionTypes(token),
            sessionConfigLimits(token),
        );
        return this.logStoreService.findBySessionId(id);
    }

    /**
     * Retrieves the current status of the credentials issued in a session.
     * @param id - The session ID.
     */
    @Get(":id/credential-status")
    @Audited("session_credential_status_read", {
        kind: "read",
        objectId: auditedSessionId,
    })
    // Credential status is issuer data, like changing it with POST /revoke.
    @Secured([Role.IssuanceOffer, Role.CredentialStatus, Role.SessionsRead])
    @ApiParam({ name: "id", description: "The session ID", type: String })
    @ApiOperation({
        summary: "Get the status of the credentials issued in a session",
        description:
            "Lists one entry per issued credential that carries a status, with its current value in the status list and the list's bits per entry, and the cause and reason of its last change. The list is empty when no credential of the session carries a status. `comment` and `changedBy` are only returned to callers with `credentials:status` (included in `issuance:manage`) or `audit:read`. Change the status with `POST /session/revoke`.",
    })
    @ApiResponse({ status: 200, type: [CredentialStatusDto] })
    @ApiResponse({ status: 404, description: NOT_FOUND_NOTE })
    async getCredentialStatus(
        @Param("id", SessionIdPipe) id: string,
        @Token() token: TokenPayload,
    ): Promise<CredentialStatusDto[]> {
        await this.sessions.getForReader(
            token.entity!.id,
            id,
            credentialStatusScope(token),
            readOnlySessionTypes(token),
            sessionConfigLimits(token),
        );
        const entries = await this.statusListService.getSessionStatus(
            token.entity!.id,
            id,
        );
        // The comment and the requester are audit data: only callers that
        // change the status or read the audit log get them.
        const roles = effectiveRoles(token.roles ?? []);
        if (
            roles.includes(Role.CredentialStatus) ||
            roles.includes(Role.AuditRead)
        ) {
            return entries;
        }
        return entries.map(({ comment: _c, changedBy: _b, ...entry }) => entry);
    }

    /**
     * Update the status of the credentials of a specific session.
     * @param value
     * @returns
     */
    @Post("revoke")
    // Changing credential status is an issuer action of its own; clients that
    // only create offers (issuance:offer) or requests may not call it.
    @Secured([Role.CredentialStatus])
    @ApiOperation({
        summary: "Change the status of the credentials issued in a session",
        description:
            "Revokes (1), suspends (2) or reinstates (0) all credentials issued in the session, optionally only those of one credential configuration. Revocation is final. A client limited to some credential configurations (`allowedIssuanceConfigs`) changes only credentials of those; a request that covers a credential of another configuration answers 409 and changes nothing. The `reason`, `comment` and the requesting client or user are stored with every changed entry (see `GET /session/{id}/credential-status`); every changed entry is recorded in the audit log (`credential_status_changed`) and reported with the `credentials.status_changed` webhook event.",
    })
    @ApiResponse({ status: 204, description: "Status updated" })
    @ApiResponse({
        status: 403,
        description:
            "The token has neither credentials:status nor issuance:manage",
    })
    @ApiResponse({
        status: 400,
        description:
            "The status does not fit the status list's bits per entry, or the reason is not one of `STATUS_CHANGE_REASONS`",
    })
    @ApiResponse({
        status: 409,
        description:
            "No status entry for the session, one of a credential configuration outside the client's limits, or a revoked credential would be reinstated or suspended",
    })
    @HttpCode(204)
    async revokeAll(
        @Body() value: StatusUpdateDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        const { reason, comment, ...update } = value;
        await this.statusListService.updateStatus(
            // Status entries outlive their session and keep its ID as text.
            { ...update, sessionId: canonicalUuid(update.sessionId) },
            user.entity!.id,
            sessionConfigLimits(user).issuance,
            apiStatusChange(user, requestMeta, reason, comment),
        );
    }

    /**
     * Update the status of the credentials issued for offers with a reference.
     */
    @Post("revoke-by-reference")
    @Secured([Role.CredentialStatus])
    @ApiOperation({
        summary: "Change the status of the credentials issued for a reference",
        description: `Like \`POST /session/revoke\`, for every credential issued for an offer with the given \`reference\` (all sessions with that reference), optionally only those of one credential configuration. The credentials of a deleted session are found too, unless they were issued before EUDIPLO recorded the reference with the status entry. The answer states how many sessions and credentials the request covered and how many changed. At most ${MAX_ENTRIES_PER_REQUEST} credentials per request; for more, create a bulk revocation.`,
    })
    @ApiResponse({ status: 200, type: StatusChangeResultDto })
    @ApiResponse({
        status: 403,
        description:
            "The token has neither credentials:status nor issuance:manage",
    })
    @ApiResponse({
        status: 400,
        description:
            "The status does not fit the status list's bits per entry, or the reason is not one of `STATUS_CHANGE_REASONS`",
    })
    @ApiResponse({
        status: 409,
        description: `No status entry for the reference, one of a credential configuration outside the client's limits, more than ${MAX_ENTRIES_PER_REQUEST} entries, or a revoked credential would be reinstated or suspended; nothing is changed`,
    })
    @HttpCode(200)
    async revokeByReference(
        @Body() value: StatusUpdateByReferenceDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<StatusChangeResultDto> {
        const { reason, comment, ...update } = value;
        const tenantId = user.entity!.id;
        const sessionIds = await this.sessions.issuanceIdsByReference(
            tenantId,
            value.reference,
            // One more than allowed, so the service can refuse a reference
            // with too many sessions instead of silently leaving some out.
            MAX_ENTRIES_PER_REQUEST + 1,
        );
        const result = await this.statusListService.updateStatusByReference(
            update,
            sessionIds,
            tenantId,
            sessionConfigLimits(user).issuance,
            apiStatusChange(user, requestMeta, reason, comment),
        );
        return {
            sessions: result.sessionIds.length,
            credentials: result.entries,
            changed: result.changed,
            sessionIds: result.sessionIds,
        };
    }
}

/** The context of a status change requested through the API. */
function apiStatusChange(
    token: TokenPayload,
    requestMeta: AuditLogRequestMeta | undefined,
    reason: string | undefined,
    comment: string | undefined,
): StatusChangeContext {
    return {
        cause: "api",
        actor: resolveAuditActor(token),
        ...(reason !== undefined && { reason }),
        ...(comment !== undefined && { comment }),
        ...(requestMeta?.requestId && { requestId: requestMeta.requestId }),
    };
}
