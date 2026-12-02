import type { SessionData } from "../../../session/domain/session-data.js";
import type { IssuedStatusEntry } from "../domain/issued-status-entry.js";

/**
 * Releases status entries allocated for credentials that were not issued
 * (see `StatusListService.releaseUnissuedEntries`). Never throws.
 */
export interface StatusEntryRelease {
    releaseUnissuedEntries(
        session: Pick<SessionData, "tenantId" | "id">,
        entries: readonly IssuedStatusEntry[],
    ): Promise<void>;
}
