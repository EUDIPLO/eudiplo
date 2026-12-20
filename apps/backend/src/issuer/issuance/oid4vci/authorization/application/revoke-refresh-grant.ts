import type { SessionStore } from "../../../../../session/application/session-store.js";
import type { SessionConfigLimits } from "../../../../../session/domain/session-list.js";
import { ConflictError } from "../../../../../shared/domain/conflict-error.js";
import type { ChainedAsSessionRepository } from "../ports/chained-as-session.repository.js";
import type { RefreshGrantRepository } from "../ports/refresh-grant.repository.js";

/** The session belongs to no sealed refresh grant (HTTP 409). */
export class NoSealedRefreshGrant extends ConflictError {
    constructor() {
        super(
            'The session belongs to no refresh grant that carries the claims (refreshTokenClaims: "token")',
        );
        this.name = "NoSealedRefreshGrant";
    }
}

export interface RevokeRefreshGrantCommand {
    tenantId: string;
    /** Any issuance session of the grant: the first one or one of a refresh. */
    sessionId: string;
    /** The configurations the caller is limited to, see `sessionConfigLimits`. */
    limits?: SessionConfigLimits;
}

/**
 * Stops the sealed refresh grant (`refreshTokenClaims: "token"`) an issuance
 * session belongs to: its refresh token can no longer refresh, on the
 * built-in authorization server (the grant record is deleted) as on the
 * chained and OID4VP ones (the authorization session drops its refresh
 * token). Credentials already issued keep their status; revoke them with
 * `POST /session/revoke`. Repeating it changes nothing.
 */
export class RevokeRefreshGrant {
    constructor(
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly grants: Pick<RefreshGrantRepository, "delete">,
        private readonly chainedSessions: Pick<
            ChainedAsSessionRepository,
            "revokeRefreshToken"
        >,
    ) {}

    /**
     * @returns the ID of the grant, or `undefined` when it was stopped
     * already
     * @throws SessionNotFound when the tenant has no such issuance session
     * within `limits`
     * @throws NoSealedRefreshGrant when the session belongs to no grant
     */
    async execute(
        command: RevokeRefreshGrantCommand,
    ): Promise<string | undefined> {
        const session = await this.sessions.getForTenant(
            command.tenantId,
            command.sessionId,
            "issuance",
            command.limits,
        );
        const grantId = session.refreshGrantId;
        if (!grantId) throw new NoSealedRefreshGrant();
        // The ID names a record of one of the two kinds; the other finds none.
        const deleted = await this.grants.delete(command.tenantId, grantId);
        const revoked = await this.chainedSessions.revokeRefreshToken(
            command.tenantId,
            grantId,
        );
        return deleted || revoked ? grantId : undefined;
    }
}
