import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Inject,
    NotFoundException,
    Param,
    Patch,
    Post,
} from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import {
    Audited,
    NOT_CHANGED,
    resultField,
} from "../../audit-log/audited.decorator.js";
import { Role } from "../roles/role.enum.js";
import {
    assertMayChangeRoles,
    assertMayGrantRoles,
    assertMayManageRoles,
    GRANT_DENIED_DESCRIPTION,
    manageDeniedDescription,
} from "../roles/role-grants.js";
import { Secured } from "../secure.decorator.js";
import { requireTenantContext } from "../tenant-context.util.js";
import { Token, TokenPayload } from "../token.decorator.js";
import { CreateUserDto } from "./dto/create-user.dto.js";
import { ManagedUserDto } from "./dto/managed-user.dto.js";
import { UpdateUserDto } from "./dto/update-user.dto.js";
import {
    USER_NOT_FOUND,
    USERS_PROVIDER,
    UsersProvider,
} from "./user.provider.js";

const MANAGE_DENIED = manageDeniedDescription("user");
const NO_SUCH_USER = "The tenant has no such user";

@ApiTags("User")
@ApiResponse({
    status: 501,
    description:
        "People are managed only with Keycloak: without `OIDC`, or with `OIDC_PROVIDER=generic`, where the identity provider manages them",
})
@Controller("user")
export class UserController {
    constructor(
        @Inject(USERS_PROVIDER) private readonly users: UsersProvider,
    ) {}

    @ApiOperation({ summary: "Get all managed users for the current tenant" })
    @ApiResponse({ status: 200, type: ManagedUserDto, isArray: true })
    @Secured([Role.Users])
    @Get()
    getUsers(@Token() user: TokenPayload) {
        const tenantId = requireTenantContext(user);
        return this.users.getUsers(tenantId);
    }

    @ApiOperation({ summary: "Get a managed user by id" })
    @ApiResponse({ status: 200, type: ManagedUserDto })
    @ApiResponse({ status: 404, description: NO_SUCH_USER })
    @Secured([Role.Users])
    @Get(":id")
    getUser(@Param("id") id: string, @Token() user: TokenPayload) {
        const tenantId = requireTenantContext(user);
        return this.users.getUser(tenantId, id);
    }

    @ApiOperation({ summary: "Create a new managed user" })
    @ApiBody({ type: CreateUserDto })
    @ApiResponse({ status: 201, type: ManagedUserDto })
    @ApiResponse({ status: 403, description: GRANT_DENIED_DESCRIPTION })
    @ApiResponse({
        status: 409,
        description:
            "The username is already in use in the Keycloak realm, possibly by another tenant or application",
    })
    @ApiResponse({
        status: 502,
        description:
            "Keycloak did not keep the user's `tenant_id` attribute; the user was not created, or the message names the account the operator must delete",
    })
    @Secured([Role.Users])
    @Post()
    @Audited("user_created", {
        objectId: resultField("id"),
        bodyFields: true,
    })
    createUser(
        @Body() createUserDto: CreateUserDto,
        @Token() user: TokenPayload,
    ) {
        const tenantId = requireTenantContext(user);
        assertMayGrantRoles(user.roles, createUserDto.roles);
        return this.users.addUser(tenantId, createUserDto);
    }

    @ApiOperation({
        summary: "Update a managed user",
        description:
            "Changes the `roles` of any user of the tenant. `password` and a new value of `enabled` are accepted only for an account that EUDIPLO created (`createdByEudiplo`), as they count for every application of the Keycloak realm.",
    })
    @ApiBody({ type: UpdateUserDto })
    @ApiResponse({ status: 200, type: ManagedUserDto })
    @ApiResponse({
        status: 403,
        description: `${GRANT_DENIED_DESCRIPTION}. ${MANAGE_DENIED}`,
    })
    @ApiResponse({ status: 404, description: NO_SUCH_USER })
    @ApiResponse({
        status: 409,
        description:
            "The request sets `password` or changes `enabled`, but the account is not marked as created by EUDIPLO (`createdByEudiplo` is `false`); nothing was changed",
    })
    @Secured([Role.Users])
    @Patch(":id")
    @Audited("user_updated", { bodyFields: true })
    async updateUser(
        @Param("id") id: string,
        @Body() updateUserDto: UpdateUserDto,
        @Token() user: TokenPayload,
    ) {
        const tenantId = requireTenantContext(user);
        const roles = await this.assertMayManageUser(user, tenantId, id);
        if (!roles) {
            throw new NotFoundException(USER_NOT_FOUND);
        }
        if (updateUserDto.roles) {
            assertMayChangeRoles(user.roles, roles, updateUserDto.roles);
        }
        return this.users.updateUser(tenantId, id, updateUserDto);
    }

    @ApiOperation({
        summary: "Delete a managed user",
        description:
            "Deletes the Keycloak account if EUDIPLO created it (`createdByEudiplo`) and it has no roles beyond the tenant. Any other account stays in Keycloak and only loses the tenant.",
    })
    @ApiResponse({
        status: 204,
        description:
            "User deleted or removed from the tenant, or the tenant has no such user",
    })
    @ApiResponse({ status: 403, description: MANAGE_DENIED })
    @ApiResponse({
        status: 409,
        description:
            "Keycloak did not take the tenant from the account, for example because it comes from an LDAP mapper, or a group of the account names the tenant",
    })
    @Secured([Role.Users])
    @Delete(":id")
    @Audited("user_deleted")
    @HttpCode(204)
    async deleteUser(@Param("id") id: string, @Token() user: TokenPayload) {
        const tenantId = requireTenantContext(user);
        if (!(await this.assertMayManageUser(user, tenantId, id))) {
            return NOT_CHANGED;
        }
        return this.users.removeUser(tenantId, id);
    }

    /**
     * Refuses to act on a user of the tenant that has a role the caller
     * neither holds nor may grant, for example to reset their password.
     * @returns The user's roles, or `undefined` when the tenant has no such user
     */
    private async assertMayManageUser(
        user: TokenPayload,
        tenantId: string,
        userId: string,
    ): Promise<string[] | undefined> {
        const roles = await this.users.getUserRoles(tenantId, userId);
        if (roles) {
            assertMayManageRoles(user.roles, roles, `user ${userId}`);
        }
        return roles;
    }
}
