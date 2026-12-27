import { SetMetadata } from "@nestjs/common";
import { Role } from "./role.enum.js";

export const ROLES_KEY = "roles";

/** `any`: one of the roles is enough. `all`: the token needs every role. */
export type RoleMatch = "any" | "all";

/** Role check of a handler or controller, read by the RolesGuard. */
export interface RoleRequirement {
    roles: Role[];
    match: RoleMatch;
}

/**
 * Whether `granted`, the effective roles of a token, meet the requirement. An
 * empty list denies in both modes; `[].every()` alone would allow.
 */
export function meetsRoleRequirement(
    { roles, match }: RoleRequirement,
    granted: readonly Role[] = [],
): boolean {
    const has = (role: Role) => granted.includes(role);
    return match === "all"
        ? roles.length > 0 && roles.every(has)
        : roles.some(has);
}

export const Roles = (roles: Role[], match: RoleMatch) =>
    SetMetadata(ROLES_KEY, { roles, match } satisfies RoleRequirement);
