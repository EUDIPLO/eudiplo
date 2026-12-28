import { NotSupportedError } from "../../shared/domain/not-supported-error.js";
import { ManagedUserDto } from "./dto/managed-user.dto.js";
import type { CreateUser, UpdateUser } from "./schemas/create-user.schema.js";

export const USERS_PROVIDER = "USERS_PROVIDER";

/** The answer for an unknown user and for one outside the caller's tenant. */
export const USER_NOT_FOUND = "User not found";

/**
 * EUDIPLO manages people only through Keycloak's admin API. The built-in
 * server has none, and with `OIDC_PROVIDER=generic` the identity provider
 * manages them.
 */
export class UserManagementNotSupported extends NotSupportedError {
    private static readonly reasons = {
        builtin:
            "Human user management is only available when EUDIPLO is configured with Keycloak as its external OIDC provider.",
        generic:
            "Users are managed in the identity provider (OIDC_PROVIDER=generic).",
    };

    constructor(mode: "builtin" | "generic") {
        super(UserManagementNotSupported.reasons[mode]);
        this.name = "UserManagementNotSupported";
    }
}

export abstract class UsersProvider {
    abstract getUsers(tenantId: string): Promise<ManagedUserDto[]>;

    abstract getUser(tenantId: string, userId: string): Promise<ManagedUserDto>;

    /**
     * Roles of a user of the tenant for the authorization check before the
     * user is changed or deleted: its effective EUDIPLO roles, including those
     * from groups and composite roles, plus any client role as
     * `<client>/<role>`.
     * @returns The roles, or `undefined` when the tenant has no such user
     */
    abstract getUserRoles(
        tenantId: string,
        userId: string,
    ): Promise<string[] | undefined>;

    abstract addUser(
        tenantId: string,
        dto: CreateUser,
    ): Promise<ManagedUserDto>;

    /**
     * Changes a user of the tenant. For an account that EUDIPLO did not
     * create, only the roles can change: a request that sets the password or
     * enables or disables it is refused before anything changes.
     */
    abstract updateUser(
        tenantId: string,
        userId: string,
        dto: UpdateUser,
    ): Promise<ManagedUserDto>;

    /**
     * Deletes the account if EUDIPLO created it and it has no rights beyond
     * the tenant; any other account stays at the identity provider and only
     * loses the tenant.
     */
    abstract removeUser(tenantId: string, userId: string): Promise<void>;

    /**
     * Removes the accounts that the identity provider holds from a tenant, as
     * they would outlive the tenant's rows, so that a tenant created later
     * with the same ID does not admit them. Deletes only those EUDIPLO
     * created that have no rights beyond the tenant. Can be repeated after a
     * failure.
     * @param onProgress Called while accounts are removed; stops the removal
     * by throwing a `ConflictError`, which is passed on
     * @returns How many accounts were removed; 0 where the database holds all
     */
    abstract removeTenantUsers(
        tenantId: string,
        onProgress?: () => Promise<void>,
    ): Promise<number>;

    /** How many accounts the identity provider holds for the tenant ID. */
    abstract countTenantUsers(tenantId: string): Promise<number>;
}
