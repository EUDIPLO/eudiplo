/**
 * Allow-list changes of 11.0 for file-managed clients.
 *
 * Before 11.0 an empty `allowedIssuanceConfigs` or `allowedPresentationConfigs`
 * allowed every configuration, as an absent or null one does; since 11.0 an
 * empty list allows none. So that no client loses access on the upgrade, the
 * Client v2 to v3 file migration removes empty lists, as the database
 * migration turns stored ones into null.
 */

/** The allow-list fields of a client spec. */
const CLIENT_ALLOW_LIST_FIELDS = [
    "allowedPresentationConfigs",
    "allowedIssuanceConfigs",
] as const;

/**
 * `spec` without its empty allow-lists, and the fields it removed. Returns
 * `spec` itself when there is none.
 */
export function withoutEmptyAllowLists(spec: Record<string, unknown>): {
    spec: Record<string, unknown>;
    removed: string[];
} {
    const removed = CLIENT_ALLOW_LIST_FIELDS.filter((field) => {
        const value = spec[field];
        return Array.isArray(value) && value.length === 0;
    });
    if (removed.length === 0) return { spec, removed: [] };
    const result = { ...spec };
    for (const field of removed) delete result[field];
    return { spec: result, removed };
}

/**
 * The specs other than `spec` that `withoutEmptyAllowLists` turns into
 * `spec`: each allow-list field `spec` lacks may have been an empty list.
 * Source hashes depend on the key order, which the removal loses, so every
 * position of the field is a candidate.
 */
export function specsWithEmptyAllowLists(
    spec: Record<string, unknown>,
): Record<string, unknown>[] {
    let candidates = [spec];
    for (const field of CLIENT_ALLOW_LIST_FIELDS) {
        if (field in spec) continue;
        candidates = candidates.flatMap((candidate) => [
            candidate,
            ...withKeyAtEveryPosition(candidate, field, []),
        ]);
    }
    const seen = new Set([JSON.stringify(spec)]);
    return candidates.filter((candidate) => {
        const key = JSON.stringify(candidate);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** `spec` with `key` set to `value`, once at each position among its keys. */
function withKeyAtEveryPosition(
    spec: Record<string, unknown>,
    key: string,
    value: unknown,
): Record<string, unknown>[] {
    const entries = Object.entries(spec);
    return Array.from({ length: entries.length + 1 }, (_, index) =>
        Object.fromEntries([
            ...entries.slice(0, index),
            [key, value],
            ...entries.slice(index),
        ]),
    );
}
