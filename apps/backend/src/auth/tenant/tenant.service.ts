import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readConfigFileValues } from "@eudiplo/config-format/config-values.js";
import { secretFieldReferences } from "@eudiplo/config-format/secret-fields.js";
import {
    Inject,
    Injectable,
    Logger,
    OnApplicationBootstrap,
    OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { UpDownCounter } from "@opentelemetry/api";
import { MetricService } from "nestjs-otel";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../audit-log/audit-log.service.js";
import {
    getChangedFieldsForKeys,
    resolveAuditActor,
} from "../../audit-log/audit-log-context.util.js";
import { EncryptionService } from "../../crypto/encryption/encryption.service.js";
import { KeyChainService } from "../../crypto/key/key-chain.service.js";
import { ConfigImportModeService } from "../../platform/config-import/config-import-mode.service.js";
import { ConfigImportOrchestratorService } from "../../platform/config-import/config-import-orchestrator.service.js";
import { ConfigMigrationService } from "../../platform/config-portability/config-migration.service.js";
import {
    ConfigOwnershipService,
    sourceInScope,
} from "../../platform/config-portability/config-ownership.service.js";
import {
    TENANT_VARIABLE_NAMESPACES,
    TenantVariableNamespaceRegistry,
} from "../../platform/secrets/application/tenant-variable-namespaces.js";
import {
    SECRET_FIELD_VALUES,
    type SecretFieldValues,
} from "../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { tenantConfigFolder } from "../../shared/utils/tenant-config-folder.util.js";
import { FilesService } from "../../storage/files.service.js";
import { OutboundUrlPolicyService } from "../../webhook/outbound-url-policy.service.js";
import {
    CLIENTS_PROVIDER,
    ClientsProvider,
} from "../client/client.provider.js";
import { ClientIdTaken } from "../client/domain/client-data.js";
import { Role } from "../roles/role.enum.js";
import { TokenPayload } from "../token.decorator.js";
import { USERS_PROVIDER, UsersProvider } from "../user/user.provider.js";
import {
    DELETE_CLAIM_MS,
    type DefaultKeyChains,
    defaultKeyChainsOrNull,
    deleteClaim,
    isBeingDeleted,
    isDeleteClaim,
    type TenantData,
    TenantDeleteRunning,
    TenantDeleteSuperseded,
    TenantIdentitiesRemain,
    type TenantUpdate,
    TenantVariablePrefixTaken,
} from "./domain/tenant-data.js";
import {
    TENANT_REPOSITORY,
    type TenantRepository,
} from "./ports/tenant.repository.js";
import type {
    CreateTenant,
    UpdateTenant,
} from "./schemas/create-tenant.schema.js";
import { ImportTenantSchema } from "./schemas/create-tenant.schema.js";
import type { StatusListPublication } from "./schemas/status-list-publication.schema.js";
import {
    assertStatusListPublicationTarget,
    statusListPublicationSecretRef,
} from "./status-list-publication-target.js";

@Injectable()
export class TenantService implements OnModuleInit, OnApplicationBootstrap {
    private readonly logger = new Logger(TenantService.name);
    private readonly tenantTotal: UpDownCounter;

    constructor(
        @Inject(CLIENTS_PROVIDER) private readonly clients: ClientsProvider,
        private readonly configService: ConfigService,
        private readonly encryptionService: EncryptionService,
        @Inject(TENANT_REPOSITORY)
        private readonly tenantRepository: TenantRepository,
        metricService: MetricService,
        private readonly filesService: FilesService,
        private readonly configImportOrchestrator: ConfigImportOrchestratorService,
        private readonly tenantActionLogService: AuditLogService,
        private readonly configOwnershipService: ConfigOwnershipService,
        private readonly configMigrationService: ConfigMigrationService,
        private readonly configImportModeService: ConfigImportModeService,
        private readonly keyChainService: KeyChainService,
        @Inject(SECRET_FIELD_VALUES)
        private readonly secretValues: SecretFieldValues,
        private readonly outboundUrlPolicy: OutboundUrlPolicyService,
        @Inject(TENANT_VARIABLE_NAMESPACES)
        private readonly variableNamespaces: TenantVariableNamespaceRegistry,
        @Inject(USERS_PROVIDER) private readonly users: UsersProvider,
    ) {
        this.tenantTotal = metricService.getUpDownCounter("tenant_total", {
            description: "Total number of tenants",
        });

        // Register tenant setup - this runs first for each tenant before other imports
        this.configImportOrchestrator.registerTenantSetup(
            "tenants",
            (tenantId) => this.setupTenant(tenantId),
        );
    }

    /**
     * Loads the tenants into the registry of their variable prefixes before
     * any configuration is imported, so that two tenants whose IDs map to the
     * same prefix get none.
     */
    async onModuleInit() {
        const tenants = await this.tenantRepository.list();
        this.variableNamespaces.load(tenants.map((tenant) => tenant.id));
        for (const tenant of tenants) {
            const other = this.variableNamespaces.sharingPrefix(tenant.id);
            if (other !== undefined && tenant.id < other)
                this.logger.error(
                    `Tenants '${tenant.id}' and '${other}' map to the same variable prefix, so neither can name environment variables. Delete one of them to give the other its variables.`,
                );
        }
    }

    /**
     * A stored tenant other than `tenantId` whose ID maps to the same
     * variable prefix, `EUDIPLO_<TENANT>__`.
     */
    private async tenantSharingPrefix(
        tenantId: string,
    ): Promise<string | undefined> {
        const tenants = await this.tenantRepository.list();
        return new TenantVariableNamespaceRegistry()
            .load(tenants.map((tenant) => tenant.id))
            .sharingPrefix(tenantId);
    }

    async onApplicationBootstrap() {
        // Initialize the tenant metrics
        const count = await this.tenantRepository.count();
        this.tenantTotal.add(count);
    }

    /**
     * Setup a single tenant from config.
     * Creates the tenant from info.json if it doesn't exist.
     * @returns true if tenant is valid and ready for imports, false to skip this tenant
     */
    async setupTenant(tenantId: string): Promise<boolean> {
        const tenantFolder = tenantConfigFolder(
            this.configService.getOrThrow("CONFIG_FOLDER"),
            tenantId,
        );
        if (!tenantFolder) {
            this.logger.warn(
                `[${tenantId}] Skipping tenant folder - the tenant ID is not a folder name`,
            );
            return false;
        }
        const file = join(tenantFolder, "info.json");

        // Check if tenant already exists
        const existing = await this.tenantRepository.findActive(tenantId);

        if (existing) {
            if (existsSync(file)) {
                await this.reapplyTenantFile(tenantId, tenantFolder, file);
            }
            this.logger.debug(
                `[${tenantId}] Tenant already exists, proceeding with imports`,
            );
            return true;
        }

        // Look for info.json
        if (!existsSync(file)) {
            // Skip folders without info.json - they might be for other purposes
            this.logger.warn(
                `[${tenantId}] Skipping tenant folder - no info.json found`,
            );
            return false;
        }

        try {
            const configFile = readFileSync(file, "utf-8");
            const upgraded = this.upgradeTenantConfig(tenantId, configFile);

            const validationResult = ImportTenantSchema.safeParse(
                upgraded.spec,
            );

            if (!validationResult.success) {
                this.logger.error(
                    {
                        errors: validationResult.error.issues.map((issue) => ({
                            path: issue.path.join("."),
                            message: issue.message,
                            code: issue.code,
                        })),
                    },
                    `[${tenantId}] Validation failed for tenant config`,
                );
                return false;
            }

            await this.assertStatusListPublication(
                tenantId,
                validationResult.data.statusListPublication,
            );
            // ID is always derived from folder name, not from config file
            await this.createTenant(
                {
                    ...validationResult.data,
                    id: tenantId,
                } as CreateTenant,
                undefined,
                undefined,
                { startupImport: true },
            );
            await this.configOwnershipService.markApplied({
                tenantId,
                kind: "Tenant",
                resourceId: "tenant",
                ownership: "file-managed",
                generation: upgraded.document.metadata.generation ?? 1,
                source: `folder:${tenantFolder}`,
                sourceHash: createHash("sha256")
                    .update(configFile)
                    .digest("hex"),
            });
            return true;
        } catch (error: any) {
            this.logger.error(
                `[${tenantId}] Failed to setup tenant: ${error.message}`,
            );
            return false;
        }
    }

    /**
     * Applies `info.json` to a tenant that already exists and makes the
     * tenant settings file-managed. Like the other files of the folder, it is
     * skipped with a warning while the settings are detached from the folder
     * or were changed after the file's generation, so changes made through
     * the API or UI survive a restart.
     */
    private async reapplyTenantFile(
        tenantId: string,
        tenantFolder: string,
        file: string,
    ): Promise<void> {
        const configFile = readFileSync(file, "utf-8");
        const upgraded = this.upgradeTenantConfig(tenantId, configFile);
        const mode = this.configImportModeService.resolve();
        if (mode === "create" || mode === "disabled") return;
        const validationResult = ImportTenantSchema.safeParse(upgraded.spec);
        if (!validationResult.success) {
            this.logger.warn(
                {
                    errors: validationResult.error.issues.map((issue) => ({
                        path: issue.path.join("."),
                        message: issue.message,
                        code: issue.code,
                    })),
                },
                `[${tenantId}] info.json is not applied: validation failed`,
            );
            return;
        }

        // The same codes and messages as the startup import of the other
        // files (ConfigFolderBundleService), which does not plan info.json.
        const source = `folder:${tenantFolder}`;
        const stored = await this.configOwnershipService.get(
            tenantId,
            "Tenant",
            "tenant",
        );
        const generation = upgraded.document.metadata.generation ?? 1;
        if (
            stored.ownership === "detached" &&
            sourceInScope(stored.source ?? undefined, source)
        ) {
            this.logger.warn(
                `[${tenantId}] Skipped Tenant 'tenant' (RESOURCE_DETACHED): Resource was detached from this source and is skipped. Reattach it to apply the file version.`,
            );
            return;
        }
        if (generation < stored.generation) {
            this.logger.warn(
                `[${tenantId}] Skipped Tenant 'tenant' (STALE_GENERATION): Generation ${generation} is older than stored generation ${stored.generation}. The resource was changed through the API or UI and is skipped. Reattach it to apply the file version, or raise metadata.generation in the file.`,
            );
            return;
        }

        try {
            await this.assertStatusListPublication(
                tenantId,
                validationResult.data.statusListPublication,
            );
        } catch (error) {
            this.logger.warn(
                `[${tenantId}] info.json is not applied: ${(error as Error).message}`,
            );
            return;
        }
        await this.tenantRepository.update(tenantId, validationResult.data);
        await this.configOwnershipService.markApplied({
            tenantId,
            kind: "Tenant",
            resourceId: "tenant",
            ownership: "file-managed",
            generation,
            source,
            sourceHash: createHash("sha256").update(configFile).digest("hex"),
        });
    }

    private upgradeTenantConfig(
        tenantId: string,
        raw: string,
    ): {
        spec: Record<string, unknown>;
        document: import("../../platform/config-portability/config-resource.types.js").ConfigDocument;
    } {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        // A whole ${NAME} in a secret field is the reference ${env:NAME},
        // as in every file of a tenant folder; read before the escaped
        // form, so that `$${NAME}` stays text.
        if (parsed && typeof parsed === "object" && "spec" in parsed) {
            const read = secretFieldReferences("Tenant", parsed.spec, {
                type: "tenant",
                tenantId,
            });
            if (read.issues.length > 0)
                throw new Error(
                    read.issues
                        .map((issue) => `spec.${issue.path}: ${issue.message}`)
                        .join("; "),
                );
            parsed.spec = read.spec;
        }
        // info.json resolves no other variable, but it is a configuration
        // file: an export writes the text `${` of a tenant's name or
        // description in its escaped form `$${`, which is read back here.
        const payload = readConfigFileValues(parsed).value;
        const document = this.configMigrationService.documentOfFile(
            "Tenant",
            payload,
            "info.json",
        );
        const result = this.configMigrationService.upgrade(document);
        if (result.document.kind !== "Tenant")
            throw new Error("Expected Tenant configuration");
        const blocking = result.issues.filter(
            (issue) => issue.severity !== "warning",
        );
        if (blocking.length) {
            throw new Error(blocking.map((issue) => issue.message).join("; "));
        }
        // Such as the default key chains of a 10.0 development build, which
        // the upgrade drops.
        for (const issue of result.issues) {
            this.logger.warn(
                `[${tenantId}] info.json${issue.path}: ${issue.code}: ${issue.message}`,
            );
        }
        return {
            spec: this.configMigrationService.importerSpec(result.document),
            document: result.document,
        };
    }

    /**
     * Get all tenants
     * @returns A list of all tenants
     */
    getAll() {
        return this.tenantRepository.list();
    }

    /**
     * Create a new tenant.
     * @param data
     * @param options.startupImport Whether the config folder is imported, see
     * `separateFromFormerTenant`
     * @returns The created tenant with optional client credentials (if roles were specified)
     */
    async createTenant(
        data: CreateTenant,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
        { startupImport = false }: { startupImport?: boolean } = {},
    ) {
        const adminClientId = `${data.id}-admin`;
        // An empty list asks for no admin client, like no list.
        const adminRoles = data.roles?.length ? data.roles : undefined;
        if (adminRoles) {
            this.clients.assertCanCreateClients();
        }
        const existingAdmin = adminRoles
            ? await this.clients.getClientById(adminClientId)
            : null;
        // Client IDs are unique across tenants: never take over another
        // tenant's client.
        if (existingAdmin && existingAdmin.tenantId !== data.id) {
            throw new ClientIdTaken(adminClientId);
        }
        // Creating an existing tenant again only updates it: a pair that
        // shares a prefix from before 11.0 keeps working without variables.
        const existed =
            (await this.tenantRepository.findById(data.id)) !== null;
        // Checked against the database, not only this process's registry:
        // another replica may have created the colliding tenant.
        const sharing = existed
            ? undefined
            : await this.tenantSharingPrefix(data.id);
        if (sharing !== undefined)
            throw new TenantVariablePrefixTaken(data.id, sharing);
        const reused =
            !existed &&
            (await this.separateFromFormerTenant(data.id, startupImport));
        const tenant = await this.tenantRepository.save({
            ...data,
            id: data.id,
            ...(reused && { tokensValidAfter: new Date() }),
        });
        // A create of a colliding ID that ran at the same time, here or on
        // another replica, passed the check above too: the new tenant gives
        // way, so that no two tenants share a prefix.
        const raced = existed
            ? undefined
            : await this.tenantSharingPrefix(tenant.id);
        if (raced !== undefined) {
            await this.tenantRepository.delete(tenant.id);
            throw new TenantVariablePrefixTaken(tenant.id, raced);
        }
        this.variableNamespaces.add(tenant.id);
        await this.setUpTenant(tenant);

        let clientCredentials:
            | { clientId: string; clientSecret: string }
            | undefined;

        if (adminRoles) {
            // Creating an existing tenant again updates its admin client.
            const client = await this.clients.addClient(
                tenant.id,
                {
                    clientId: adminClientId,
                    description: `auto generated admin client for tenant ${tenant.id}`,
                    roles: [Role.Clients, ...adminRoles],
                },
                { newSecret: true },
            );
            // Return the client credentials for one-time display
            clientCredentials = {
                clientId: client.clientId,
                clientSecret: (client as any).clientSecret,
            };
        }

        const result = {
            ...tenant,
            client: clientCredentials,
        };

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId: tenant.id,
                actionType: "tenant_created",
                actor: resolveAuditActor(actorToken),
                after: this.sanitizeTenantForLog(tenant),
                requestMeta,
            });
        }

        return result;
    }

    /**
     * Keeps a new tenant apart from a deleted one with the same ID: refuses
     * the ID while the identity provider still has accounts for it, and takes
     * the old audit log entries out of the new tenant's view.
     *
     * The startup import may create a tenant for accounts that exist already,
     * as with a prepared realm or after a database reset. It is refused only
     * when the audit log shows that the ID had a tenant in this database.
     * @returns Whether the ID had a tenant before
     */
    private async separateFromFormerTenant(
        tenantId: string,
        startupImport: boolean,
    ): Promise<boolean> {
        const reused = await this.tenantActionLogService.hasEntries(tenantId);
        const [users, clients] = await Promise.all([
            this.users.countTenantUsers(tenantId),
            this.clients.countTenantClients(tenantId),
        ]);
        if (users + clients > 0) {
            if (reused || !startupImport)
                throw new TenantIdentitiesRemain(tenantId, users, clients);
            this.logger.warn(
                `[${tenantId}] Keycloak already has ${users} user(s) and ${clients} client(s) of this new tenant; they can use it`,
            );
        }
        if (reused)
            await this.tenantActionLogService.setAsideFormerTenant(tenantId);
        return reused;
    }

    /**
     * The tenant that a token of the identity provider names.
     * @param issuedAt The token's `iat`, in seconds
     * @returns `"former"` for a token issued before the tenant was created
     * with the ID of a deleted one: it may belong to that one; `"deleting"`
     * while the tenant's delete runs
     * @throws TenantNotFound
     */
    async getTenantOfToken(
        id: string,
        issuedAt: number | undefined,
    ): Promise<TenantData | "former" | "deleting"> {
        const { tenant, tokensValidAfter } =
            await this.tenantRepository.getForToken(id);
        if (isDeleteClaim(tokensValidAfter)) return "deleting";
        // iat has whole seconds, so a token of the same second passes.
        const current =
            !tokensValidAfter ||
            (issuedAt !== undefined &&
                issuedAt >= Math.floor(tokensValidAfter.getTime() / 1000));
        return current ? tenant : "former";
    }

    /**
     * Get a tenant by ID
     * @param id The ID of the tenant to retrieve
     * @returns The tenant entity
     */
    getTenant(id: string): Promise<TenantData> {
        return this.tenantRepository.getWithClients(id);
    }

    /**
     * Sends an event to set up a tenant, allowing all other services to listen and react accordingly.
     * @param tenant
     */
    async setUpTenant(tenant: TenantData) {
        await this.encryptionService.onTenantInit(tenant.id);
        await this.tenantRepository.update(tenant.id, { status: "active" });
    }

    /**
     * Update a tenant by ID
     * @param id The ID of the tenant to update
     * @param data The updated tenant data
     * @returns The updated tenant entity
     */
    updateTenant(
        id: string,
        data: UpdateTenant,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ): Promise<TenantData> {
        return this.recordedUpdate(id, data, actorToken, requestMeta);
    }

    /** Writes tenant fields and records the change in the audit log. */
    private async recordedUpdate(
        id: string,
        data: TenantUpdate,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ): Promise<TenantData> {
        const existing = await this.getTenant(id);
        await this.tenantRepository.update(id, data);
        const updated = await this.getTenant(id);

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId: id,
                actionType: "tenant_updated",
                actor: resolveAuditActor(actorToken),
                changedFields: this.getChangedFields(existing, updated),
                before: this.sanitizeTenantForLog(existing),
                after: this.sanitizeTenantForLog(updated),
                requestMeta,
            });
        }

        return updated;
    }

    /**
     * Sets the tenant's default access key chain, or with null removes it,
     * and returns the setting with the key chain now used where no
     * configuration names one.
     */
    async setDefaultAccessKeyChain(
        tenantId: string,
        defaultAccessKeyChainId: string | null,
        actorToken: TokenPayload,
        requestMeta: AuditLogRequestMeta,
    ): Promise<{ defaultAccessKeyChainId?: string; keyChainId?: string }> {
        // The other entries of the map stay.
        const { defaultKeyChains } = await this.getTenant(tenantId);
        const { access: _previous, ...others } = defaultKeyChains ?? {};
        const next: DefaultKeyChains = defaultAccessKeyChainId
            ? { ...others, access: defaultAccessKeyChainId }
            : others;
        // Refuses a key chain of another tenant or usage type.
        if (defaultAccessKeyChainId) {
            await this.keyChainService.assertAccessKeyChain(
                tenantId,
                defaultAccessKeyChainId,
            );
        }
        await this.recordedUpdate(
            tenantId,
            { defaultKeyChains: defaultKeyChainsOrNull(next) },
            actorToken,
            requestMeta,
        );
        return this.keyChainService.getDefaultAccessKeyChain(tenantId);
    }

    /**
     * Deletes a tenant by ID, its accounts at the identity provider first:
     * while one is left, the tenant stays and the delete can be repeated.
     * For an ID without a tenant it removes accounts a former one left.
     * @param tenantId The ID of the tenant to delete
     * @throws TenantDeleteRunning, TenantDeleteSuperseded
     */
    async deleteTenant(
        tenantId: string,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        const existingTenant = await this.tenantRepository.findById(tenantId);

        const { removedClients, removedUsers } = existingTenant
            ? await this.removeTenant(tenantId)
            : await this.removeFormerAccounts(tenantId);
        this.variableNamespaces.remove(tenantId);

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "tenant_deleted",
                actor: resolveAuditActor(actorToken),
                before: existingTenant
                    ? this.sanitizeTenantForLog(existingTenant)
                    : undefined,
                after:
                    removedUsers + removedClients > 0
                        ? { removedUsers, removedClients }
                        : undefined,
                requestMeta,
            });
        }
    }

    private async removeFormerAccounts(tenantId: string) {
        return {
            removedClients: await this.clients.removeTenantClients(tenantId),
            removedUsers: await this.users.removeTenantUsers(tenantId),
        };
    }

    /**
     * Removes the accounts of the tenant, its files and its row, in this
     * order. It claims the tenant for that: other deletes are refused, and so
     * are the identity provider's tokens, which could create accounts while
     * they are removed.
     *
     * When that fails, the tenant stays and is accessible again. If accounts
     * may be gone, only new tokens are accepted: those of a removed account
     * are valid until they expire. After a crash, or when access cannot be
     * given back, the tenant stays refused until its delete is repeated.
     */
    private async removeTenant(tenantId: string) {
        const { tokensValidAfter: before } =
            await this.tenantRepository.getForToken(tenantId);
        // What an interrupted delete removed is unknown.
        const interrupted = isDeleteClaim(before);
        if (isBeingDeleted(before, new Date()))
            throw new TenantDeleteRunning(tenantId);
        const firstClaim = await this.claimForDelete(tenantId, before);
        if (!firstClaim) throw new TenantDeleteRunning(tenantId);
        let claim = firstClaim;
        const renew = async () => {
            const renewed = await this.claimForDelete(tenantId, claim);
            if (!renewed) throw new TenantDeleteSuperseded(tenantId);
            claim = renewed;
        };
        let accountsKept = false;
        try {
            const removedClients = await this.clients.removeTenantClients(
                tenantId,
                renew,
            );
            await renew();
            const removedUsers = await this.users.removeTenantUsers(
                tenantId,
                renew,
            );
            await renew();
            accountsKept = !interrupted && removedClients + removedUsers === 0;
            await this.filesService.deleteByTenant(tenantId, renew);
            // Deletes everything that belongs to the tenant by cascade.
            if (!(await this.tenantRepository.deleteClaimed(tenantId, claim)))
                throw new TenantDeleteSuperseded(tenantId);
            return { removedClients, removedUsers };
        } catch (error) {
            await this.endDeleteClaim(
                tenantId,
                claim,
                accountsKept ? before : new Date(),
            );
            throw error;
        }
    }

    /**
     * Claims the tenant for a delete, or renews its claim.
     * @param current The `tokensValidAfter` the claim replaces
     * @returns The claim, or undefined when another delete was faster
     */
    private async claimForDelete(
        tenantId: string,
        current: Date | null,
    ): Promise<Date | undefined> {
        const claim = deleteClaim(new Date());
        const claimed = await this.tenantRepository.replaceTokensValidAfter(
            tenantId,
            current,
            claim,
        );
        return claimed ? claim : undefined;
    }

    /**
     * Gives access to the tenant back after its delete failed, unless another
     * delete claimed it meanwhile.
     */
    private async endDeleteClaim(
        tenantId: string,
        claim: Date,
        tokensValidAfter: Date | null,
    ) {
        try {
            await this.tenantRepository.replaceTokensValidAfter(
                tenantId,
                claim,
                tokensValidAfter,
            );
        } catch (error) {
            this.logger.error(
                `[${tenantId}] The delete failed and the tenant's tokens stay refused; delete the tenant again in ${DELETE_CLAIM_MS / 60_000} minutes`,
                error instanceof Error ? error.stack : error,
            );
        }
    }

    /**
     * Checks the status list publication target of an `info.json`: its
     * endpoint against the outbound URL policy, a secret reference against
     * the secret policy, and a secret of the tenant it names against the
     * secret's `uses` and `destinations`. The folder's secrets are imported
     * after `info.json`, so one the tenant does not have yet passes; every
     * push checks it again.
     *
     * @throws BadRequestException naming the field
     */
    private async assertStatusListPublication(
        tenantId: string,
        target: StatusListPublication | undefined,
    ): Promise<void> {
        if (!target) return;
        const named = statusListPublicationSecretRef(target);
        await assertStatusListPublicationTarget(
            this.secretValues,
            this.outboundUrlPolicy,
            tenantId,
            target,
            undefined,
            { later: (id) => id === named },
        );
    }

    private sanitizeTenantForLog(tenant: TenantData): Record<string, unknown> {
        return {
            id: tenant.id,
            name: tenant.name,
            description: tenant.description,
            status: tenant.status,
            sessionConfig: tenant.sessionConfig,
            statusListConfig: tenant.statusListConfig,
            defaultKeyChains: tenant.defaultKeyChains,
        };
    }

    private getChangedFields(before: TenantData, after: TenantData): string[] {
        return getChangedFieldsForKeys(before, after, [
            "name",
            "description",
            "sessionConfig",
            "statusListConfig",
            "defaultKeyChains",
        ]);
    }
}
