/** A credential configuration and the authorization servers it names. */
export interface AuthorizationServerReference {
    /** ID of the credential configuration. */
    id: string;
    /** The entry IDs its `authorizationServers` names. */
    authorizationServers: readonly string[];
}

/**
 * The entry IDs a change of `authorizationServers` takes away: stored IDs the
 * next list no longer has. A renamed entry counts, its old ID is gone.
 */
export function removedAuthorizationServerIds(
    stored: unknown,
    next: ReadonlyArray<{ id?: string }>,
): string[] {
    const kept = new Set(next.map((server) => server.id));
    return (Array.isArray(stored) ? stored : [])
        .map((server: { id?: unknown } | null) => server?.id)
        .filter((id): id is string => typeof id === "string" && !kept.has(id));
}

/**
 * Why removed entries cannot go while credential configurations name them,
 * or `undefined` when none does: such a configuration would name an entry
 * that does not exist and would not be issued any more.
 */
export function referencedAuthorizationServerRefusal(
    removed: readonly string[],
    references: readonly AuthorizationServerReference[],
): string | undefined {
    const problems = [...removed]
        .sort((left, right) => left.localeCompare(right))
        .map((serverId) => ({
            serverId,
            configurations: references
                .filter((reference) =>
                    reference.authorizationServers.includes(serverId),
                )
                .map((reference) => `'${reference.id}'`)
                .sort((left, right) => left.localeCompare(right)),
        }))
        .filter(({ configurations }) => configurations.length > 0)
        .map(
            ({ serverId, configurations }) =>
                `'${serverId}' (named by ${configurations.join(", ")})`,
        );
    if (problems.length === 0) return undefined;
    return `Authorization servers that credential configurations name in authorizationServers cannot be removed or renamed: ${problems.join("; ")}. Change authorizationServers of these credential configurations first, or disable the authorization server instead.`;
}
