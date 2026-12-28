import { readFileSync } from "node:fs";
import KeycloakAdminClient from "@keycloak/keycloak-admin-client";
import type ClientRepresentation from "@keycloak/keycloak-admin-client/lib/defs/clientRepresentation.js";
import { Credentials } from "@keycloak/keycloak-admin-client/lib/utils/auth.js";
import {
    BadRequestException,
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
    OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { decodeJwt } from "jose";
import { Repository } from "typeorm";
import { ConfigImportService } from "../../../platform/config-import/config-import.service.js";
import {
    isSecretRef,
    type SecretFieldValue,
} from "../../../platform/secrets/domain/secret-field-value.js";
import { splitCommaSeparatedList } from "../../../shared/domain/comma-separated-list.js";
import { OIDC_DEFAULTS } from "../../auth-settings.js";
import { keycloakAuthorizationRoles } from "../../keycloak-authorization-roles.js";
import { syncEudiploRealmRoles } from "../../keycloak-realm-roles.js";
import {
    ROLE_MODEL_11_MARKER,
    upgradeRealmToRoleModel11,
} from "../../keycloak-role-model-upgrade.js";
import {
    allKeycloakPages,
    orBadGateway,
    removeAllListed,
    TENANT_ATTRIBUTE,
} from "../../keycloak-tenant-identities.js";
import { allRoles, Role } from "../../roles/role.enum.js";
import { ClientsProvider } from "../client.provider.js";
import {
    type ClientData,
    ClientIdTaken,
    type CreatedClient,
    NAMED_CLIENT_SECRET_KEYCLOAK,
} from "../domain/client-data.js";
import { CreateClientDto } from "../dto/create-client.dto.js";
import { UpdateClientDto } from "../dto/update-client.dto.js";
import { ClientEntity } from "../entities/client.entity.js";
import {
    webClientAddresses,
    withoutAnyAddress,
} from "../keycloak-ui-client.js";
import { CreateClientSchema } from "../schemas/client.schema.js";

@Injectable()
export class KeycloakClientsProvider
    extends ClientsProvider
    implements OnModuleInit
{
    private kc!: KeycloakAdminClient;
    private readonly logger = new Logger(KeycloakClientsProvider.name);

    private getTenantOwnerFromKcClient(kcClient: any): string | undefined {
        const attrs = kcClient?.attributes;
        const tenantAttr = attrs?.tenant_id;

        if (Array.isArray(tenantAttr)) {
            return tenantAttr[0];
        }

        if (typeof tenantAttr === "string") {
            return tenantAttr;
        }

        return undefined;
    }

    /** The admin-API client (`OIDC_CLIENT_ID`) or the bootstrap client (`AUTH_CLIENT_ID`). */
    private isInstanceClient(clientId: string): boolean {
        return (
            clientId === this.configService.get<string>("OIDC_CLIENT_ID") ||
            clientId === this.configService.get<string>("AUTH_CLIENT_ID")
        );
    }

    /**
     * Refuses a Keycloak client that does not name the tenant, also when the
     * mirror lists it: the record can be left from the built-in server and
     * share its ID with a client of another application in the realm. Such a
     * record can still be deleted (`removeClient`).
     */
    private ensureTenantOwnership(
        tenantId: string,
        kcClient: any,
        action: string,
    ): void {
        const ownerTenantId = this.getTenantOwnerFromKcClient(kcClient);

        if (ownerTenantId === tenantId) {
            return;
        }

        // With the mapper, `removeClient` refuses the client too.
        const mapperStep =
            hardcodedTenantClaim(kcClient) === tenantId
                ? "remove its mapper that puts the tenant into its tokens, then "
                : "";
        const removal = `${mapperStep}delete the client in EUDIPLO: the client in Keycloak stays`;
        // Does not suggest to take over a client that names another tenant,
        // and does not reveal which one that is.
        throw new ConflictException(
            ownerTenantId
                ? `Client '${kcClient.clientId}' is managed by another tenant and cannot be ${action} by tenant '${tenantId}'. To remove it from tenant '${tenantId}', ${removal}.`
                : `Client '${kcClient.clientId}' has no '${TENANT_ATTRIBUTE}' attribute in Keycloak and cannot be ${action} by tenant '${tenantId}'. If it belongs to the tenant, set the attribute to '${tenantId}' in Keycloak; otherwise ${removal}.`,
        );
    }

    /**
     * Whether a Keycloak client that shares its ID with a record of the tenant
     * is not the tenant's: neither its attribute names the tenant nor does a
     * mapper put the tenant into its tokens. A client with only the mapper
     * still gets tokens for the tenant, so it is not treated as foreign.
     * Mappers of client scopes or of other types are not considered.
     */
    private isForeignClient(
        tenantId: string,
        kcClient: ClientRepresentation,
    ): boolean {
        return (
            this.getTenantOwnerFromKcClient(kcClient) !== tenantId &&
            hardcodedTenantClaim(kcClient) !== tenantId
        );
    }

    constructor(
        private readonly configService: ConfigService,
        @InjectRepository(ClientEntity)
        private readonly clientRepo: Repository<ClientEntity>,
        private readonly configImportService: ConfigImportService,
    ) {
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
        const accessToken = await this.kc.getAccessToken();
        const payload = decodeJwt(accessToken!);
        const refreshMs =
            Math.max(5, payload.exp! - Date.now() / 1000 - 10) * 1000;
        // Refresh a bit before expiry
        setInterval(async () => {
            try {
                await this.kc.auth(creds);
            } catch {
                // log & keep trying on next tick.
            }
        }, refreshMs);
        await this.init();
    }

    /**
     * Imports the client files of a tenant's folder that EUDIPLO has no client
     * for yet; `addClient` creates them in Keycloak or takes them over.
     */
    async importForTenant(tenantId: string): Promise<void> {
        await this.configImportService.importConfigsForTenant<ClientEntity>(
            tenantId,
            {
                subfolder: "clients",
                fileExtension: ".json",
                validationSchema: CreateClientSchema,
                resourceType: "client config",
                loadData: (filePath) => {
                    const payload = JSON.parse(readFileSync(filePath, "utf8"));
                    return payload as ClientEntity;
                },
                checkExists: async (currentTenantId, data) => {
                    return this.getClientById((data as any).clientId)
                        .then((client) => !!client)
                        .catch(() => false);
                },
                deleteExisting: async (currentTenantId, data) => {
                    await this.removeClient(
                        currentTenantId,
                        (data as any).clientId,
                    );
                },
                processItem: async (currentTenantId, data) => {
                    await this.addClient(currentTenantId, {
                        clientId: (data as any).clientId,
                        secret: (data as any).secret,
                        description: (data as any).description,
                        roles: (data as any).roles,
                        allowedIssuanceConfigs: (data as any)
                            .allowedIssuanceConfigs,
                        allowedPresentationConfigs: (data as any)
                            .allowedPresentationConfigs,
                    });
                },
            },
        );
    }

    /**
     * Checks if all the roles are available in the realm. If not they will be created.
     */
    private async init() {
        const existingRoles: Role[] = allRoles;
        await this.kc.roles
            .find()
            .then(async (roles) => {
                // Check if all roles exist
                const missingRoles = existingRoles.filter(
                    (role) => !roles.some((r) => r.name === role),
                );
                await Promise.all(
                    missingRoles
                        .filter((role) => role !== ROLE_MODEL_11_MARKER)
                        .map((role) => this.kc.roles.create({ name: role })),
                );
                if (missingRoles.includes(ROLE_MODEL_11_MARKER)) {
                    await upgradeRealmToRoleModel11(this.kc, this.logger);
                }

                await this.ensureBootstrapAdminClient();
            })
            .catch((err) => {
                this.logger.error("Error initializing Keycloak roles", err);
            });
        // Also when the steps above fail: the client of 9.x accepts any redirect URI.
        await this.ensureUiPublicClient().catch((err) => {
            this.logger.error(
                `Could not update the Keycloak client '${this.uiClientId()}'. Check in Keycloak that its redirect URIs do not contain '*', which lets any website receive sign-ins to the web client.`,
                err,
            );
        });
    }

    /** The public Keycloak client the web client signs in with. */
    private uiClientId(): string {
        return (
            this.configService.get<string>("OIDC_UI_CLIENT_ID") ??
            OIDC_DEFAULTS.uiClientId
        );
    }

    /**
     * In OIDC mode, optionally bootstrap a Keycloak admin/root client from AUTH_CLIENT_ID/SECRET.
     * This client can be used to obtain tenant-management tokens via Keycloak.
     */
    private async ensureBootstrapAdminClient() {
        const bootstrapClientId =
            this.configService.get<string>("AUTH_CLIENT_ID");
        const bootstrapClientSecret =
            this.configService.get<string>("AUTH_CLIENT_SECRET");

        if (!bootstrapClientId && !bootstrapClientSecret) {
            return;
        }

        if (!bootstrapClientId || !bootstrapClientSecret) {
            this.logger.warn(
                "Skipping bootstrap admin client setup: AUTH_CLIENT_ID and AUTH_CLIENT_SECRET must both be set in OIDC mode.",
            );
            return;
        }

        const existingClient = (
            await this.kc.clients.find({ clientId: bootstrapClientId })
        )[0];

        const bootstrapClientPayload = {
            clientId: bootstrapClientId,
            description: "Bootstrap admin client for tenant management",
            serviceAccountsEnabled: true,
            enabled: true,
            publicClient: false,
            directAccessGrantsEnabled: false,
            standardFlowEnabled: false,
            webOrigins: ["*"],
            secret: bootstrapClientSecret,
        };

        let clientId = existingClient?.id;
        if (clientId) {
            await this.kc.clients.update(
                { id: clientId },
                bootstrapClientPayload,
            );
        } else {
            const created = await this.kc.clients.create(
                bootstrapClientPayload,
            );
            clientId = created.id;
        }

        if (!clientId) {
            return;
        }

        const serviceAccountUser = await this.kc.clients.getServiceAccountUser({
            id: clientId,
        });
        const allRealmRoles = await this.kc.roles.find();
        const bootstrapRoleNames = [Role.Tenants];
        const bootstrapRoles = bootstrapRoleNames
            .map((name) => allRealmRoles.find((r) => r.name === name))
            .filter((r): r is NonNullable<typeof r> => !!r?.id && !!r?.name);

        if (!serviceAccountUser.id || bootstrapRoles.length === 0) {
            return;
        }

        const currentRoles = await this.kc.users.listRealmRoleMappings({
            id: serviceAccountUser.id,
        });

        const missingRoles = bootstrapRoles.filter(
            (r) => !currentRoles.some((cr) => cr.name === r.name),
        );

        if (missingRoles.length > 0) {
            await this.kc.users.addRealmRoleMappings({
                id: serviceAccountUser.id,
                roles: missingRoles.map((r) => ({ id: r.id!, name: r.name! })),
            });
        }
    }

    /**
     * Auto-create or update a public Keycloak client for the Angular UI (Authorization Code + PKCE).
     *
     * Keycloak sends authorization codes only to the web client URLs of
     * `OIDC_UI_URL`, as anyone can redeem the codes of a public client. Without
     * it, the redirect URIs set in Keycloak stay, except `*`.
     */
    private async ensureUiPublicClient(): Promise<void> {
        const uiClientId = this.uiClientId();
        const webClientUrls = splitCommaSeparatedList(
            this.configService.get<string>("OIDC_UI_URL"),
        );

        const existing = (
            await this.kc.clients.find({ clientId: uiClientId })
        )[0];
        const addresses = webClientUrls.length
            ? webClientAddresses(webClientUrls)
            : withoutAnyAddress(existing);
        if (!addresses.redirectUris.length) {
            this.logger.warn(
                `The Keycloak client '${uiClientId}' has no redirect URIs, so nobody can sign in to the web client with SSO. Set OIDC_UI_URL to the URL of the web client.`,
            );
        }

        const uiClientPayload = {
            clientId: uiClientId,
            name: "EUDIPLO UI",
            description: "Public OIDC client for the Angular management UI",
            publicClient: true,
            serviceAccountsEnabled: false,
            standardFlowEnabled: true,
            directAccessGrantsEnabled: false,
            enabled: true,
            ...addresses,
            // Logging out returns to the web client: "+" allows the redirect URIs.
            attributes: { "post.logout.redirect.uris": "+" },
        };

        if (existing?.id) {
            await this.kc.clients.update({ id: existing.id }, uiClientPayload);
            this.logger.log(`Updated public UI client '${uiClientId}'`);
        } else {
            await this.kc.clients.create(uiClientPayload);
            this.logger.log(`Created public UI client '${uiClientId}'`);
        }
    }

    async getClients(tenantId: string): Promise<ClientData[]> {
        const clients = await this.clientRepo.find({
            where: { tenant: { id: tenantId } },
        });
        return clients.map((client) => this.toClientData(client, tenantId));
    }

    async getClient(tenantId: string, clientId: string): Promise<ClientData> {
        const client = await this.clientRepo.findOneByOrFail({
            clientId,
            tenant: { id: tenantId },
        });
        return this.toClientData(client, tenantId);
    }

    /**
     * Roles of the local mirror plus the roles of the client's service account
     * in Keycloak, which an operator may have changed there. Only clients of
     * the tenant's mirror count, so a tenant cannot reach a Keycloak client
     * without a tenant, such as the bootstrap client.
     */
    async getClientRoles(
        tenantId: string,
        clientId: string,
        options: { forDeletion?: boolean } = {},
    ): Promise<string[] | undefined> {
        const client = await this.clientRepo.findOneBy({
            clientId,
            tenant: { id: tenantId },
        });
        if (!client) {
            return undefined;
        }
        const kcClient = (await this.kc.clients.find({ clientId }))[0];
        if (!kcClient?.id) {
            return client.roles;
        }
        // `removeClient` deletes only the record, so only its roles count.
        if (options.forDeletion && this.isForeignClient(tenantId, kcClient)) {
            return client.roles;
        }
        this.ensureTenantOwnership(tenantId, kcClient, "managed");
        return [
            ...new Set([
                ...client.roles,
                ...(await this.serviceAccountRoles(kcClient.id)),
            ]),
        ];
    }

    /** Roles of a Keycloak client's service account; none without one. */
    private async serviceAccountRoles(kcClientId: string): Promise<string[]> {
        const svcUser = await this.kc.clients.getServiceAccountUser({
            id: kcClientId,
        });
        return svcUser?.id
            ? keycloakAuthorizationRoles(this.kc, svcUser.id)
            : [];
    }

    /**
     * Roles of the Keycloak client of the tenant that `addClient` adopts,
     * whether the mirror has it or not.
     */
    async getReplacedClientRoles(
        tenantId: string,
        clientId: string,
    ): Promise<string[] | undefined> {
        const kcClient = (await this.kc.clients.find({ clientId }))[0];
        if (!kcClient?.id || !this.isAdoptable(tenantId, kcClient)) {
            return undefined;
        }
        // Keycloak refuses to return the service account of a client that
        // has none enabled; `addClient` enables it on the takeover.
        if (kcClient.serviceAccountsEnabled === false) {
            return [];
        }
        return this.serviceAccountRoles(kcClient.id);
    }

    /**
     * Get a client by its clientId only (without tenant context).
     * Used for JWT validation to fetch client restrictions.
     */
    async getClientById(clientId: string): Promise<ClientData | null> {
        const client = await this.clientRepo.findOne({ where: { clientId } });
        return client ? this.toClientData(client) : null;
    }

    /**
     * Rotate (regenerate) a client's secret in Keycloak.
     * Returns the new plain secret for one-time display.
     * Only clients EUDIPLO manages for a tenant can be rotated; with a null
     * tenant (tenant managers) any tenant's client, never one of the
     * instance's own clients or a client of another application in the realm.
     * @param tenantId - The caller's tenant, or null for tenant managers
     * @param clientId - The client ID to rotate the secret for
     */
    async rotateClientSecret(
        tenantId: string | null,
        clientId: string,
    ): Promise<string> {
        // Only clients EUDIPLO manages for a tenant: the realm also holds
        // clients of other applications and EUDIPLO's own admin-API and
        // bootstrap clients, which a lookup by clientId alone would reach.
        // All of them answer as unknown, so that the answer does not reveal
        // which IDs the instance uses.
        const mirror = await this.clientRepo.findOneBy({ clientId });
        if (
            !mirror?.tenantId ||
            (tenantId && mirror.tenantId !== tenantId) ||
            this.isInstanceClient(clientId)
        ) {
            throw new NotFoundException(`Client '${clientId}' not found`);
        }

        const kcClient = (await this.kc.clients.find({ clientId }))[0];
        if (!kcClient?.id) {
            throw new NotFoundException(`Client '${clientId}' not found`);
        }

        this.ensureTenantOwnership(
            mirror.tenantId,
            kcClient,
            "rotated (secret)",
        );

        const secret = await this.kc.clients.generateNewClientSecret({
            id: kcClient.id,
        });
        return secret.value!;
    }

    async setClientSecret(
        tenantId: string,
        clientId: string,
        secret: SecretFieldValue,
    ): Promise<void> {
        if (isSecretRef(secret))
            throw new BadRequestException(NAMED_CLIENT_SECRET_KEYCLOAK);
        const client = (await this.kc.clients.find({ clientId }))[0];
        if (!client?.id) {
            throw new Error(`Client ${clientId} not found in Keycloak`);
        }
        this.ensureTenantOwnership(tenantId, client, "updated (secret)");
        await this.kc.clients.update({ id: client.id }, { secret });
    }

    /**
     * Whether `addClient` adopts this existing Keycloak client: only one of
     * the tenant, never one without a tenant such as the bootstrap client or
     * the backend's own admin client.
     */
    private isAdoptable(tenantId: string, kcClient: unknown): boolean {
        return this.getTenantOwnerFromKcClient(kcClient) === tenantId;
    }

    async addClient(
        tenantId: string,
        dto: CreateClientDto,
        options: { newSecret?: boolean } = {},
    ): Promise<CreatedClient> {
        // The mirror's primary key is the client ID, so saving the mirror row
        // below would move a client of another tenant.
        if (isSecretRef(dto.secret))
            throw new BadRequestException(NAMED_CLIENT_SECRET_KEYCLOAK);
        const secretValue = dto.secret;
        const mirrored = await this.clientRepo.findOneBy({
            clientId: dto.clientId,
        });
        if (mirrored && mirrored.tenantId !== tenantId) {
            throw new ClientIdTaken(dto.clientId);
        }
        const clientPayload = {
            clientId: dto.clientId,
            description: dto.description,
            serviceAccountsEnabled: true,
            enabled: true,
            publicClient: false,
            directAccessGrantsEnabled: false,
            standardFlowEnabled: false,
            webOrigins: ["*"],
            secret: secretValue,
            attributes: { tenant_id: tenantId },
            protocolMappers: [
                // hardcode tenant_id claim into tokens
                {
                    name: "tenant_id",
                    protocol: "openid-connect",
                    protocolMapper: "oidc-hardcoded-claim-mapper",
                    config: {
                        "claim.value": tenantId,
                        "claim.name": "tenant_id",
                        "jsonType.label": "String",
                        "id.token.claim": "true",
                        "access.token.claim": "true",
                    },
                },
                // expose realm roles as "roles" claim
                {
                    name: "realm-roles",
                    protocol: "openid-connect",
                    protocolMapper: "oidc-usermodel-realm-role-mapper",
                    config: {
                        "claim.name": "roles",
                        "jsonType.label": "String",
                        "id.token.claim": "true",
                        multivalued: "true",
                        "access.token.claim": "true",
                    },
                },
            ],
        };

        let id: string;
        let generatedSecret: string | undefined;
        try {
            const created = await this.kc.clients.create(clientPayload);
            if (!created.id) {
                throw new Error(
                    `Client ${dto.clientId} creation did not return an id`,
                );
            }
            id = created.id;
            // Shown once, on creation.
            if (!secretValue) generatedSecret = await this.generateSecret(id);
        } catch (error: any) {
            const status = error?.response?.status || error?.status;
            const message = `${error?.message || ""}`;
            const isConflict = status === 409 || message.includes("409");

            if (!isConflict) {
                throw error;
            }

            this.logger.warn(
                `Client ${dto.clientId} already exists in Keycloak; reconciling and updating local mirror`,
            );

            const existingClient = (
                await this.kc.clients.find({ clientId: dto.clientId })
            )[0];
            if (!existingClient?.id) {
                throw error;
            }
            if (!this.isAdoptable(tenantId, existingClient)) {
                throw new ClientIdTaken(dto.clientId);
            }
            id = existingClient.id;
            // Before the client gets its new roles below.
            if (options.newSecret && !secretValue)
                generatedSecret = await this.generateSecret(id);

            await this.kc.clients.update(
                { id },
                {
                    description: dto.description,
                    serviceAccountsEnabled: true,
                    enabled: true,
                    publicClient: false,
                    directAccessGrantsEnabled: false,
                    standardFlowEnabled: false,
                    webOrigins: ["*"],
                    attributes: { tenant_id: tenantId },
                },
            );
        }

        // Give the service account the EUDIPLO roles of `dto`; an adopted
        // client loses its other EUDIPLO roles, as the mirror below records.
        const svcUser = await this.kc.clients.getServiceAccountUser({ id });
        await syncEudiploRealmRoles(this.kc, svcUser.id!, dto.roles);

        // Put a mirror row in your DB (no secret)
        const entity = this.clientRepo.create({
            clientId: dto.clientId,
            description: dto.description,
            roles: dto.roles,
            allowedPresentationConfigs: dto.allowedPresentationConfigs,
            allowedIssuanceConfigs: dto.allowedIssuanceConfigs,
            tenant: { id: tenantId },
        });
        await this.clientRepo.save(entity);

        return {
            clientId: dto.clientId,
            description: dto.description,
            tenantId,
            roles: dto.roles,
            allowedPresentationConfigs: dto.allowedPresentationConfigs,
            allowedIssuanceConfigs: dto.allowedIssuanceConfigs,
            clientSecret: secretValue ?? generatedSecret,
        };
    }

    private async generateSecret(id: string): Promise<string | undefined> {
        return (await this.kc.clients.generateNewClientSecret({ id })).value;
    }

    private toClientData(
        client: ClientEntity,
        tenantId = client.tenantId,
    ): ClientData {
        return {
            clientId: client.clientId,
            tenantId,
            description: client.description,
            roles: client.roles,
            allowedPresentationConfigs: client.allowedPresentationConfigs,
            allowedIssuanceConfigs: client.allowedIssuanceConfigs,
        };
    }

    async updateClient(
        tenantId: string,
        clientId: string,
        updateClientDto: UpdateClientDto,
    ) {
        const client = await this.getClient(tenantId, clientId);
        // Get service account user
        const kcClient = (await this.kc.clients.find({ clientId }))[0];
        if (!kcClient?.id) {
            this.logger.warn(
                `Client '${clientId}' exists in the local mirror but not in Keycloak; recreating it.`,
            );
            await this.clientRepo.delete({
                clientId,
                tenant: { id: tenantId },
            });
            return this.addClient(tenantId, {
                clientId,
                description:
                    updateClientDto.description ??
                    client.description ??
                    undefined,
                roles: updateClientDto.roles ?? client.roles,
                // null lifts the limit and [] allows none, so only an absent
                // list keeps the stored one.
                allowedPresentationConfigs:
                    updateClientDto.allowedPresentationConfigs !== undefined
                        ? updateClientDto.allowedPresentationConfigs
                        : client.allowedPresentationConfigs,
                allowedIssuanceConfigs:
                    updateClientDto.allowedIssuanceConfigs !== undefined
                        ? updateClientDto.allowedIssuanceConfigs
                        : client.allowedIssuanceConfigs,
            });
        }
        this.ensureTenantOwnership(tenantId, kcClient, "updated");

        // Without roles the update keeps the client's roles, as the internal
        // adapter does.
        if (updateClientDto.roles) {
            const svcUser = await this.kc.clients.getServiceAccountUser({
                id: kcClient.id,
            });
            await syncEudiploRealmRoles(
                this.kc,
                svcUser.id!,
                updateClientDto.roles,
            );
        }

        // Update client in Keycloak
        await this.kc.clients.update(
            { id: kcClient.id },
            {
                description:
                    updateClientDto.description ??
                    client.description ??
                    undefined,
            },
        );

        // Optionally update your DB mirror
        await this.clientRepo.update(
            { clientId, tenant: { id: tenantId } },
            { ...updateClientDto },
        );

        return this.getClient(tenantId, clientId);
    }

    /**
     * Deletes the client in Keycloak and its record. When the Keycloak client
     * with this ID is not the tenant's, only the record is deleted.
     */
    async removeClient(tenantId: string, clientId: string) {
        const kcClient = (await this.kc.clients.find({ clientId }))[0];
        const foreign =
            !!kcClient?.id && this.isForeignClient(tenantId, kcClient);
        if (kcClient?.id && !foreign) {
            this.ensureTenantOwnership(tenantId, kcClient, "deleted");
            await this.kc.clients.del({ id: kcClient.id });
        }
        await this.clientRepo.delete({ clientId, tenant: { id: tenantId } });
        if (foreign) {
            this.logger.warn(
                `Deleted only the record of client '${clientId}' of tenant '${tenantId}': the Keycloak client with this ID does not name the tenant and stays. If it gets the tenant ID in another way, such as from a client scope, disable it in Keycloak.`,
            );
        }
    }

    /**
     * Deletes the Keycloak clients of the tenant: those with its `tenant_id`
     * attribute, and those EUDIPLO lists for it that lack the attribute but
     * put its ID into their tokens. Clients that only do the latter were not
     * created by EUDIPLO; they stay, and `countTenantClients` reports them.
     */
    removeTenantClients(
        tenantId: string,
        onProgress?: () => Promise<void>,
    ): Promise<number> {
        return orBadGateway(
            this.logger,
            `Keycloak did not remove every client of tenant '${tenantId}', so the tenant was not deleted. Some of its clients may already be removed. Delete the tenant again.`,
            async () => {
                const mirrored = new Set(
                    (await this.clientRepo.findBy({ tenantId })).map(
                        (client) => client.clientId,
                    ),
                );
                return removeAllListed(
                    async () =>
                        (await this.kcClientsNaming(tenantId)).filter(
                            (client) =>
                                this.getTenantOwnerFromKcClient(client) ===
                                    tenantId || mirrored.has(client.clientId!),
                        ),
                    (client) => this.kc.clients.del({ id: client.id! }),
                    onProgress,
                );
            },
        );
    }

    countTenantClients(tenantId: string): Promise<number> {
        return orBadGateway(
            this.logger,
            `Keycloak did not list the clients that name tenant '${tenantId}', so the tenant was not created. Send the request again.`,
            async () => (await this.kcClientsNaming(tenantId)).length,
        );
    }

    /**
     * The Keycloak clients that belong to the tenant ID or, without a
     * `tenant_id` attribute, put it into their tokens; never one of the
     * instance's own clients. Reads the whole realm: Keycloak searches client
     * attributes only where its operator enabled that.
     */
    private async kcClientsNaming(
        tenantId: string,
    ): Promise<ClientRepresentation[]> {
        const clients = await allKeycloakPages((query) =>
            this.kc.clients.find(query),
        );
        return clients.filter(
            (client) =>
                !this.isInstanceClient(client.clientId!) &&
                client.clientId !== this.uiClientId() &&
                (this.getTenantOwnerFromKcClient(client) ??
                    hardcodedTenantClaim(client)) === tenantId,
        );
    }
}

/** The tenant a client's mapper puts into each of its tokens. */
function hardcodedTenantClaim(
    client: ClientRepresentation,
): string | undefined {
    return client.protocolMappers?.find(
        (mapper) =>
            mapper.protocolMapper === "oidc-hardcoded-claim-mapper" &&
            mapper.config?.["claim.name"] === TENANT_ATTRIBUTE,
    )?.config?.["claim.value"];
}
