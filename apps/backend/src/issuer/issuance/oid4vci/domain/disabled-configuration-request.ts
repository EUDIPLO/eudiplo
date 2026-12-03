/**
 * Whether a credential request for a disabled credential configuration is
 * refused. A disabled configuration is still issued to a session whose offer
 * named it (the session got its access token before the configuration was
 * disabled), but never to one that did not: a wallet-initiated session, or
 * one whose wallet put the configuration in its own `authorization_details`.
 */
export function disabledConfigurationRequestRefused(
    configuration: { id: string; disabled?: boolean | null } | null,
    session: {
        credentialConfigurationIds?: readonly string[] | null;
        credentialPayload?: { credentialConfigurationIds?: readonly string[] };
    },
): boolean {
    if (!configuration?.disabled) return false;
    const offered =
        session.credentialConfigurationIds ??
        session.credentialPayload?.credentialConfigurationIds ??
        [];
    return !offered.includes(configuration.id);
}
