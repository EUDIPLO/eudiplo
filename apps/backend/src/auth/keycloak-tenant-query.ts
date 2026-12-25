/** Entries a page of a Keycloak list holds. */
const PAGE_SIZE = 100;

/**
 * Every entry of a Keycloak list that carries the attribute
 * `tenant_id=<tenantId>`, read page by page.
 *
 * Keycloak filters by the attribute (`q`), and `owner` checks each entry
 * again: a Keycloak that ignores `q` answers with every entry, and the
 * result is still only the tenant's. An ID that `q` cannot express
 * unquoted is not sent, for the same reason.
 */
export async function keycloakEntriesOfTenant<Entry>(
    find: (query: {
        q?: string;
        first: number;
        max: number;
    }) => Promise<Entry[]>,
    owner: (entry: Entry) => string | undefined,
    tenantId: string,
): Promise<Entry[]> {
    const q = /^[\w.-]+$/.test(tenantId) ? `tenant_id:${tenantId}` : undefined;
    const found: Entry[] = [];
    for (let first = 0; ; first += PAGE_SIZE) {
        const page = await find({ q, first, max: PAGE_SIZE });
        found.push(...page.filter((entry) => owner(entry) === tenantId));
        if (page.length < PAGE_SIZE) return found;
    }
}
