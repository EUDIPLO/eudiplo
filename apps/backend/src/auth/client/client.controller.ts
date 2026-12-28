import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Inject,
    Logger,
    NotFoundException,
    Optional,
    Param,
    Patch,
    Post,
} from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../../audit-log/audit-log-context.util.js";
import { Audited, NOT_CHANGED } from "../../audit-log/audited.decorator.js";
import { Role } from "../roles/role.enum.js";
import {
    assertMayChangeRoles,
    assertMayGrantRoles,
    GRANT_DENIED_DESCRIPTION,
    manageDeniedDescription,
    TAKEOVER_DENIED_DESCRIPTION,
} from "../roles/role-grants.js";
import { Secured } from "../secure.decorator.js";
import { requireTenantContext } from "../tenant-context.util.js";
import { Token, TokenPayload } from "../token.decorator.js";
import { CLIENTS_PROVIDER, ClientsProvider } from "./client.provider.js";
import {
    ClientAccessService,
    rotatesSecretsOfAnyTenant,
} from "./client-access.service.js";
import { ClientIdTaken } from "./domain/client-data.js";
import {
    ClientResponseDto,
    CreatedClientResponseDto,
} from "./dto/client-response.dto.js";
import { ClientSecretResponseDto } from "./dto/client-secret-response.dto.js";
import { CreateClientDto } from "./dto/create-client.dto.js";
import { UpdateClientDto } from "./dto/update-client.dto.js";

const MANAGE_DENIED = manageDeniedDescription("client");

/**
 * Controller to manage clients.
 */
@ApiTags("Client")
@ApiResponse({
    status: 501,
    description:
        "With `OIDC_PROVIDER=generic`, the identity provider manages the clients",
})
@Controller("client")
export class ClientController {
    private readonly logger = new Logger(ClientController.name);

    constructor(
        @Inject(CLIENTS_PROVIDER) private readonly clients: ClientsProvider,
        private readonly access: ClientAccessService,
        @Optional() private readonly auditLog?: AuditLogService,
    ) {}

    /**
     * Get all clients for a user
     * @param user
     * @returns
     */
    @Secured([Role.Clients])
    @ApiOperation({ summary: "Get all clients for the current tenant" })
    @ApiResponse({ status: 200, type: [ClientResponseDto] })
    @Get()
    getClients(@Token() user: TokenPayload) {
        const tenantId = requireTenantContext(user);
        return this.clients.getClients(tenantId);
    }

    /**
     * Get a client by its id
     * @param id
     * @param user
     * @returns
     */
    @Secured([Role.Clients])
    @ApiOperation({ summary: "Get a client by its id" })
    @ApiResponse({ status: 200, type: ClientResponseDto })
    @ApiResponse({ status: 404, description: "Client not found" })
    @Get(":id")
    getClient(@Param("id") id: string, @Token() user: TokenPayload) {
        const tenantId = requireTenantContext(user);
        return this.clients.getClient(tenantId, id);
    }

    /**
     * Rotate (regenerate) a client's secret.
     * Returns the new secret for one-time display - save it immediately!
     *
     * Users with `tenants:manage` role can rotate secrets for any tenant's client.
     * With Keycloak, only clients EUDIPLO manages for a tenant: other clients
     * of the realm, including `OIDC_CLIENT_ID` and `AUTH_CLIENT_ID`, answer 404.
     * A file-managed client answers 409 until a token of its tenant detaches it.
     * Users with `clients:manage` role can only rotate secrets for clients in
     * their tenant whose roles they hold or may grant.
     *
     * With the built-in authorization server, tokens issued with the old secret
     * are rejected at once (HTTP 401). A client whose secret names a secret of
     * the tenant answers 409: its secret changes with that secret.
     *
     * @param id
     * @param user
     * @returns The new client secret (displayed only once)
     */
    // The operator, who has no tenant, rotates the secrets of any tenant.
    @Secured([Role.Clients, Role.Tenants], { tenant: "optional" })
    @ApiResponse({ status: 403, description: MANAGE_DENIED })
    @ApiResponse({ status: 404, description: "Client not found" })
    @ApiResponse({
        status: 409,
        description:
            "The client's secret names a secret of the tenant: replace the value of that secret instead. Or, with Keycloak, the `tenant_id` attribute of the client there does not name the tenant",
    })
    @Post(":id/rotate-secret")
    async rotateClientSecret(
        @Param("id") id: string,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta?: AuditLogRequestMeta,
    ): Promise<ClientSecretResponseDto> {
        // Tenant managers can rotate any client's secret (tenantId = null)
        // Regular client managers can only rotate their own tenant's clients
        const tenantId = rotatesSecretsOfAnyTenant(user.roles)
            ? null
            : requireTenantContext(user);
        if (tenantId) {
            await this.assertMayManageExisting(user, tenantId, id);
        }
        const secret = await this.clients.rotateClientSecret(tenantId, id);
        // The operator has no tenant: the entry goes to the client's.
        const clientTenant =
            tenantId ?? (await this.clients.getClientById(id))?.tenantId;
        const actor = resolveAuditActor(user);
        if (!clientTenant) {
            // Every audit log entry belongs to a tenant and a root client has
            // none, so its rotation goes to the application log.
            this.logger.warn(
                `The secret of client '${id}', which has no tenant, was rotated by ${actor.type} '${actor.id}'`,
            );
        } else if (this.auditLog) {
            await this.auditLog.recordSafely({
                tenantId: clientTenant,
                actionType: "client_secret_rotated",
                actor,
                after: { id },
                requestMeta,
            });
        }
        return { secret };
    }

    /**
     * Update a client by its id
     * @param id
     * @param updateClientDto
     * @param user
     * @returns
     */
    @Secured([Role.Clients])
    @ApiOperation({ summary: "Update a client by its id" })
    @ApiBody({ type: UpdateClientDto })
    @ApiResponse({ status: 200, type: ClientResponseDto })
    @ApiResponse({
        status: 403,
        description: `${GRANT_DENIED_DESCRIPTION}. ${MANAGE_DENIED}`,
    })
    @ApiResponse({ status: 404, description: "Client not found" })
    @ApiResponse({
        status: 409,
        description:
            "With Keycloak, the `tenant_id` attribute of the client there does not name the tenant",
    })
    @Patch(":id")
    @Audited("client_updated", { bodyFields: true })
    async updateClient(
        @Param("id") id: string,
        @Body() updateClientDto: UpdateClientDto,
        @Token() user: TokenPayload,
    ) {
        const tenantId = requireTenantContext(user);
        const roles = await this.assertMayManageExisting(user, tenantId, id);
        if (updateClientDto.roles) {
            assertMayChangeRoles(user.roles, roles, updateClientDto.roles);
        }
        return this.clients.updateClient(tenantId, id, updateClientDto);
    }

    /**
     * Create a new client
     * @param createClientDto
     * @param user
     * @returns
     */
    @Secured([Role.Clients])
    @ApiOperation({ summary: "Create a new client" })
    @ApiBody({ type: CreateClientDto })
    @ApiResponse({ status: 201, type: CreatedClientResponseDto })
    @ApiResponse({
        status: 400,
        description:
            "`secret` names a secret of the tenant that does not exist, whose `uses` do not list `Client:secret` or that does not allow any destination, or EUDIPLO uses Keycloak, which keeps its own copy of the secret",
    })
    @ApiResponse({
        status: 403,
        description: `${GRANT_DENIED_DESCRIPTION}. ${TAKEOVER_DENIED_DESCRIPTION}`,
    })
    @ApiResponse({
        status: 409,
        description: "The client ID is already in use",
    })
    @Post()
    @Audited("client_created", {
        objectId: ({ body }) => (body as { clientId?: string }).clientId,
        bodyFields: true,
    })
    async createClient(
        @Body() createClientDto: CreateClientDto,
        @Token() user: TokenPayload,
    ): Promise<CreatedClientResponseDto> {
        const tenantId = requireTenantContext(user);
        assertMayGrantRoles(user.roles, createClientDto.roles);
        // Before the lookup, which also finds records left from an earlier mode.
        this.clients.assertCanCreateClients();
        // A client EUDIPLO has a record of is never replaced, not even one of
        // this tenant. The provider may still take over one it has no record
        // of, which the check below covers.
        if (await this.clients.getClientById(createClientDto.clientId)) {
            throw new ClientIdTaken(createClientDto.clientId);
        }
        await this.access.assertMayCreate(
            user.roles,
            tenantId,
            createClientDto.clientId,
        );
        return this.clients.addClient(tenantId, createClientDto);
    }

    /**
     * Delete a client by its id
     * @param id
     * @param user
     * @returns
     */
    @Secured([Role.Clients])
    @ApiOperation({ summary: "Delete a client" })
    @ApiResponse({
        status: 204,
        description:
            "Client deleted, or the tenant has no such client. With Keycloak, a client there that only shares the ID and does not name the tenant stays",
    })
    @ApiResponse({ status: 403, description: MANAGE_DENIED })
    @ApiResponse({
        status: 409,
        description:
            "With Keycloak, the `tenant_id` attribute of the client there does not name the tenant, but one of its mappers does",
    })
    @Delete(":id")
    @Audited("client_deleted")
    @HttpCode(204)
    async deleteClient(@Param("id") id: string, @Token() user: TokenPayload) {
        const tenantId = requireTenantContext(user);
        const roles = await this.access.assertMayManage(
            user.roles,
            tenantId,
            id,
            { forDeletion: true },
        );
        // Deleting an unknown client stays a no-op; it must not reach a
        // Keycloak client outside the tenant's mirror.
        if (!roles) return NOT_CHANGED;
        return this.clients.removeClient(tenantId, id);
    }

    /**
     * Refuses to act on a client the tenant does not have, or that has a role
     * the caller neither holds nor may grant.
     * @returns The client's current roles
     */
    private async assertMayManageExisting(
        user: TokenPayload,
        tenantId: string,
        clientId: string,
    ): Promise<string[]> {
        const roles = await this.access.assertMayManage(
            user.roles,
            tenantId,
            clientId,
        );
        if (!roles) {
            throw new NotFoundException(`Client '${clientId}' not found`);
        }
        return roles;
    }
}
