import type { SessionCredentialConfigVersion } from "./session-data.js";

/**
 * The session's recorded versions with `applied` replacing the entry of its
 * credential configuration, in the order the entries were first recorded.
 */
export function withCredentialConfigVersion(
    recorded: readonly SessionCredentialConfigVersion[] | null | undefined,
    applied: SessionCredentialConfigVersion,
): SessionCredentialConfigVersion[] {
    const entries = [...(recorded ?? [])];
    const index = entries.findIndex(
        (entry) =>
            entry.credentialConfigurationId ===
            applied.credentialConfigurationId,
    );
    if (index === -1) entries.push(applied);
    else entries[index] = applied;
    return entries;
}
