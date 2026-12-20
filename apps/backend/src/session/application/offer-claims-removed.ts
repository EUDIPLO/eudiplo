import {
    claimsCutoff,
    type SessionRetentionSettings,
} from "../domain/session-retention.js";
import type { SessionRepository } from "../ports/session.repository.js";

/**
 * Whether retention has removed, or is due to remove, the claims of an
 * issuance session created from an offer. Such a session holds its offer
 * request (`credentialPayload`) until retention clears it with the claims.
 * Claims are due once the session is older than the tenant's claim
 * retention (`ttlSeconds`) and no legal hold names it, the rule the
 * retention job applies, so the answer does not wait for the job's next run.
 *
 * Data that depends on the claims, such as a refresh token kept beside
 * them, must not outlive them.
 */
export class OfferClaimsRemoved {
    constructor(
        private readonly sessions: Pick<
            SessionRepository,
            "findForTenant" | "sessionsWithClaimsDue"
        >,
        private readonly retention: {
            getEffectiveConfig(
                tenantId: string,
            ): Promise<Pick<SessionRetentionSettings, "ttlSeconds">>;
        },
        private readonly now: () => number = Date.now,
    ) {}

    /** `false` for a session the tenant does not have. */
    async execute(tenantId: string, sessionId: string): Promise<boolean> {
        const session = await this.sessions.findForTenant(
            tenantId,
            sessionId,
            "issuance",
        );
        if (!session) return false;
        if (!session.credentialPayload) return true;
        const policy = await this.retention.getEffectiveConfig(tenantId);
        const due = await this.sessions.sessionsWithClaimsDue(
            tenantId,
            claimsCutoff(policy, this.now()),
            [session.id],
        );
        return due.length > 0;
    }
}
