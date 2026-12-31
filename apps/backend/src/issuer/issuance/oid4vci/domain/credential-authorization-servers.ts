/**
 * A credential configuration that names the authorization servers allowed to
 * authorize it (`authorizationServers`), by the IDs of their entries in the
 * issuance configuration.
 */
export interface BoundCredentialConfiguration {
    id: string;
    authorizationServers: readonly string[];
}

/**
 * The configurations among `bound` that the authorization server entry
 * `serverId` may not authorize, by ID. A server without an enabled entry
 * (`undefined`: disabled or removed since its token was issued) may
 * authorize none of them.
 */
export function notAuthorizedBy(
    bound: readonly BoundCredentialConfiguration[],
    serverId: string | undefined,
): string[] {
    return bound
        .filter(
            ({ authorizationServers }) =>
                serverId === undefined ||
                !authorizationServers.includes(serverId),
        )
        .map(({ id }) => id)
        .sort((left, right) => left.localeCompare(right));
}

/** What a wallet is told when it asks a server for such a configuration. */
export function notAuthorizedDescription(ids: readonly string[]): string {
    return `This authorization server does not authorize: ${ids.join(", ")}`;
}
