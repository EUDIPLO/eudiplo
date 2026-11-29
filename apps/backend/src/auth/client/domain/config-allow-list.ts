/**
 * A client's allow-list of configuration IDs (`allowedIssuanceConfigs`,
 * `allowedPresentationConfigs`): null, like an absent list, allows every
 * configuration, a list only the listed ones, so an empty list allows none.
 */
export type ConfigAllowList = readonly string[] | null;

/** Whether the allow-list limits the configurations at all (it is a list, empty included). */
export function isConfigAllowListLimited(
    allowed: ConfigAllowList | undefined,
): allowed is readonly string[] {
    return allowed != null;
}

/** Whether the allow-list allows the configuration `id`; an absent list allows all. */
export function configAllowListAllows(
    allowed: ConfigAllowList | undefined,
    id: string,
): boolean {
    return allowed == null || allowed.includes(id);
}

/** The IDs of `ids` the allow-list does not allow, in their order. */
export function configsOutsideAllowList(
    allowed: ConfigAllowList | undefined,
    ids: readonly string[],
): string[] {
    return ids.filter((id) => !configAllowListAllows(allowed, id));
}
