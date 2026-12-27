import { ForbiddenException } from "@nestjs/common";
import type { ConfigurationSide } from "../../shared/domain/configuration-side.js";
import { Role } from "./role.enum.js";

/** `errorCode` of the 403 of {@link assertMayChangeSharedResource}. */
export const REFERENCED_BY_OTHER_SIDE = "REFERENCED_BY_OTHER_SIDE";

/** OpenAPI description of that 403. */
export const REFERENCED_BY_OTHER_SIDE_DESCRIPTION =
    "The caller has no role that manages this resource, or (errorCode REFERENCED_BY_OTHER_SIDE) issuance uses it and the caller lacks issuance:manage, or presentations use it and the caller lacks presentation:manage; the message names the missing role";

/** The role that manages each side, and what the message calls the side. */
const SIDES: Record<ConfigurationSide, { role: Role; usedFor: string }> = {
    issuance: { role: Role.Issuances, usedFor: "issuance" },
    presentation: { role: Role.Presentations, usedFor: "presentations" },
};

/**
 * Refuses to change a resource both sides may use (a webhook endpoint, trust
 * list or federation trust anchor) unless the caller manages every side that
 * references it. Otherwise a client of one side could redirect the other
 * side's events or decide whom the other side trusts. An unreferenced
 * resource stays open to either role, which the route's `@Secured` requires.
 *
 * @param callerRoles the token's roles, with the roles they include, so
 * `tenant:admin` passes
 * @param resource names the resource in the message, which says nothing else
 * about the other side: the caller may not read its configuration
 */
export function assertMayChangeSharedResource(
    callerRoles: readonly string[] | undefined,
    resource: string,
    referencedBy: Iterable<ConfigurationSide>,
): void {
    for (const side of new Set(referencedBy)) {
        if (callerRoles?.includes(SIDES[side].role)) continue;
        throw referencedByOtherSide(resource, side);
    }
}

/**
 * The 403 for a change of `resource` by a caller without the role of
 * `side`, which uses it.
 */
export function referencedByOtherSide(
    resource: string,
    side: ConfigurationSide,
): ForbiddenException {
    const { role, usedFor } = SIDES[side];
    return new ForbiddenException(
        `${resource} is used for ${usedFor}, so this also needs the role ${role}.`,
        { errorCode: REFERENCED_BY_OTHER_SIDE },
    );
}

/** The sides whose manage role is among `callerRoles`. */
export function sidesManagedBy(
    callerRoles: readonly string[] | undefined,
): ConfigurationSide[] {
    return (Object.keys(SIDES) as ConfigurationSide[]).filter((side) =>
        callerRoles?.includes(SIDES[side].role),
    );
}

/**
 * The side of a caller that manages one side alone. The roles of a caller
 * that manages both, `tenant:admin` included, do not say which side a
 * shared resource is for.
 */
export function soleSideManagedBy(
    callerRoles: readonly string[] | undefined,
): ConfigurationSide | undefined {
    const sides = sidesManagedBy(callerRoles);
    return sides.length === 1 ? sides[0] : undefined;
}
