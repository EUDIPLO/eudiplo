import { Role } from "../roles/role.enum.js";

/**
 * The two sides of a tenant. Each has a manage role of its own, and a
 * client of one side reads and changes nothing of the other.
 */
export type ConfigurationSide = "issuance" | "presentation";

const SIDES: readonly ConfigurationSide[] = ["issuance", "presentation"];

/** The role that manages the configuration of a side. */
const SIDE_MANAGE_ROLE: Record<ConfigurationSide, Role> = {
    issuance: Role.Issuances,
    presentation: Role.Presentations,
};

/** The side a kind of configuration belongs to. */
const KIND_SIDE: Record<string, ConfigurationSide | undefined> = {
    CredentialConfig: "issuance",
    IssuanceConfig: "issuance",
    PresentationConfig: "presentation",
};

/**
 * The sides of the configurations of these kinds, each once. A kind this
 * does not know counts for both sides, so that a reference of a new kind
 * is not left out of a check.
 */
export function sidesOfKinds(kinds: Iterable<string>): ConfigurationSide[] {
    return [
        ...new Set([...kinds].flatMap((kind) => KIND_SIDE[kind] ?? SIDES)),
    ].sort((a, b) => a.localeCompare(b));
}

/**
 * The sides among `sides` that `roles` do not manage. `roles` are the
 * effective roles of a token, so `tenant:admin` manages both.
 */
export function sidesNotManagedBy(
    roles: readonly string[] | undefined,
    sides: Iterable<ConfigurationSide>,
): ConfigurationSide[] {
    return [...new Set(sides)]
        .filter((side) => !roles?.includes(SIDE_MANAGE_ROLE[side]))
        .sort((a, b) => a.localeCompare(b));
}

/**
 * The side of a caller that manages one side only: what it creates belongs
 * to that side. `undefined` for a caller that manages both sides, or
 * neither: its roles do not say which side a new resource is for.
 */
export function soleSideManagedBy(
    roles: readonly string[] | undefined,
): ConfigurationSide | undefined {
    const managed = SIDES.filter((side) =>
        roles?.includes(SIDE_MANAGE_ROLE[side]),
    );
    return managed.length === 1 ? managed[0] : undefined;
}

/**
 * A resource both sides may manage (a webhook endpoint, a trust list, a
 * federation trust anchor) is used by a side the caller does not manage.
 * Changing it would change what that side sends, or whom it trusts, so the
 * change needs that side's manage role as well.
 */
export class UsedByOtherSideError extends Error {
    /** The manage roles the caller lacks, one for each of `sides`. */
    readonly requiredRoles: readonly string[];

    constructor(
        what: string,
        /** The sides that use the resource and the caller does not manage. */
        readonly sides: readonly ConfigurationSide[],
        /** What the caller tried, as the subject of "needs <roles>". */
        action = "changing it",
    ) {
        const roles = sides.map((side) => SIDE_MANAGE_ROLE[side]);
        super(
            `${what} is used by the ${sides.join(" and ")} side, so ${action} needs ${roles.join(" and ")} as well (tenant:admin includes both)`,
        );
        this.name = "UsedByOtherSideError";
        this.requiredRoles = roles;
    }
}

/**
 * Refuses a change of `what` when it is used by a side that `roles` do not
 * manage.
 *
 * @throws UsedByOtherSideError
 */
export function assertManagesSides(
    what: string,
    roles: readonly string[] | undefined,
    sides: Iterable<ConfigurationSide>,
    action?: string,
): void {
    const missing = sidesNotManagedBy(roles, sides);
    if (missing.length > 0)
        throw new UsedByOtherSideError(what, missing, action);
}
