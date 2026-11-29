/**
 * A client's allow-list of configuration IDs (`allowedIssuanceConfigs`,
 * `allowedPresentationConfigs`): absent or null allows every configuration,
 * a list only the listed ones, so an empty list allows none.
 */
export type ConfigAllowList = readonly string[] | null | undefined;

/** Whether the allow-list limits the configurations at all (it is a list, empty included). */
export function isConfigAllowListLimited(
    allowed: ConfigAllowList,
): allowed is readonly string[] {
    return allowed != null;
}

/** Whether the allow-list allows the configuration `id`. */
export function configAllowListAllows(
    allowed: ConfigAllowList,
    id: string,
): boolean {
    return allowed == null || allowed.includes(id);
}

/** The IDs of `ids` the allow-list does not allow, in their order. */
export function configsOutsideAllowList(
    allowed: ConfigAllowList,
    ids: readonly string[],
): string[] {
    return ids.filter((id) => !configAllowListAllows(allowed, id));
}
