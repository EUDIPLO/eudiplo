import {
    BadRequestException,
    ForbiddenException,
    Inject,
    Injectable,
    Logger,
} from "@nestjs/common";
import type { AuditLogRequestMeta } from "../../../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../../../audit-log/audit-log.service.js";
import {
    getChangedFields,
    resolveAuditActor,
} from "../../../../audit-log/audit-log-context.util.js";
import {
    type ConfigAllowList,
    configAllowListAllows,
} from "../../../../auth/client/domain/config-allow-list.js";
import { TokenPayload } from "../../../../auth/token.decorator.js";
import { CertService } from "../../../../crypto/key/cert/cert.service.js";
import { KeyUsageType } from "../../../../crypto/key/types/key-usage-type.js";
import { ConfigImportService } from "../../../../platform/config-import/config-import.service.js";
import {
    ConfigImportOrchestratorService,
    ImportPhase,
} from "../../../../platform/config-import/config-import-orchestrator.service.js";
import { ResourceIdTaken } from "../../../../shared/domain/conflict-error.js";
import { loadConfigDto } from "../../../../shared/utils/config-file-loader.util.js";
import { FilesService } from "../../../../storage/files.service.js";
import { PresentationConfigService } from "../../../../verifier/presentations/configuration/presentation-config.service.js";
import { IssuancePolicyService } from "../../issuance-policy/issuance-policy.service.js";
import { WalletUnitSourceService } from "../../wallet-unit-source/wallet-unit-source.service.js";
import {
    ACTIVE_CREDENTIALS_REQUIRE_STATUS_MANAGEMENT,
    type ActiveCredentialPolicySettings,
    activeCredentialsLackStatusManagement,
} from "../domain/active-credential-policy.js";
import {
    CredentialConfigVersionNotFound,
    credentialConfigVersionChanged,
    withCredentialConfigChange,
} from "../domain/credential-config-version.js";
import type { CredentialConfiguration as CredentialConfig } from "../domain/credential-configuration.js";
import { disclosurePolicyChanged } from "../domain/disclosure-policy-change.js";
import { mdocImageFieldProblems } from "../domain/mdoc-image-elements.js";
import {
    type WalletUnitRevocationSettings,
    walletUnitRevocationProblems,
} from "../domain/wallet-unit-revocation-policy.js";
import { CredentialConfigCreate } from "../dto/credential-config-create.dto.js";
import { CredentialConfigUpdate } from "../dto/credential-config-update.dto.js";
import { IaeActionType } from "../entities/iae-action.dto.js";
import {
    AUTHORIZATION_SERVER_IDS,
    type AuthorizationServerIds,
} from "../ports/authorization-server-ids.js";
import {
    CREDENTIAL_CONFIGURATION_REPOSITORY,
    type CredentialConfigurationRepository,
} from "../ports/credential-configuration.repository.js";
import {
    ISSUED_CREDENTIAL_REVOCATION,
    type IssuedCredentialRevocation,
} from "../ports/issued-credential-revocation.js";
import { CredentialConfigCreateSchema } from "../schemas/credential-config.schema.js";
import type { ClaimFieldDefinition } from "../utils/types.js";

/** Options of {@link CredentialConfigService.update}. */
export interface CredentialConfigUpdateOptions {
    /**
     * Revoke the credentials issued under the configuration when the update
     * adds, changes or deletes its embedded disclosure policy (ARF Annex 2,
     * EDP_11). Not stored; without it the update revokes nothing.
     */
    revokeOnDisclosurePolicyChange?: boolean;
    /**
     * The credential configurations the caller is limited to
     * (`allowedIssuanceConfigs`); none (null) is no limit, an empty list
     * allows no configuration. A limited caller may not revoke the
     * credentials of another configuration.
     */
    allowedCredentialConfigurationIds?: ConfigAllowList;
}

/**
 * Service for managing credential configurations.
 */
@Injectable()
export class CredentialConfigService {
    private readonly logger = new Logger(CredentialConfigService.name);

    /**
     * Constructor for CredentialConfigService.
     * @param credentialConfigRepository - Tenant-scoped credential configuration store.
     */
    constructor(
        @Inject(CREDENTIAL_CONFIGURATION_REPOSITORY)
        private readonly credentialConfigRepository: CredentialConfigurationRepository,
        private readonly certService: CertService,
        private readonly filesService: FilesService,
        private readonly configImportService: ConfigImportService,
        private readonly configImportOrchestrator: ConfigImportOrchestratorService,
        private readonly presentationConfigService: PresentationConfigService,
        private readonly tenantActionLogService: AuditLogService,
        @Inject(ISSUED_CREDENTIAL_REVOCATION)
        private readonly issuedCredentials: IssuedCredentialRevocation,
        private readonly issuancePolicies: IssuancePolicyService,
        private readonly walletUnitSource: WalletUnitSourceService,
        @Inject(AUTHORIZATION_SERVER_IDS)
        private readonly authorizationServerIds: AuthorizationServerIds,
    ) {
        this.configImportOrchestrator.register(
            "credentials",
            ImportPhase.CONFIGURATION,
            (tenantId) => this.importForTenant(tenantId),
        );
    }

    /**
     * Imports credential configs for a specific tenant.
     */
    public async importForTenant(tenantId: string) {
        await this.configImportService.importConfigsForTenant<CredentialConfigCreate>(
            tenantId,
            {
                subfolder: "issuance/credentials",
                fileExtension: ".json",
                validationSchema: CredentialConfigCreateSchema,
                resourceType: "credential config",
                checkExists: (tid, data) =>
                    this.getById(tid, data.id)
                        .then(() => true)
                        .catch(() => false),
                deleteExisting: (tid, data) =>
                    this.credentialConfigRepository
                        .deleteForTenant(tid, data.id)
                        .then(() => undefined),
                loadData: (filePath, tenantId) =>
                    loadConfigDto(
                        filePath,
                        CredentialConfigCreateSchema,
                        (value) =>
                            this.configImportService.replacePlaceholders(
                                value,
                                "tenant",
                                "resolve",
                                tenantId,
                            ),
                    ),
                processItem: async (tid, config) => {
                    await this.processCredentialConfig(tid, config);
                },
            },
        );
    }

    /**
     * Process a credential config for import.
     * Note: IAE action validation is skipped during import because
     * presentation configs are imported in a later phase (REFERENCES).
     */
    private async processCredentialConfig(
        tenantId: string,
        config: CredentialConfigCreate,
    ) {
        // Replace image references with actual URLs
        await this.replaceImageReferences(tenantId, config);

        await this.validateAttestationKeyChain(tenantId, config.keyChainId);

        // Keep runtime-linked schema metadata unless the imported file explicitly
        // sets (or clears) schemaMeta. This avoids losing registrar linkage on
        // forced imports/reloads when schemaMeta is omitted from file configs.
        const existing = await this.getById(tenantId, config.id).catch(
            () => null,
        );
        if (
            existing?.schemaMeta !== undefined &&
            config.schemaMeta === undefined
        ) {
            config.schemaMeta = existing.schemaMeta;
        }

        // Skip IAE validation during import - presentation configs are imported later
        await this.store(tenantId, config, true);
    }

    private async validateAttestationKeyChain(
        tenantId: string,
        keyChainId?: string | null,
    ): Promise<void> {
        if (!keyChainId) {
            return;
        }

        await this.certService.find({
            tenantId,
            type: KeyUsageType.Attestation,
            keyId: keyChainId,
        });
    }

    /**
     * Replaces a single image reference with a public URL, or returns undefined if invalid.
     */
    private async resolveImageUrl(
        tenantId: string,
        image: { uri?: string } | undefined,
        context: string,
    ): Promise<{ uri: string } | undefined> {
        if (!image?.uri) {
            return undefined;
        }
        const url = await this.filesService.replaceUriWithPublicUrl(
            tenantId,
            image.uri,
        );
        if (url) {
            return { uri: url };
        }
        this.logger.warn(
            `[${tenantId}] Could not find image ${image.uri} for ${context}`,
        );
        return undefined;
    }

    /**
     * Replaces image references (logo, background_image) with actual public URLs.
     * This is used both during file import and API calls.
     * @param tenantId - The ID of the tenant.
     * @param config - The credential config to process.
     */
    private async replaceImageReferences(
        tenantId: string,
        config: CredentialConfigCreate | CredentialConfigUpdate,
    ): Promise<void> {
        if (!config.config?.display) {
            return;
        }

        config.config.display = await Promise.all(
            config.config.display.map(async (display) => {
                display.background_image = await this.resolveImageUrl(
                    tenantId,
                    display.background_image,
                    "credentials config background_image",
                );
                display.logo = await this.resolveImageUrl(
                    tenantId,
                    display.logo,
                    "credentials config logo",
                );
                return display;
            }),
        );
    }

    /**
     * Retrieves all credential configurations for a given tenant.
     * @param tenantId - The ID of the tenant.
     * @returns A promise that resolves to an array of CredentialConfig entities.
     */
    get(tenantId: string) {
        return this.credentialConfigRepository.listForTenant(tenantId);
    }

    /**
     * Retrieves a credential configuration by its ID for a given tenant.
     * @param tenantId
     * @param id
     * @returns
     */
    getById(tenantId: string, id: string) {
        return this.credentialConfigRepository.getForTenant(tenantId, id);
    }

    /**
     * Validates IAE actions in a credential configuration.
     * Checks that all referenced presentation configs exist.
     * @param tenantId - The ID of the tenant.
     * @param config - The credential config to validate.
     * @throws BadRequestException if a referenced presentation config doesn't exist.
     */
    private async validateIaeActions(
        tenantId: string,
        config: CredentialConfigCreate | CredentialConfigUpdate,
    ): Promise<void> {
        if (!config.iaeActions?.length) {
            return;
        }

        for (const action of config.iaeActions) {
            if (action.type === IaeActionType.OPENID4VP_PRESENTATION) {
                const presentationConfigId = (
                    action as { presentationConfigId: string }
                ).presentationConfigId;

                try {
                    await this.presentationConfigService.getPresentationConfig(
                        presentationConfigId,
                        tenantId,
                    );
                } catch {
                    throw new BadRequestException(
                        `IAE action references presentation config '${presentationConfigId}' which does not exist`,
                    );
                }
            }
        }
    }

    /**
     * Refuses `authorizationServers` that name an entry the issuance
     * configuration does not have: the configuration would not be issued.
     * A disabled entry is accepted, it may be enabled later.
     * @param ids the IDs a create names, or an update adds
     * @throws BadRequestException
     */
    private async assertAuthorizationServersExist(
        tenantId: string,
        ids: readonly string[] | null | undefined,
    ): Promise<void> {
        if (!ids?.length) return;
        const known = new Set(
            await this.authorizationServerIds.forTenant(tenantId),
        );
        const unknown = ids.filter((id) => !known.has(id));
        if (unknown.length > 0) {
            const names = unknown.map((id) => `'${id}'`).join(", ");
            throw new BadRequestException(
                `authorizationServers names ${names}, which the issuance configuration does not have as an authorization server`,
            );
        }
    }

    /**
     * The tenant's credential configurations that name at least one of the
     * authorization server entries, with the entries each names, so the
     * issuance configuration can refuse to remove such an entry. Disabled
     * configurations count: they can be enabled again.
     */
    async namingAuthorizationServers(
        tenantId: string,
        serverIds: readonly string[],
    ): Promise<Array<{ id: string; authorizationServers: string[] }>> {
        if (serverIds.length === 0) return [];
        return (await this.credentialConfigRepository.listForTenant(tenantId))
            .map((config) => ({
                id: config.id,
                authorizationServers: config.authorizationServers ?? [],
            }))
            .filter(({ authorizationServers }) =>
                authorizationServers.some((id) => serverIds.includes(id)),
            );
    }

    /**
     * Creates a credential configuration for a given tenant.
     * Refuses an ID the tenant already uses: changes go through
     * {@link update}.
     * @throws ResourceIdTaken when the tenant has a configuration with this ID.
     */
    async create(
        tenantId: string,
        config: CredentialConfigCreate,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        // Checked before the image and reference checks for a clear answer;
        // the insert decides between concurrent creates.
        if (
            await this.credentialConfigRepository.existsForTenant(
                tenantId,
                config.id,
            )
        ) {
            throw new ResourceIdTaken("Credential configuration", config.id);
        }
        return this.persist(
            tenantId,
            config,
            { skipValidation: false, replace: false },
            actorToken,
            requestMeta,
        );
    }

    /**
     * Stores a credential configuration for a given tenant.
     * If the configuration already exists, it will be overwritten: only
     * configuration imports (config folder, bundles) replace stored
     * configurations, the API creates with {@link create}.
     * Automatically replaces image references with public URLs.
     * Validates IAE action references.
     * @param tenantId - The ID of the tenant.
     * @param config - The CredentialConfig entity to store.
     * @param skipValidation - Skip IAE action validation (used during file imports).
     * @returns A promise that resolves to the stored CredentialConfig entity.
     */
    async store(
        tenantId: string,
        config: CredentialConfigCreate,
        skipValidation = false,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        return this.persist(
            tenantId,
            config,
            { skipValidation, replace: true },
            actorToken,
            requestMeta,
        );
    }

    /**
     * Checks and stores a configuration: inserted when `replace` is false,
     * replacing a stored one when it is true.
     * @throws ResourceIdTaken when `replace` is false and the ID is taken.
     */
    private async persist(
        tenantId: string,
        config: CredentialConfigCreate,
        {
            skipValidation,
            replace,
        }: { skipValidation: boolean; replace: boolean },
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        assertActiveCredentialsEnforceable(config);
        assertWalletUnitRevocationEnforceable(config);
        assertMdocImagesAreByteStrings(config);
        await this.issuancePolicies.assertCredentialConfigMeetsPolicy(
            tenantId,
            config.id,
            config,
        );
        // An import may change the issuance configuration as well: its plan
        // warns for the state it leaves (WALLET_UNIT_NOT_FOLLOWED), and a
        // configuration that names an authorization server the import does
        // not bring is not issued.
        if (!replace) {
            await this.assertAuthorizationServersExist(
                tenantId,
                config.authorizationServers,
            );
            await this.walletUnitSource.assertCredentialConfigHasSource(
                tenantId,
                config,
            );
        }
        await this.replaceImageReferences(tenantId, config);
        await this.validateAttestationKeyChain(tenantId, config.keyChainId);
        if (!skipValidation) {
            await this.validateIaeActions(tenantId, config);
        }
        // As for the other optional fields, a document without `disabled`
        // keeps the stored state (imports compare it so, see
        // ConfigBundleService.compareDocument); a new one starts enabled.
        const row = { ...config, tenantId };
        const saved = replace
            ? await this.replaceVersioned(tenantId, row)
            : await this.credentialConfigRepository.create({
                  ...row,
                  version: await this.nextVersion(tenantId, config.id),
              });

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "credential_config_created",
                actor: resolveAuditActor(actorToken),
                changedFields: getChangedFields(
                    undefined,
                    this.sanitizeCredentialConfigForLog(saved),
                ),
                after: this.sanitizeCredentialConfigForLog(saved),
                requestMeta,
            });
        }

        return saved;
    }

    /**
     * The next version number of a configuration ID. An ID that was deleted
     * continues its numbers, so that a version a session recorded keeps
     * naming the same content.
     * @param current - The stored version, when the configuration exists.
     */
    private async nextVersion(
        tenantId: string,
        id: string,
        current = 0,
    ): Promise<number> {
        return (
            Math.max(
                current,
                await this.credentialConfigRepository.latestVersion(
                    tenantId,
                    id,
                ),
            ) + 1
        );
    }

    /**
     * Stores a configuration that replaces a stored one (imports), with a
     * new version when the versioned content changed.
     */
    private async replaceVersioned(
        tenantId: string,
        row: CredentialConfigCreate & { tenantId: string },
    ): Promise<CredentialConfig> {
        const existing = await this.credentialConfigRepository.findForTenant(
            tenantId,
            row.id,
        );
        if (!existing) {
            return this.credentialConfigRepository.save(
                { ...row, version: await this.nextVersion(tenantId, row.id) },
                true,
            );
        }
        await this.credentialConfigRepository.ensureVersionStored(existing);
        // As stored: a field the document leaves undefined keeps its value.
        const next = withCredentialConfigChange(existing, row);
        const changed = credentialConfigVersionChanged(existing, next);
        return this.credentialConfigRepository.save(
            {
                ...next,
                version: changed
                    ? await this.nextVersion(tenantId, row.id, existing.version)
                    : existing.version,
            },
            changed,
        );
    }

    /**
     * Every stored version of a configuration, oldest first; also those of a
     * deleted one.
     * @throws CredentialConfigVersionNotFound when the ID never had a version.
     */
    async getVersions(tenantId: string, id: string) {
        const current = await this.credentialConfigRepository.findForTenant(
            tenantId,
            id,
        );
        if (current) {
            await this.credentialConfigRepository.ensureVersionStored(current);
        }
        const versions = await this.credentialConfigRepository.listVersions(
            tenantId,
            id,
        );
        if (versions.length === 0) {
            throw new CredentialConfigVersionNotFound(id);
        }
        return versions;
    }

    /** @throws CredentialConfigVersionNotFound */
    async getVersion(tenantId: string, id: string, version: number) {
        const current = await this.credentialConfigRepository.findForTenant(
            tenantId,
            id,
        );
        if (current?.version === version) {
            await this.credentialConfigRepository.ensureVersionStored(current);
        }
        const found = await this.credentialConfigRepository.findVersion(
            tenantId,
            id,
            version,
        );
        if (!found) throw new CredentialConfigVersionNotFound(id, version);
        return found;
    }

    /**
     * Refuses the revocation opt-in for a caller limited to other credential
     * configurations (`allowedIssuanceConfigs`).
     */
    private assertMayRevokeIssued(
        id: string,
        options: CredentialConfigUpdateOptions,
    ): void {
        if (
            options.revokeOnDisclosurePolicyChange &&
            !configAllowListAllows(
                options.allowedCredentialConfigurationIds,
                id,
            )
        ) {
            throw new ForbiddenException(
                `Client is not authorized to revoke credentials of credential configuration ${id}`,
            );
        }
    }

    /**
     * The second revocation pass of a disclosure policy change, after the new
     * policy is stored. Credentials issued while the policy was being stored
     * were issued under the old policy too. Entries carry no allocation time,
     * so one issued under the new policy in this short window is revoked as
     * well. Best effort: the new policy is stored by now, so a repeated
     * request would not revoke again, and failing here would only drop the
     * audit record.
     * @param revokedBefore - The entries the first pass revoked, for the log.
     */
    private async revokeIssuedDuringSave(
        tenantId: string,
        id: string,
        revokedBefore: number,
    ): Promise<void> {
        let revoked = revokedBefore;
        try {
            revoked += await this.issuedCredentials.revokeIssuedUnder(
                tenantId,
                id,
            );
        } catch (error) {
            this.logger.error(
                `[${tenantId}] Could not revoke credentials of credential configuration ${id} issued while its embedded disclosure policy changed: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
        }
        this.logger.log(
            `[${tenantId}] Revoked ${revoked} credential(s) of credential configuration ${id} after its embedded disclosure policy changed`,
        );
    }

    /**
     * Checks the rules that tie active credentials and wallet unit revocation
     * to status management, with the values the update leaves unchanged taken
     * from the stored configuration.
     */
    private assertUpdateEnforceable(
        config: CredentialConfigUpdate,
        existing: CredentialConfig,
    ): void {
        // Checked only when the update touches the policy, so that partial
        // updates of other fields (e.g. registrar schema metadata) keep working
        // for configurations stored before the rule was enforced.
        if (
            config.activeCredentials !== undefined ||
            config.statusManagement !== undefined
        ) {
            assertActiveCredentialsEnforceable({
                activeCredentials:
                    config.activeCredentials !== undefined
                        ? config.activeCredentials
                        : existing.activeCredentials,
                statusManagement:
                    config.statusManagement !== undefined
                        ? config.statusManagement
                        : existing.statusManagement,
            });
        }
        if (
            config.revokeWithWalletUnit !== undefined ||
            config.statusManagement !== undefined ||
            config.config !== undefined
        ) {
            assertWalletUnitRevocationEnforceable({
                revokeWithWalletUnit:
                    config.revokeWithWalletUnit !== undefined
                        ? config.revokeWithWalletUnit
                        : existing.revokeWithWalletUnit,
                statusManagement:
                    config.statusManagement !== undefined
                        ? config.statusManagement
                        : existing.statusManagement,
                config:
                    config.config !== undefined
                        ? config.config
                        : existing.config,
            });
        }
        if (config.config !== undefined || config.fields !== undefined) {
            assertMdocImagesAreByteStrings({
                config: config.config ?? existing.config,
                fields: config.fields ?? existing.fields,
            });
        }
    }

    /**
     * Updates a credential configuration for a given tenant.
     * Only updates fields that are provided in the config.
     * Set fields to null to clear them.
     * Automatically replaces image references with public URLs.
     * Validates IAE action references.
     * @param tenantId - The ID of the tenant.
     * @param id - The ID of the CredentialConfig entity to update.
     * @param config - The partial CredentialConfig to update.
     * @param options - Whether a change of the embedded disclosure policy
     * revokes the credentials issued under the configuration.
     * @returns A promise that resolves to the updated CredentialConfig entity.
     */
    async update(
        tenantId: string,
        id: string,
        config: CredentialConfigUpdate,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
        options: CredentialConfigUpdateOptions = {},
    ) {
        this.assertMayRevokeIssued(id, options);
        await this.replaceImageReferences(tenantId, config);
        await this.validateIaeActions(tenantId, config);
        const existing = await this.getById(tenantId, id);
        this.assertUpdateEnforceable(config, existing);
        // The whole configuration as the update leaves it, so that a policy
        // rule is checked also when the update changes another field.
        await this.issuancePolicies.assertCredentialConfigMeetsPolicy(
            tenantId,
            id,
            { ...existing, ...config },
        );
        await this.walletUnitSource.assertCredentialConfigHasSource(
            tenantId,
            withCredentialConfigChange(existing, config),
            existing,
        );
        // The update schema carries no cross-field checks of the create
        // schema, so the list is checked for repeats here.
        if (
            config.authorizationServers &&
            new Set(config.authorizationServers).size !==
                config.authorizationServers.length
        ) {
            throw new BadRequestException(
                "authorizationServers must not repeat an ID",
            );
        }
        // Only the IDs the update adds: a configuration whose server was
        // removed since can still be changed otherwise.
        await this.assertAuthorizationServersExist(
            tenantId,
            config.authorizationServers?.filter(
                (id) => !existing.authorizationServers?.includes(id),
            ),
        );
        const keyChainId =
            config.keyChainId !== undefined
                ? (config.keyChainId ?? undefined)
                : existing.keyChainId;
        await this.validateAttestationKeyChain(tenantId, keyChainId);
        const revoke =
            options.revokeOnDisclosurePolicyChange === true &&
            disclosurePolicyChanged(
                existing.embeddedDisclosurePolicy,
                config.embeddedDisclosurePolicy,
            );
        // Revoked before the new policy is stored, so that a failed revocation
        // leaves the policy unchanged and repeating the request finishes it.
        const revoked = revoke
            ? await this.issuedCredentials.revokeIssuedUnder(tenantId, id)
            : 0;
        await this.credentialConfigRepository.ensureVersionStored(existing);
        const next = {
            ...withCredentialConfigChange(existing, config),
            // null clears the flag, as for the other optional fields
            ...(config.disabled === null ? { disabled: false } : {}),
            id,
            tenantId,
        };
        const newVersion = credentialConfigVersionChanged(existing, next);
        const saved = await this.credentialConfigRepository.save(
            {
                ...next,
                version: newVersion
                    ? await this.nextVersion(tenantId, id, existing.version)
                    : existing.version,
            },
            newVersion,
        );
        if (revoke) {
            await this.revokeIssuedDuringSave(tenantId, id, revoked);
        }

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "credential_config_updated",
                actor: resolveAuditActor(actorToken),
                changedFields: getChangedFields(
                    this.sanitizeCredentialConfigForLog(existing),
                    this.sanitizeCredentialConfigForLog(saved),
                ),
                before: this.sanitizeCredentialConfigForLog(existing),
                after: this.sanitizeCredentialConfigForLog(saved),
                requestMeta,
            });
        }

        return saved;
    }

    /**
     * Deletes a credential configuration for a given tenant.
     * @param tenantId - The ID of the tenant.
     * @param id - The ID of the CredentialConfig entity to delete.
     * @returns A promise that resolves to the result of the delete operation.
     */
    async delete(
        tenantId: string,
        id: string,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        const existing = await this.getById(tenantId, id);
        const result = await this.credentialConfigRepository.deleteForTenant(
            tenantId,
            id,
        );

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "credential_config_deleted",
                actor: resolveAuditActor(actorToken),
                before: this.sanitizeCredentialConfigForLog(existing),
                requestMeta,
            });
        }

        return result;
    }

    private sanitizeCredentialConfigForLog(
        config: CredentialConfig,
    ): Record<string, unknown> {
        return {
            id: config.id,
            format: config.config?.format,
            config: config.config,
            fields: config.fields,
            vct: config.vct,
            schemaMeta: config.schemaMeta,
            iaeActions: config.iaeActions,
            keyChainId: config.keyChainId,
            approval: config.approval,
            authorizationServers: config.authorizationServers,
            version: config.version,
            disabled: config.disabled ?? false,
        };
    }
}

/** Rejects an mDOC configuration that would issue an image as text (HTTP 400). */
function assertMdocImagesAreByteStrings(settings: {
    config: { format: string; docType?: string };
    fields?: unknown[] | null;
}): void {
    if (settings.config.format !== "mso_mdoc") return;
    const problems = mdocImageFieldProblems(
        settings.fields as ClaimFieldDefinition[] | undefined,
        settings.config.docType,
    );
    if (problems.length > 0) {
        throw new BadRequestException(
            problems.map((problem) => problem.message).join(" "),
        );
    }
}

/** Rejects revocation with the wallet unit that cannot be enforced (HTTP 400). */
function assertWalletUnitRevocationEnforceable(
    settings: WalletUnitRevocationSettings,
): void {
    const problems = walletUnitRevocationProblems(settings);
    if (problems.length > 0) {
        throw new BadRequestException(
            problems.map((problem) => problem.message).join(" "),
        );
    }
}

/** Rejects an active-credential limit that cannot be enforced (HTTP 400). */
function assertActiveCredentialsEnforceable(
    settings: ActiveCredentialPolicySettings,
): void {
    if (activeCredentialsLackStatusManagement(settings)) {
        throw new BadRequestException(
            ACTIVE_CREDENTIALS_REQUIRE_STATUS_MANAGEMENT,
        );
    }
}
