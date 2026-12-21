import {
    claimsCutoff,
    retentionForTenant,
    SessionCleanupMode,
    type SessionRetentionDefaults,
    type SessionRetentionSettings,
} from "../domain/session-retention.js";
import {
    OPEN_SESSION_STATUSES,
    SessionStatus,
} from "../domain/session-state.js";
import type { SessionRepository } from "../ports/session.repository.js";
import type { SessionRetentionPolicies } from "../ports/session-retention-policies.js";
import type { ChangeSessionState } from "./change-session-state.js";
import type { SessionClaimsHolders } from "./session-claims-holders.js";

/** Sessions asked about at once, to keep each query small. */
const BATCH_SIZE = 500;

type MaintenanceRepository = Pick<
    SessionRepository,
    | "findExpiredSessionsForMaintenance"
    | "deleteSessionsCreatedBefore"
    | "removeClaimsOfSessionsCreatedBefore"
    | "removeClaimsExpiredBefore"
    | "sessionsWithClaimsDue"
    | "removeEvidenceOfSessionsCreatedBefore"
    | "deleteSessionLogsBefore"
    | "deleteOrphanedSessionsCreatedBefore"
>;

/** Privileged, cross-tenant maintenance entry point; never exposed directly to controllers. */
export class CleanupSessions {
    constructor(
        private readonly sessions: MaintenanceRepository,
        private readonly policies: SessionRetentionPolicies,
        private readonly changeState: Pick<ChangeSessionState, "executeFrom">,
        private readonly defaults: SessionRetentionDefaults,
        private readonly claimsHolders: Pick<SessionClaimsHolders, "all"> = {
            all: () => [],
        },
    ) {}

    async execute(): Promise<void> {
        const expired = await this.sessions.findExpiredSessionsForMaintenance(
            new Date(),
        );
        for (const session of expired) {
            // A session finished since the selection keeps its final state.
            await this.changeState.executeFrom(
                session,
                OPEN_SESSION_STATUSES,
                SessionStatus.Expired,
            );
        }

        await this.removeExpiredClaims();

        const tenants = await this.policies.listForMaintenance();
        for (const tenant of tenants) {
            await this.applyRetention(
                tenant.tenantId,
                retentionForTenant(tenant, this.defaults),
            );
        }

        // Preserve the existing empty-tenant guard and default orphan TTL.
        if (tenants.length > 0) {
            await this.sessions.deleteOrphanedSessionsCreatedBefore(
                tenants.map((tenant) => tenant.tenantId),
                new Date(Date.now() - this.defaults.ttlSeconds * 1000),
            );
        }
    }

    /**
     * Claims whose session set an earlier end (`claimsExpireAt`), such as
     * the sessions of a sealed refresh, whatever the tenant's retention.
     * Cheap, so it also runs more often than the full maintenance.
     */
    async removeExpiredClaims(): Promise<void> {
        await this.sessions.removeClaimsExpiredBefore(new Date());
    }

    /**
     * One tenant's retention, category by category. In `full` mode a
     * session is deleted once both its claims and its evidence are due, so
     * evidence kept longer than claims keeps the session until then. Legal
     * holds and kept issuance records are enforced by the repository.
     */
    private async applyRetention(
        tenantId: string,
        policy: SessionRetentionSettings,
    ): Promise<void> {
        const now = Date.now();
        const claimsDueBefore = claimsCutoff(policy, now);
        const evidenceCutoff = new Date(
            now - policy.evidenceRetentionSeconds * 1000,
        );
        // Before sessions are deleted: holders find data by its session.
        await this.removeHeldClaims(tenantId, claimsDueBefore);
        if (policy.cleanupMode === SessionCleanupMode.Full) {
            const deleteCutoff =
                claimsDueBefore < evidenceCutoff
                    ? claimsDueBefore
                    : evidenceCutoff;
            await this.sessions.deleteSessionsCreatedBefore(
                tenantId,
                deleteCutoff,
                {
                    keepIssuanceRecords: policy.keepIssuanceRecords,
                },
            );
        }
        await this.sessions.removeClaimsOfSessionsCreatedBefore(
            tenantId,
            claimsDueBefore,
        );
        await this.sessions.removeEvidenceOfSessionsCreatedBefore(
            tenantId,
            evidenceCutoff,
        );
        if (policy.logRetentionSeconds !== null) {
            await this.sessions.deleteSessionLogsBefore(
                tenantId,
                new Date(now - policy.logRetentionSeconds * 1000),
            );
        }
    }

    /** Data other modules keep beside the claims goes with them. */
    private async removeHeldClaims(
        tenantId: string,
        cutoff: Date,
    ): Promise<void> {
        for (const holder of this.claimsHolders.all()) {
            let after: string | undefined;
            for (;;) {
                const held = await holder.heldSessionIds(tenantId, cutoff, {
                    after,
                    limit: BATCH_SIZE,
                });
                if (held.length === 0) break;
                // Legal holds still apply.
                const due = await this.sessions.sessionsWithClaimsDue(
                    tenantId,
                    cutoff,
                    held,
                );
                if (due.length > 0)
                    await holder.removeForSessions(tenantId, due);
                if (held.length < BATCH_SIZE) break;
                after = held.at(-1);
            }
            await holder.removeWithoutSession?.(tenantId, cutoff);
        }
    }
}
