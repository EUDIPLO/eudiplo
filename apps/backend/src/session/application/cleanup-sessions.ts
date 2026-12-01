import {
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

type MaintenanceRepository = Pick<
    SessionRepository,
    | "findExpiredSessionsForMaintenance"
    | "deleteSessionsCreatedBefore"
    | "removeClaimsOfSessionsCreatedBefore"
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
        const claimsCutoff = new Date(now - policy.ttlSeconds * 1000);
        const evidenceCutoff = new Date(
            now - policy.evidenceRetentionSeconds * 1000,
        );
        if (policy.cleanupMode === SessionCleanupMode.Full) {
            const deleteCutoff =
                claimsCutoff < evidenceCutoff ? claimsCutoff : evidenceCutoff;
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
            claimsCutoff,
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
}
