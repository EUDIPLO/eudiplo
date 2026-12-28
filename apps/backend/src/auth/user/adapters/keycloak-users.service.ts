import { randomBytes } from "node:crypto";
import KeycloakAdminClient from "@keycloak/keycloak-admin-client";
import type GroupRepresentation from "@keycloak/keycloak-admin-client/lib/defs/groupRepresentation.js";
import type {
    UserProfileAttribute,
    UserProfileConfig,
} from "@keycloak/keycloak-admin-client/lib/defs/userProfileMetadata.js";
import type UserRepresentation from "@keycloak/keycloak-admin-client/lib/defs/userRepresentation.js";
import { Credentials } from "@keycloak/keycloak-admin-client/lib/utils/auth.js";
import {
    BadGatewayException,
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { decodeJwt } from "jose";
import { keycloakAuthorizationRoles } from "../../keycloak-authorization-roles.js";
import { syncEudiploRealmRoles } from "../../keycloak-realm-roles.js";
import { ROLE_MODEL_11_MARKER } from "../../keycloak-role-model-upgrade.js";
import {
    allKeycloakPages,
    CREATED_BY_EUDIPLO_ATTRIBUTE,
    ignoreNotFound,
    orBadGateway,
    removeAllListed,
    TENANT_ATTRIBUTE,
} from "../../keycloak-tenant-identities.js";
import { allRoles, isRole, Role } from "../../roles/role.enum.js";
import { ManagedUserDto } from "../dto/managed-user.dto.js";
import type { CreateUser, UpdateUser } from "../schemas/create-user.schema.js";
import { USER_NOT_FOUND, UsersProvider } from "../user.provider.js";

const letAdminsEdit = (attribute: string): string =>
    `In Keycloak, open Realm settings > User profile > ${attribute} and set "Who can edit?" to Admin only.`;
const LET_ADMINS_EDIT = letAdminsEdit(TENANT_ATTRIBUTE);

const onlyAdminsEdit = (edit: string[]): boolean =>
    edit.length === 1 && edit[0] === "admin";

/** The value of an attribute that has only one. */
function attributeOf(
    user: UserRepresentation,
    name: string,
): string | undefined {
    const value: unknown = user.attributes?.[name];
    const first: unknown = Array.isArray(value) ? value[0] : value;
    return typeof first === "string" ? first : undefined;
}

/**
 * Whether EUDIPLO may delete the account, set its password and enable or
 * disable it, not only change its roles and take it out of its tenant.
 */
const isCreatedByEudiplo = (user: UserRepresentation): boolean =>
    attributeOf(user, CREATED_BY_EUDIPLO_ATTRIBUTE) === "true";

/** Declares a user attribute that only administrators may see and edit. */
const adminOnlyAttribute = (
    name: string,
    displayName: string,
): UserProfileAttribute => ({
    name,
    displayName,
    multivalued: false,
    permissions: { view: ["admin"], edit: ["admin"] },
});

@Injectable()
export class KeycloakUsersProvider extends UsersProvider {
    private kc!: KeycloakAdminClient;
    private readonly logger = new Logger(KeycloakUsersProvider.name);

    constructor(private readonly configService: ConfigService) {
        super();
    }

    async onModuleInit() {
        const oidc = this.configService.getOrThrow<string>("OIDC");
        const [baseUrl, realmName] = oidc.split("/realms/");
        this.kc = new KeycloakAdminClient({ baseUrl, realmName });

        const creds: Credentials = {
            grantType: "client_credentials",
            clientId: this.configService.getOrThrow("OIDC_CLIENT_ID"),
            clientSecret: this.configService.getOrThrow("OIDC_CLIENT_SECRET"),
        };

        await this.kc.auth(creds);
        await this.ensureTenantOwnershipAttribute();
        await this.ensureCreatedByEudiploAttribute();
        const accessToken = await this.kc.getAccessToken();
        const payload = decodeJwt(accessToken!);
        const refreshMs =
            Math.max(5, payload.exp! - Date.now() / 1000 - 10) * 1000;

        setInterval(async () => {
            try {
                await this.kc.auth(creds);
            } catch {
                // ignore; next interval will retry
            }
        }, refreshMs);
    }

    async getUsers(tenantId: string): Promise<ManagedUserDto[]> {
        const users = await this.kcUsersOf(tenantId);
        return Promise.all(
            users
                .filter((user) => !user.serviceAccountClientId)
                .map((user) => this.mapUser(user)),
        );
    }

    async getUser(tenantId: string, userId: string): Promise<ManagedUserDto> {
        const user = await this.userOfTenant(tenantId, userId);
        if (!user) {
            throw new NotFoundException(USER_NOT_FOUND);
        }
        return this.mapUser(user);
    }

    async getUserRoles(
        tenantId: string,
        userId: string,
    ): Promise<string[] | undefined> {
        const user = await this.userOfTenant(tenantId, userId);
        return user && keycloakAuthorizationRoles(this.kc, user.id);
    }

    async addUser(tenantId: string, dto: CreateUser): Promise<ManagedUserDto> {
        const existing = (
            await this.kc.users.find({ username: dto.username, exact: true })
        )[0];
        if (existing?.id) {
            throw new ConflictException(
                `The username '${dto.username}' is already taken in the Keycloak realm, possibly by an account outside this tenant`,
            );
        }

        const attributes = {
            [TENANT_ATTRIBUTE]: [tenantId],
            [CREATED_BY_EUDIPLO_ATTRIBUTE]: ["true"],
        };
        const created = await this.kc.users.create({
            username: dto.username,
            email: this.resolveUserEmail(
                { username: dto.username, email: undefined },
                tenantId,
            ),
            enabled: dto.enabled ?? true,
            attributes,
        });

        const userId =
            created.id ??
            (
                await this.kc.users.find({
                    username: dto.username,
                    exact: true,
                })
            )[0]?.id;
        if (!userId) {
            throw new Error(
                `User '${dto.username}' creation did not return an id`,
            );
        }

        if (!(await this.userOfTenant(tenantId, userId))) {
            // Keycloak drops an attribute nobody may edit without an error, and
            // no tenant could see or delete an account without its tenant.
            this.logger.error(
                `Keycloak did not keep the attribute '${TENANT_ATTRIBUTE}' of the new user '${userId}', so the account is deleted again. ${LET_ADMINS_EDIT}`,
            );
            await orBadGateway(
                this.logger,
                `The user was not created completely: Keycloak did not keep its attribute '${TENANT_ATTRIBUTE}', and its account '${userId}' could not be deleted again. The operator must delete the account and let admins edit that attribute in Keycloak.`,
                () => this.kc.users.del({ id: userId }),
            );
            throw new BadGatewayException(
                `The user was not created: Keycloak did not keep its attribute '${TENANT_ATTRIBUTE}'. The operator must let admins edit that attribute in Keycloak.`,
            );
        }

        const temporaryPassword = this.generateTemporaryPassword();

        await this.kc.users.resetPassword({
            id: userId,
            credential: {
                temporary: true,
                type: "password",
                value: temporaryPassword,
            },
        });

        await this.syncRoles(userId, dto.roles ?? []);

        const createdUser = await this.getUser(tenantId, userId);
        return {
            ...createdUser,
            temporaryPassword,
        };
    }

    async updateUser(
        tenantId: string,
        userId: string,
        dto: UpdateUser,
    ): Promise<ManagedUserDto> {
        const user = await this.userOfTenant(tenantId, userId);
        if (!user) {
            throw new NotFoundException(USER_NOT_FOUND);
        }

        if (isCreatedByEudiplo(user)) {
            await this.updateAccount(user, tenantId, dto);
        } else {
            // Before the roles change, so that a refused request changes nothing.
            this.ensureAccountUnchanged(user, dto);
        }

        if (dto.roles) {
            await this.syncRoles(userId, dto.roles);
        }

        return this.getUser(tenantId, userId);
    }

    /** Changes the account itself; only for one that EUDIPLO created. */
    private async updateAccount(
        user: UserRepresentation,
        tenantId: string,
        dto: UpdateUser,
    ): Promise<void> {
        const id = user.id!;
        // Keycloak clears the fields and attributes an update leaves out.
        await this.kc.users.update(
            { id },
            {
                ...user,
                email: this.resolveUserEmail(user, tenantId),
                enabled: dto.enabled ?? user.enabled,
                attributes: {
                    ...user.attributes,
                    [TENANT_ATTRIBUTE]: [tenantId],
                },
            },
        );

        if (dto.password) {
            await this.kc.users.resetPassword({
                id,
                credential: {
                    temporary: false,
                    type: "password",
                    value: dto.password,
                },
            });
        }
    }

    /**
     * Refuses to set the password of an account that EUDIPLO did not create,
     * or to enable or disable it: both count for every application of the
     * realm, and with a new password the caller could sign in there as that
     * person.
     */
    private ensureAccountUnchanged(
        user: UserRepresentation,
        dto: UpdateUser,
    ): void {
        const changesEnabled =
            dto.enabled !== undefined && dto.enabled !== (user.enabled ?? true);
        if (dto.password === undefined && !changesEnabled) return;
        throw new ConflictException(
            `The Keycloak account of user '${user.username}' is not marked as created by EUDIPLO, so other applications may use it. Set its password, or enable or disable it, in Keycloak. Nothing was changed.`,
        );
    }

    async removeUser(tenantId: string, userId: string): Promise<void> {
        const user = await this.userOfTenant(tenantId, userId);
        if (!user) return;
        await ignoreNotFound(
            this.deleteOrDetach(user, tenantId, () =>
                this.kcClientsWithRoles(),
            ),
        );
    }

    /**
     * Removes the people of the tenant from Keycloak. Only an account that
     * EUDIPLO created and that has no rights beyond the tenant is deleted. Any
     * other loses its `tenant_id`, so that no operator or user of another
     * application is deleted with a tenant.
     */
    removeTenantUsers(
        tenantId: string,
        onProgress?: () => Promise<void>,
    ): Promise<number> {
        return orBadGateway(
            this.logger,
            `Keycloak did not remove every user of tenant '${tenantId}', so the tenant was not deleted. Some of its users and clients may already be removed. Delete the tenant again.`,
            () => {
                let applications: Promise<string[]> | undefined;
                return removeAllListed(
                    () => this.kcUsersOf(tenantId),
                    (user) =>
                        this.deleteOrDetach(
                            user,
                            tenantId,
                            () => (applications ??= this.kcClientsWithRoles()),
                        ),
                    onProgress,
                );
            },
        );
    }

    countTenantUsers(tenantId: string): Promise<number> {
        return orBadGateway(
            this.logger,
            `Keycloak did not list the users with ${TENANT_ATTRIBUTE} '${tenantId}', so the tenant was not created. Send the request again.`,
            async () => (await this.kcUsersOf(tenantId)).length,
        );
    }

    /** The people whose tenant is exactly this one. */
    private async kcUsersOf(tenantId: string): Promise<UserRepresentation[]> {
        const quoted = tenantId.replace(/["\\]/g, String.raw`\$&`);
        const users = await allKeycloakPages((query) =>
            this.kc.users.find({
                ...query,
                q: `${TENANT_ATTRIBUTE}:"${quoted}"`,
            }),
        );
        // Keycloak's search ignores case, tenant IDs do not.
        return users.filter(
            (user) => this.getTenantOwnerFromKcUser(user) === tenantId,
        );
    }

    /**
     * Deletes the account if EUDIPLO created it and it has no rights beyond
     * the tenant, and otherwise only takes the tenant from it.
     * @param applications Internal IDs of the Keycloak clients with roles
     */
    private async deleteOrDetach(
        user: UserRepresentation,
        tenantId: string,
        applications: () => Promise<string[]>,
    ): Promise<void> {
        const id = user.id!;
        if (!isCreatedByEudiplo(user)) {
            await this.detachFromTenant(
                user,
                tenantId,
                "it is not marked as created by EUDIPLO",
            );
        } else if (await this.hasRightsBeyondTenant(id, await applications())) {
            await this.detachFromTenant(
                user,
                tenantId,
                `it has ${Role.Tenants} or roles of another client`,
            );
        } else {
            await this.kc.users.del({ id });
        }
    }

    /**
     * Whether a person manages tenants or has roles of a Keycloak client,
     * such as `realm-management` or another application's. The roles of
     * Keycloak's account console, which everyone has, do not count. Roles from
     * groups and composite roles do: a deleted account cannot be restored.
     */
    private async hasRightsBeyondTenant(
        userId: string,
        kcClientIds: string[],
    ): Promise<boolean> {
        const realmRoles = await this.kc.users.listCompositeRealmRoleMappings({
            id: userId,
        });
        if (realmRoles.some((role) => role.name === Role.Tenants)) return true;
        for (const clientUniqueId of kcClientIds) {
            const roles = await this.kc.users.listCompositeClientRoleMappings({
                id: userId,
                clientUniqueId,
            });
            if (roles.length > 0) return true;
        }
        return false;
    }

    /** Internal IDs of the Keycloak clients that define roles. */
    private async kcClientsWithRoles(): Promise<string[]> {
        const clients = await allKeycloakPages((query) =>
            this.kc.clients.find(query),
        );
        const withRoles: string[] = [];
        for (const { id, clientId } of clients) {
            if (!id || clientId === "account") continue;
            const roles = await this.kc.clients.listRoles({ id });
            if (roles.length > 0) withRoles.push(id);
        }
        return withRoles;
    }

    /**
     * Takes the tenant from an account that stays in Keycloak, and the mark of
     * EUDIPLO: whoever uses the account from now on did not get it from here.
     */
    private async detachFromTenant(
        user: UserRepresentation,
        tenantId: string,
        reason: string,
    ): Promise<void> {
        const group = await this.groupWithTenant(user.id!);
        if (group) {
            throw new ConflictException(
                `User '${user.username}' cannot be taken out of tenant '${tenantId}': the Keycloak group '${group}' gives its members a ${TENANT_ATTRIBUTE}. Remove the attribute from the group, or the user from the group, first.`,
            );
        }
        const {
            [TENANT_ATTRIBUTE]: _tenant,
            [CREATED_BY_EUDIPLO_ATTRIBUTE]: _created,
            ...attributes
        } = user.attributes ?? {};
        // Keycloak clears the fields an update with attributes leaves out.
        await this.kc.users.update({ id: user.id! }, { ...user, attributes });
        // Keycloak accepts the update but keeps a value a read-only LDAP
        // mapper supplies; the person would keep access to the tenant.
        const updated = await this.kc.users.findOne({ id: user.id! });
        if (updated && this.getTenantOwnerFromKcUser(updated) === tenantId) {
            throw new ConflictException(
                `Keycloak did not remove ${TENANT_ATTRIBUTE} from user '${user.username}', so it still belongs to tenant '${tenantId}'. The attribute probably comes from an LDAP or identity provider mapper: remove it there first.`,
            );
        }
        this.logger.warn(
            `User '${user.id}' was removed from tenant '${tenantId}' but keeps the Keycloak account, without ${TENANT_ATTRIBUTE}: ${reason}`,
        );
    }

    /**
     * The path of a group that gives the person a tenant. Without a value of
     * their own, Keycloak puts the one of a group into the token, also of a
     * group above it: the person would stay in the tenant, or get into another
     * one with the roles of this one.
     */
    private async groupWithTenant(userId: string): Promise<string | undefined> {
        const groups = await allKeycloakPages((query) =>
            this.kc.users.listGroups({
                ...query,
                id: userId,
                briefRepresentation: false,
            }),
        );
        for (const member of groups) {
            let group: GroupRepresentation | undefined = member;
            while (group) {
                const tenants: unknown = group.attributes?.[TENANT_ATTRIBUTE];
                if (Array.isArray(tenants) && tenants.some(Boolean)) {
                    return group.path ?? group.name;
                }
                group = group.parentId
                    ? await this.kc.groups.findOne({ id: group.parentId })
                    : undefined;
            }
        }
        return undefined;
    }

    private getTenantOwnerFromKcUser(
        user: UserRepresentation,
    ): string | undefined {
        return attributeOf(user, TENANT_ATTRIBUTE);
    }

    /**
     * Declares `tenant_id` in the realm's user profile so that only admins
     * may edit it: the attribute alone decides the tenant of a person.
     *
     * The view permission does not matter: it lets people read their own
     * tenant, and Keycloak lets whoever may edit an attribute read it. The
     * policy for unmanaged attributes covers only undeclared ones, except
     * where the declaration is limited to client scopes. EUDIPLO does not start
     * while users can edit the attribute.
     */
    private async ensureTenantOwnershipAttribute(): Promise<void> {
        const profile = await this.kc.users.getProfile();
        const attributes = profile.attributes ?? [];
        const declared = attributes.find(
            (attribute) => attribute.name === TENANT_ATTRIBUTE,
        );
        if (!declared) {
            try {
                await this.kc.users.updateProfile({
                    ...profile,
                    attributes: [
                        ...attributes,
                        adminOnlyAttribute(TENANT_ATTRIBUTE, "Tenant ID"),
                    ],
                });
            } catch (error) {
                throw new Error(
                    `EUDIPLO could not declare the Keycloak user attribute '${TENANT_ATTRIBUTE}', which decides the tenant of a user. In Keycloak, give the OIDC_CLIENT_ID client the role realm-admin, or create the attribute under Realm settings > User profile and set "Who can edit?" to Admin only. Then start EUDIPLO again.`,
                    { cause: error },
                );
            }
            if (String(profile.unmanagedAttributePolicy) === "ENABLED") {
                this.logger.warn(
                    `Declared the Keycloak user attribute '${TENANT_ATTRIBUTE}' so that only admins may edit it. The realm lets users edit undeclared attributes, so they could set their own tenant before: check in Keycloak that each user has the right tenant.`,
                );
            }
            return;
        }

        const edit = declared.permissions?.edit ?? [];
        if (!onlyAdminsEdit(edit)) {
            await this.letOnlyAdminsEdit(profile, declared, edit);
        }

        if (
            declared.selector?.scopes?.length &&
            String(profile.unmanagedAttributePolicy) === "ENABLED"
        ) {
            throw new Error(
                `Users can change their own tenant: the Keycloak user attribute '${TENANT_ATTRIBUTE}' is enabled only for some client scopes, and without them Keycloak treats it as an unmanaged attribute, which this realm lets users edit. In Keycloak, open Realm settings > User profile > ${TENANT_ATTRIBUTE} and set "Enabled when" to Always, or set Realm settings > General > Unmanaged Attributes to another policy than Enabled. Then start EUDIPLO again.`,
            );
        }
    }

    private async letOnlyAdminsEdit(
        profile: UserProfileConfig,
        declared: UserProfileAttribute,
        edit: string[],
    ): Promise<void> {
        const updated: UserProfileConfig = {
            ...profile,
            attributes: profile.attributes?.map((attribute) =>
                attribute === declared
                    ? {
                          ...attribute,
                          permissions: {
                              ...attribute.permissions,
                              edit: ["admin"],
                          },
                      }
                    : attribute,
            ),
        };
        try {
            await this.kc.users.updateProfile(updated);
        } catch (error) {
            if (edit.length === 0) {
                // Nobody can change their tenant, so EUDIPLO starts.
                this.logger.warn(
                    `Nobody may edit the Keycloak user attribute '${TENANT_ATTRIBUTE}', so Keycloak does not keep the tenant EUDIPLO sets on a user, and EUDIPLO could not change that: ${error}. ${LET_ADMINS_EDIT}`,
                );
                return;
            }
            throw new Error(
                `The Keycloak user attribute '${TENANT_ATTRIBUTE}' may be edited by: ${edit.join(", ")}. It decides the tenant of a user, so only admins may edit it, and EUDIPLO could not change that. ${LET_ADMINS_EDIT} Then start EUDIPLO again.`,
                { cause: error },
            );
        }
        this.logger.warn(
            `Changed the edit permission of the Keycloak user attribute '${TENANT_ATTRIBUTE}' from '${edit.join(", ") || "nobody"}' to 'admin'. The attribute decides the tenant of a user.${
                edit.includes("user")
                    ? " Users could change their own: check in Keycloak that each user has the right tenant."
                    : ""
            }`,
        );
    }

    /**
     * Declares the mark of the accounts EUDIPLO creates, editable only by
     * administrators: Keycloak drops an undeclared attribute by default.
     * Without it, accounts are only kept and not changed, so EUDIPLO starts.
     */
    private async ensureCreatedByEudiploAttribute(): Promise<void> {
        const profile = await this.kc.users.getProfile();
        const attributes = profile.attributes ?? [];
        const declared = attributes.find(
            ({ name }) => name === CREATED_BY_EUDIPLO_ATTRIBUTE,
        );
        if (declared) {
            const edit = declared.permissions?.edit ?? [];
            if (!onlyAdminsEdit(edit)) {
                this.logger.warn(
                    `The Keycloak user attribute '${CREATED_BY_EUDIPLO_ATTRIBUTE}' may be edited by: ${edit.join(", ") || "nobody"}. It decides whether EUDIPLO may set the password of an account, enable or disable it, and delete it with its user or tenant. ${letAdminsEdit(CREATED_BY_EUDIPLO_ATTRIBUTE)}`,
                );
            }
            return;
        }
        try {
            await this.kc.users.updateProfile({
                ...profile,
                attributes: [
                    ...attributes,
                    adminOnlyAttribute(
                        CREATED_BY_EUDIPLO_ATTRIBUTE,
                        "Created by EUDIPLO",
                    ),
                ],
            });
        } catch (error) {
            this.logger.error(
                `Could not declare the user attribute '${CREATED_BY_EUDIPLO_ATTRIBUTE}' in Keycloak, so new users are not marked: EUDIPLO cannot set their password or enable or disable them, and their accounts stay in Keycloak when they or their tenant are deleted. Give the client OIDC_CLIENT_ID the role manage-realm, or declare the attribute in the realm's user profile.`,
                error instanceof Error ? error.stack : error,
            );
        }
    }

    /**
     * The user when its `tenant_id` names the tenant. An unknown user and one
     * of another or no tenant are answered alike, so that a user ID reveals
     * nothing about another tenant. The service accounts of EUDIPLO's clients
     * have no tenant: it is on the client.
     */
    private async userOfTenant(
        tenantId: string,
        userId: string,
    ): Promise<(UserRepresentation & { id: string }) | undefined> {
        const user = await this.kc.users.findOne({ id: userId });
        if (!user?.id || this.getTenantOwnerFromKcUser(user) !== tenantId) {
            return undefined;
        }
        return { ...user, id: user.id };
    }

    private resolveUserEmail(
        user: { username?: string; email?: string },
        tenantId: string,
    ): string {
        const email = user.email?.trim().toLowerCase();
        if (email) {
            return email;
        }

        const username = user.username?.trim();
        if (!username) {
            throw new Error(
                "Keycloak user update requires a username to derive email",
            );
        }

        return this.buildEmailFromUsername(username, tenantId);
    }

    private generateTemporaryPassword(): string {
        const alphabet =
            "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
        const bytes = randomBytes(14);
        return Array.from(bytes, (byte) => alphabet[byte % alphabet.length])
            .join("")
            .slice(0, 12);
    }

    private buildEmailFromUsername(username: string, tenantId: string): string {
        const normalizedUsername = username.trim().toLowerCase();
        const atIndex = normalizedUsername.indexOf("@");
        const isEmailLike =
            atIndex > 0 &&
            atIndex === normalizedUsername.lastIndexOf("@") &&
            normalizedUsername.indexOf(".", atIndex + 1) > atIndex + 1 &&
            !normalizedUsername.includes(" ");

        if (isEmailLike) {
            return normalizedUsername;
        }

        const localPart =
            normalizedUsername
                .replace(/[^a-z0-9._+-]+/g, "-")
                .replace(/^-/, "")
                .replace(/-$/, "") || "user";
        const tenantPart =
            tenantId
                .trim()
                .toLowerCase()
                .replace(/[^a-z0-9-]+/g, "-")
                .replace(/^-/, "")
                .replace(/-$/, "") || "tenant";

        return `${localPart}+${tenantPart}@eudiplo.local`;
    }

    private async mapUser(user: any): Promise<ManagedUserDto> {
        const roles = await this.kc.users.listRealmRoleMappings({
            id: user.id!,
        });
        return {
            id: user.id!,
            username: user.username!,
            email: user.email,
            enabled: user.enabled ?? true,
            // Only EUDIPLO roles; Keycloak's default roles cannot be granted.
            roles: roles.map((role) => role.name).filter(isRole),
            tenantId: this.getTenantOwnerFromKcUser(user),
            createdByEudiplo: isCreatedByEudiplo(user),
        };
    }

    private async syncRoles(userId: string, nextRoles: Role[]): Promise<void> {
        await this.ensureRealmRoles(nextRoles);
        await syncEudiploRealmRoles(this.kc, userId, nextRoles);
    }

    private async ensureRealmRoles(requestedRoles: Role[]): Promise<void> {
        const existingRoles = await this.kc.roles.find();
        const targetRoles =
            requestedRoles.length > 0 ? requestedRoles : allRoles;
        // keys:export marks the realm as upgraded to the 11.0 role model:
        // only the clients adapter creates it, after the upgrade.
        const missingRoles = targetRoles.filter(
            (role) =>
                role !== ROLE_MODEL_11_MARKER &&
                !existingRoles.some(
                    (existingRole) => existingRole.name === role,
                ),
        );

        if (missingRoles.length === 0) {
            return;
        }

        await Promise.all(
            missingRoles.map((role) => this.kc.roles.create({ name: role })),
        );
    }
}
