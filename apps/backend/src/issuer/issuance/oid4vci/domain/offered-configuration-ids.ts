/**
 * The credential configuration IDs a session's offer names: the plaintext
 * copy the session keeps, else those of its offer request. Empty for a
 * session without an offer.
 */
export function offeredConfigurationIds(session: {
    credentialConfigurationIds?: readonly string[] | null;
    credentialPayload?: unknown;
}): string[] {
    const ids: unknown =
        session.credentialConfigurationIds ??
        (
            session.credentialPayload as
                | { credentialConfigurationIds?: unknown }
                | undefined
        )?.credentialConfigurationIds;
    return Array.isArray(ids)
        ? ids.filter((id): id is string => typeof id === "string")
        : [];
}
