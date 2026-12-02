import type { SessionData } from "../../../../session/domain/session-data.js";
import type { IssuedStatusEntry } from "../../../status-list/domain/issued-status-entry.js";
import type { StatusEntryRelease } from "../../../status-list/ports/status-entry-release.js";

/**
 * Signs a credential whose status entry is already allocated. When signing
 * fails, the entry is released, so a failed attempt leaves no entry behind.
 * When it succeeds, the entry is added to `issued`: a caller that discards
 * the signed credential (a batch request failing at a later key) releases
 * it from there.
 */
export async function signWithStatusEntry(
    statusEntries: StatusEntryRelease,
    session: Pick<SessionData, "tenantId" | "id">,
    entry: IssuedStatusEntry | undefined,
    issued: IssuedStatusEntry[] | undefined,
    sign: () => Promise<string>,
): Promise<string> {
    let credential: string;
    try {
        credential = await sign();
    } catch (error) {
        if (entry) await statusEntries.releaseUnissuedEntries(session, [entry]);
        throw error;
    }
    if (entry) issued?.push(entry);
    return credential;
}
