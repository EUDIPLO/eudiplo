import {
    BadRequestException,
    Inject,
    Injectable,
    Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../../audit-log/audit-log.service.js";
import {
    getChangedFieldsForKeys,
    resolveAuditActor,
} from "../../../audit-log/audit-log-context.util.js";
import { TokenPayload } from "../../../auth/token.decorator.js";
import { KeyChainService } from "../../../crypto/key/key-chain.service.js";
import { ConfigImportService } from "../../../platform/config-import/config-import.service.js";
import {
    ConfigImportOrchestratorService,
    ImportPhase,
} from "../../../platform/config-import/config-import-orchestrator.service.js";
import {
    SECRET_REFERENCES,
    type SecretReferences,
} from "../../../platform/secrets/application/secret-references.js";
import {
    isSecretRef,
    type SecretFieldValue,
} from "../../../platform/secrets/domain/secret-field-value.js";
import {
    SECRET_FIELD_VALUES,
    type SecretFieldValues,
} from "../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import {
    SECRET_USAGE,
    type SecretUsage,
} from "../../../platform/secrets/tenant-secrets/application/secret-usage.js";
import type {
    SecretUser,
    StoredSecretField,
} from "../../../platform/secrets/tenant-secrets/domain/secret-user.js";
import { assertSecretFieldValueAllowed } from "../../../platform/secrets/tenant-secrets/secret-field-request.js";
import { loadConfigDto } from "../../../shared/utils/config-file-loader.util.js";
import { FilesService } from "../../../storage/files.service.js";
import { unregisteredTrustAnchorsMessage } from "../../../trust/federation-trust-anchor/domain/federation-trust-anchor-errors.js";
import { FederationTrustAnchorService } from "../../../trust/federation-trust-anchor/federation-trust-anchor.service.js";
import { normalizeTrustListRefs } from "../../../trust/types.js";
import type { TrustListRef } from "../../../verifier/presentations/entities/presentation-config.entity.js";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";
import {
    deriveRegistrationCertificateMaterial,
    type RegistrationCertificateMaterial,
} from "../../issuance/oid4vci/domain/issuer-registration-certificate.js";
import { CredentialConfigService } from "../credentials/credential-config/credential-config.service.js";
import type { PolicyIssuanceSettings } from "../issuance-policy/domain/issuance-policy.js";
import { IssuancePolicyService } from "../issuance-policy/issuance-policy.service.js";
import { WalletUnitSourceService } from "../wallet-unit-source/wallet-unit-source.service.js";
import { authenticSourceKeyChainRefusal } from "./domain/authentic-source-key-chain.js";
import {
    DEFAULT_BUILT_IN_AUTHORIZATION_SERVER_ID,
    type IssuanceConfiguration as IssuanceConfig,
    IssuanceConfigurationNotFound,
} from "./domain/issuance-configuration.js";
import { federationEntityIdProblem } from "./domain/own-federation-entity.js";
import {
    referencedAuthorizationServerRefusal,
    removedAuthorizationServerIds,
} from "./domain/referenced-authorization-servers.js";
import {
    REMOVED_CHAINED_VP_MESSAGE,
    usesRemovedChainedVp,
} from "./domain/removed-authorization-servers.js";
import {
    type SignedMetadataSettings,
    signedMetadataKeyChainRefusal,
} from "./domain/signed-metadata.js";
import { upstreamClientSecretUse } from "./domain/upstream-client-secret.js";
import { DisplayInfo } from "./dto/display.dto.js";
import { IssuanceDto } from "./dto/issuance.dto.js";
import {
    ISSUANCE_CONFIG_REPOSITORY,
    type IssuanceConfigRepository,
} from "./ports/issuance-config.repository.js";
import type { AuthenticSourceConfig } from "./schemas/authentic-source.schema.js";
import {
    IssuanceConfigSchema,
    unsupportedFederationOption,
} from "./schemas/issuance.schema.js";
/**
 * Service for managing issuance configurations.
 * It provides methods to get, store, and delete issuance configurations.
 */
@Injectable()
export class IssuanceService {
    private readonly logger = new Logger(IssuanceService.name);

    /**
     * Constructor for IssuanceService.
     * @param issuanceConfigRepo
     * @param credentialsConfigService
     */
    constructor(
        @Inject(ISSUANCE_CONFIG_REPOSITORY)
        private readonly issuanceConfigRepo: IssuanceConfigRepository,
        private readonly filesService: FilesService,
        private readonly credentialConfigService: CredentialConfigService,
        private readonly configImportService: ConfigImportService,
        private readonly configImportOrchestrator: ConfigImportOrchestratorService,
        private readonly tenantActionLogService: AuditLogService,
        private readonly federationTrustAnchors: FederationTrustAnchorService,
        private readonly outboundUrlPolicy: OutboundUrlPolicyService,
        private readonly configService: ConfigService,
        private readonly keyChainService: KeyChainService,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
        private readonly issuancePolicies: IssuancePolicyService,
        @Inject(SECRET_FIELD_VALUES)
        private readonly secretValues: SecretFieldValues,
        @Inject(SECRET_USAGE)
        secretUsage: SecretUsage,
        private readonly walletUnitSource: WalletUnitSourceService,
    ) {
        secretUsage.register((tenantId, secretId) =>
            this.authorizationServersNaming(tenantId, secretId),
        );
        secretUsage.registerFields((tenantId) =>
            this.upstreamClientSecrets(tenantId),
        );
        this.configImportOrchestrator.register(
            "issuance",
            ImportPhase.CONFIGURATION,
            (tenantId) => this.importForTenant(tenantId),
        );
    }

    /**
     * Import issuance configurations for a specific tenant.
     */
    private async importForTenant(tenantId: string) {
        await this.configImportService.importConfigsForTenant<IssuanceDto>(
            tenantId,
            {
                subfolder: "issuance",
                fileExtension: ".json",
                validationSchema: IssuanceConfigSchema,
                resourceType: "issuance config",
                formatValidationError: (error) =>
                    this.configImportService.formatNestedValidationError(error),
                checkExists: (tid) => {
                    return this.getIssuanceConfiguration(tid)
                        .then(() => true)
                        .catch(() => false);
                },
                deleteExisting: async (tid, data) => {
                    // Reject before deleting, so a file naming unregistered
                    // trust anchors does not remove the stored config.
                    const unregistered =
                        await this.federationTrustAnchors.unregistered(
                            tid,
                            data.federation?.trustAnchors?.map(
                                (anchor) => anchor.entityId,
                            ) ?? [],
                        );
                    if (unregistered.length > 0) {
                        throw new BadRequestException(
                            unregisteredTrustAnchorsMessage(unregistered),
                        );
                    }
                    // Likewise for a refused upstream secret reference.
                    await this.assertUpstreamSecretReferences(
                        tid,
                        data.authorizationServers ?? [],
                    );
                    await this.issuanceConfigRepo.deleteForTenant(tid);
                },
                loadData: (filePath, tenantId) =>
                    loadConfigDto(filePath, IssuanceConfigSchema, (value) =>
                        this.configImportService.replacePlaceholders(
                            value,
                            "tenant",
                            "resolve",
                            tenantId,
                        ),
                    ),
                processItem: async (tid, issuanceDto) => {
                    // Replace relative URIs with public URLs
                    issuanceDto.display = await this.replaceUrl(
                        issuanceDto.display,
                        tid,
                    );

                    // The stored configuration is deleted by now, and the
                    // same import may change the credential configurations.
                    await this.storeIssuanceConfiguration(
                        tid,
                        issuanceDto,
                        undefined,
                        undefined,
                        { keepNamedAuthorizationServers: false },
                    );
                },
            },
        );
    }

    private replaceUrl(display: DisplayInfo[], tenantId: string) {
        return Promise.all(
            display.map(async (display) => {
                if (display.logo?.uri) {
                    const uri = await this.filesService.replaceUriWithPublicUrl(
                        tenantId,
                        display.logo.uri.trim(),
                    );
                    if (!uri) {
                        this.logger.warn(
                            `[${tenantId}] Could not find logo ${display.logo.uri}, skipping`,
                        );
                        delete display.logo;
                    } else {
                        display.logo.uri = uri;
                    }
                }
                return display;
            }),
        );
    }

    /**
     * The chained authorization servers of the tenant whose upstream client
     * secret names the secret, as the secret's users are listed.
     */
    async authorizationServersNaming(
        tenantId: string,
        secretId: string,
    ): Promise<SecretUser[]> {
        return (await this.authorizationServersOf(tenantId))
            .filter(
                (server) =>
                    isSecretRef(server.upstream?.clientSecret) &&
                    server.upstream.clientSecret.secretRef === secretId,
            )
            .map((server) => ({
                kind: "IssuanceConfig" as const,
                id: server.id,
                description: `authorization server '${server.id}' of the issuance configuration`,
            }));
    }

    /**
     * The upstream client secrets of the tenant's chained authorization
     * servers that are written into the field, a value or a secret
     * reference, not a named secret.
     */
    async upstreamClientSecrets(
        tenantId: string,
    ): Promise<StoredSecretField[]> {
        return (await this.authorizationServersOf(tenantId)).flatMap(
            (server) => {
                const value = server.upstream?.clientSecret;
                return typeof value === "string"
                    ? [
                          {
                              kind: "IssuanceConfig" as const,
                              id: server.id,
                              property: "authorizationServers",
                              description: `authorization server '${server.id}' of the issuance configuration (upstream.clientSecret)`,
                              value,
                          },
                      ]
                    : [];
            },
        );
    }

    /**
     * The tenant's authorization servers; none for a tenant without an
     * issuance configuration.
     */
    private async authorizationServersOf(
        tenantId: string,
    ): Promise<Array<{ id: string; upstream?: { clientSecret?: unknown } }>> {
        let config: IssuanceConfig;
        try {
            config = await this.getIssuanceConfiguration(tenantId);
        } catch (error) {
            // A tenant without an issuance configuration names no secret.
            if (!(error instanceof IssuanceConfigurationNotFound)) throw error;
            return [];
        }
        return (config.authorizationServers ?? []) as Array<{
            id: string;
            upstream?: { clientSecret?: unknown };
        }>;
    }

    /**
     * Returns the issuance configuration for this tenant.
     * @param tenantId
     * @returns
     */
    public getIssuanceConfiguration(tenantId: string) {
        return this.issuanceConfigRepo.getForTenant(tenantId);
    }

    /**
     * The tenant's issuance configuration, or the default when none is stored:
     * stored first with `store` (a caller that may change it), else returned
     * without storing it, so reading never writes.
     */
    async getIssuanceConfigurationOrDefault(
        tenantId: string,
        { store }: { store: boolean },
    ): Promise<IssuanceConfig> {
        try {
            return await this.getIssuanceConfiguration(tenantId);
        } catch (error) {
            if (!(error instanceof IssuanceConfigurationNotFound)) throw error;
            return store
                ? this.storeIssuanceConfiguration(tenantId, {})
                : (this.defaultIssuanceConfiguration(
                      tenantId,
                  ) as IssuanceConfig);
        }
    }

    /**
     * The issuance configuration of a tenant that has none stored yet: the
     * built-in authorization server and the defaults of every other field.
     */
    public defaultIssuanceConfiguration(
        tenantId: string,
    ): Partial<IssuanceConfig> {
        return {
            tenantId,
            authorizationServers: [
                {
                    type: "built-in",
                    id: DEFAULT_BUILT_IN_AUTHORIZATION_SERVER_ID,
                    enabled: true,
                },
            ],
        };
    }

    /**
     * The credential types an issuer registration certificate of the tenant
     * must list: the `vct` of each SD-JWT VC and the `docType` of each mDOC
     * credential configuration.
     */
    async registrationCertificateMaterial(
        tenantId: string,
    ): Promise<RegistrationCertificateMaterial> {
        return deriveRegistrationCertificateMaterial(
            await this.credentialConfigService.get(tenantId),
            this.configService.getOrThrow<string>("PUBLIC_URL"),
            tenantId,
        );
    }

    /**
     * Store the config. If it already exist, merge with existing values.
     * - Undefined values are ignored, preserving existing configuration.
     * - Null values explicitly clear/unset the field.
     * @param tenantId
     * @param value
     * @returns
     */
    async storeIssuanceConfiguration(
        tenantId: string,
        value: Partial<IssuanceDto>,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
        {
            checkCredentialConfigs = true,
            keepNamedAuthorizationServers = true,
        }: {
            /**
             * Refuse a configuration that contradicts an issuance policy a
             * credential configuration references, or that takes away the
             * wallet attestation one relies on (default). A configuration
             * import turns it off: its plan checks the configurations as the
             * import leaves them.
             */
            checkCredentialConfigs?: boolean;
            /**
             * Refuse to remove or rename an authorization server that a
             * credential configuration names (default). Imports turn it off: they may
             * change the credential configurations as well, and one left
             * naming a missing entry is not issued through it.
             */
            keepNamedAuthorizationServers?: boolean;
        } = {},
    ) {
        if (value.display) {
            value.display = await this.replaceUrl(value.display, tenantId);
        }

        // Fetch existing configuration (if any)
        let existingConfig: Partial<IssuanceConfig> = {};
        try {
            existingConfig = await this.getIssuanceConfiguration(tenantId);
        } catch {
            // No existing config, will create new
            existingConfig = this.defaultIssuanceConfiguration(tenantId);
        }

        // Filter out undefined values from the incoming config.
        // Null values are kept to allow explicitly clearing a field.
        const filteredValue = Object.fromEntries(
            Object.entries(value).filter(([, v]) => v !== undefined),
        );

        // The HTTP API does not validate `federation` against the schema.
        const federationProblem = unsupportedFederationOption(
            (filteredValue as Partial<IssuanceDto>).federation,
        );
        if (federationProblem) {
            throw new BadRequestException(federationProblem);
        }
        const entityId = (filteredValue as Partial<IssuanceDto>).federation
            ?.entityId;
        const entityIdProblem = entityId
            ? federationEntityIdProblem(entityId, {
                  allowHttp: this.outboundUrlPolicy.allowHttp(),
              })
            : undefined;
        if (entityIdProblem) {
            throw new BadRequestException(entityIdProblem);
        }
        // Only trust anchors this change adds are checked, so a stored
        // configuration whose trust anchors are not registered yet can still
        // be changed otherwise; they are not trusted until registered.
        const stored = new Set(
            existingConfig.federation?.trustAnchors?.map(
                (anchor) => anchor.entityId,
            ) ?? [],
        );
        const unregistered = await this.federationTrustAnchors.unregistered(
            tenantId,
            (
                (filteredValue as Partial<IssuanceDto>).federation
                    ?.trustAnchors ?? []
            )
                .map((anchor) => anchor.entityId)
                .filter((entityId) => !stored.has(entityId)),
        );
        if (unregistered.length > 0) {
            throw new BadRequestException(
                unregisteredTrustAnchorsMessage(unregistered),
            );
        }

        const hasIncomingAuthorizationServers =
            Object.prototype.hasOwnProperty.call(
                filteredValue,
                "authorizationServers",
            );
        const effectiveAuthorizationServers = hasIncomingAuthorizationServers
            ? (filteredValue as Partial<IssuanceDto>).authorizationServers
            : existingConfig.authorizationServers;

        if (!Array.isArray(effectiveAuthorizationServers)) {
            throw new BadRequestException(
                "At least one authorization server must be configured",
            );
        }

        const configuredAuthorizationServers =
            effectiveAuthorizationServers as Array<{
                id?: string;
                type?: string;
            }>;

        if (configuredAuthorizationServers.length < 1) {
            throw new BadRequestException(
                "At least one authorization server must be configured",
            );
        }

        const removedServer =
            configuredAuthorizationServers.find(usesRemovedChainedVp);
        if (removedServer) {
            throw new BadRequestException(
                `Authorization server '${removedServer.id}': ${REMOVED_CHAINED_VP_MESSAGE}`,
            );
        }

        const builtInCount = configuredAuthorizationServers.filter(
            (server) => server?.type === "built-in",
        ).length;
        if (builtInCount > 1) {
            throw new BadRequestException(
                "Only one built-in authorization server can be configured",
            );
        }

        const reservedIds = new Set(["built-in", "chained-as"]);
        const seenIds = new Set<string>();
        for (const server of configuredAuthorizationServers) {
            if (typeof server.id !== "string" || server.id.trim().length < 1) {
                throw new BadRequestException(
                    "Each authorization server must define a non-empty id",
                );
            }

            const normalizedId = server.id.trim();
            if (reservedIds.has(normalizedId)) {
                throw new BadRequestException(
                    `Authorization server id '${normalizedId}' is reserved`,
                );
            }

            if (seenIds.has(normalizedId)) {
                throw new BadRequestException(
                    `Authorization server id '${normalizedId}' is duplicated`,
                );
            }

            seenIds.add(normalizedId);
            server.id = normalizedId;
        }

        await this.assertAuthorizationServerKeyChains(
            tenantId,
            configuredAuthorizationServers,
            existingConfig.authorizationServers,
        );
        await this.assertSignedMetadataKeyChain(
            tenantId,
            (filteredValue as Partial<IssuanceDto>).signedMetadata,
            existingConfig.signedMetadata,
        );
        await this.assertAuthenticSourceKeyChains(
            tenantId,
            (filteredValue as Partial<IssuanceDto>).authenticSources,
            existingConfig.authenticSources,
        );
        // Only when this change sets authorizationServers, so other changes
        // are not refused for a reference the policy no longer grants; then
        // every server is checked, so a changed issuer is checked again.
        if (hasIncomingAuthorizationServers)
            await this.assertUpstreamSecretReferences(
                tenantId,
                configuredAuthorizationServers,
            );

        const before =
            "tenantId" in existingConfig
                ? this.sanitizeIssuanceConfigForLog(
                      existingConfig as IssuanceConfig,
                  )
                : undefined;

        if (checkCredentialConfigs) {
            await this.issuancePolicies.assertIssuanceConfigMeetsPolicies(
                tenantId,
                {
                    ...existingConfig,
                    ...filteredValue,
                } as PolicyIssuanceSettings,
            );
            await this.walletUnitSource.assertIssuanceConfigKeepsSource(
                tenantId,
                { ...existingConfig, ...filteredValue },
                existingConfig,
            );
        }
        if (keepNamedAuthorizationServers && hasIncomingAuthorizationServers) {
            const removed = removedAuthorizationServerIds(
                existingConfig.authorizationServers,
                configuredAuthorizationServers,
            );
            // Most saves remove nothing and need no lookup.
            const refusal =
                removed.length > 0
                    ? referencedAuthorizationServerRefusal(
                          removed,
                          await this.credentialConfigService.namingAuthorizationServers(
                              tenantId,
                              removed,
                          ),
                      )
                    : undefined;
            if (refusal) throw new BadRequestException(refusal);
        }

        const saved = await this.issuanceConfigRepo.save({
            ...existingConfig,
            ...filteredValue,
            tenantId,
        });

        if (actorToken) {
            const after = this.sanitizeIssuanceConfigForLog(saved);
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "issuance_config_updated",
                actor: resolveAuditActor(actorToken),
                // Compared before redaction, so a new upstream client secret
                // is listed.
                changedFields: getChangedFieldsForKeys(
                    existingConfig,
                    saved,
                    Object.keys(after) as (keyof IssuanceConfig)[],
                ),
                before,
                after,
                requestMeta,
            });
        }

        return saved;
    }

    /**
     * Refuses an upstream client secret that names a secret of the tenant
     * which this field may not use for the upstream issuer, or that is a
     * secret reference the secret policy does not let this server name for
     * it. A literal secret passes.
     */
    private async assertUpstreamSecretReferences(
        tenantId: string,
        servers: Array<{
            type?: string;
            upstream?: { issuer?: string; clientSecret?: SecretFieldValue };
        }>,
    ): Promise<void> {
        for (const [index, server] of servers.entries()) {
            const secret = server.upstream?.clientSecret;
            if (server.type !== "chained" || !secret) continue;
            await assertSecretFieldValueAllowed(
                this.secretValues,
                secret,
                upstreamClientSecretUse(
                    tenantId,
                    server.upstream?.issuer ?? "",
                ),
                `authorizationServers[${index}].upstream.clientSecret`,
            );
        }
    }

    /**
     * Refuses a `token.signingKeyId` that names no key chain with usage type
     * `authorizationServer`. Only values this change sets are checked, so a stored
     * configuration from before the check can still be changed otherwise;
     * its token requests fail until the value is fixed.
     */
    private async assertAuthorizationServerKeyChains(
        tenantId: string,
        servers: Array<{ id?: string; token?: { signingKeyId?: string } }>,
        storedServers: unknown,
    ): Promise<void> {
        const stored = new Map(
            (Array.isArray(storedServers) ? storedServers : []).map(
                (server) => [server?.id, server?.token?.signingKeyId],
            ),
        );
        const changed = servers.filter(
            (server) =>
                server.token?.signingKeyId &&
                stored.get(server.id) !== server.token.signingKeyId,
        );
        const refusals = await Promise.all(
            changed.map((server) =>
                this.keyChainService.authorizationServerKeyChainRefusal(
                    tenantId,
                    server.token!.signingKeyId!,
                ),
            ),
        );
        const index = refusals.findIndex(Boolean);
        if (index >= 0) {
            throw new BadRequestException(
                `Authorization server '${changed[index].id}': ${refusals[index]}`,
            );
        }
    }

    /**
     * Refuses a `signedMetadata.keyChainId` that names no access key chain
     * with a CA-issued certificate. Like `token.signingKeyId`, only a value
     * this change sets is checked; a stored one that stops qualifying fails
     * the signed metadata requests until it is fixed.
     */
    private async assertSignedMetadataKeyChain(
        tenantId: string,
        signedMetadata: SignedMetadataSettings | null | undefined,
        stored: SignedMetadataSettings | null | undefined,
    ): Promise<void> {
        const keyChainId = signedMetadata?.keyChainId;
        if (!keyChainId || keyChainId === stored?.keyChainId) return;
        const [keyChain] = await this.keyChainService.getEntities(tenantId, [
            keyChainId,
        ]);
        const refusal = signedMetadataKeyChainRefusal(keyChainId, keyChain);
        if (refusal) throw new BadRequestException(refusal);
    }

    /**
     * Refuses an `authenticSources[].keyChainId` that names no access key
     * chain. Like `token.signingKeyId`, only values this change sets are
     * checked; a stored one of another usage type signs no client assertion
     * until it is fixed.
     */
    private async assertAuthenticSourceKeyChains(
        tenantId: string,
        sources: AuthenticSourceConfig[] | null | undefined,
        stored: AuthenticSourceConfig[] | null | undefined,
    ): Promise<void> {
        const storedKeyChains = new Map(
            (stored ?? []).map((source) => [source.id, source.keyChainId]),
        );
        const changed = (sources ?? []).filter(
            (source) => storedKeyChains.get(source.id) !== source.keyChainId,
        );
        if (changed.length === 0) return;
        const keyChains = new Map(
            (
                await this.keyChainService.getEntities(
                    tenantId,
                    changed.map((source) => source.keyChainId),
                )
            ).map((keyChain) => [keyChain.id, keyChain]),
        );
        for (const { id, keyChainId } of changed) {
            const refusal = authenticSourceKeyChainRefusal(
                keyChainId,
                keyChains.get(keyChainId),
            );
            if (refusal) {
                throw new BadRequestException(
                    `Authentic source '${id}': ${refusal}`,
                );
            }
        }
    }

    private sanitizeIssuanceConfigForLog(
        config: IssuanceConfig,
    ): Record<string, unknown> {
        const sanitizeWalletProviderTrustLists = (
            value: TrustListRef[] | null | undefined,
        ) => {
            let walletProviderTrustListsRaw: ReturnType<
                typeof normalizeTrustListRefs
            >;
            try {
                walletProviderTrustListsRaw = normalizeTrustListRefs(value);
            } catch {
                walletProviderTrustListsRaw = [];
            }
            return walletProviderTrustListsRaw.map((ref) => ({
                url: ref.url,
                hasVerifierKey: !!ref.verifierKey,
                hasVerifierKeyPem: !!ref.verifierKeyPem,
                hasVerifierX509Der: !!ref.verifierX509Der,
            }));
        };

        const authorizationServers = config.authorizationServers?.map(
            (server) => {
                const { upstream } = server as typeof server & {
                    upstream?: { clientSecret?: SecretFieldValue };
                };
                return {
                    ...server,
                    // Upstream client secret of chained servers; the ID
                    // of a secret and a reference are no secrets.
                    ...(typeof upstream?.clientSecret === "string" &&
                        upstream.clientSecret &&
                        !this.secrets.isShown(upstream.clientSecret) && {
                            upstream: {
                                ...upstream,
                                clientSecret: "[REDACTED]",
                            },
                        }),
                    walletProviderTrustLists: sanitizeWalletProviderTrustLists(
                        (
                            server as typeof server & {
                                walletProviderTrustLists?: TrustListRef[];
                            }
                        ).walletProviderTrustLists,
                    ),
                };
            },
        );

        let walletProviderTrustListsRaw: ReturnType<
            typeof normalizeTrustListRefs
        >;
        try {
            walletProviderTrustListsRaw = normalizeTrustListRefs(
                config.walletProviderTrustLists,
            );
        } catch {
            walletProviderTrustListsRaw = [];
        }
        const walletProviderTrustLists = walletProviderTrustListsRaw.map(
            (ref) => ({
                url: ref.url,
                hasVerifierKey: !!ref.verifierKey,
                hasVerifierKeyPem: !!ref.verifierKeyPem,
                hasVerifierX509Der: !!ref.verifierX509Der,
            }),
        );

        const registrationCertificate = config.registrationCertificate
            ? {
                  ...config.registrationCertificate,
                  jwt: config.registrationCertificate.jwt
                      ? "[REDACTED]"
                      : undefined,
              }
            : config.registrationCertificate;

        return {
            display: config.display,
            batchSize: config.batchSize,
            dPopRequired: config.dPopRequired,
            walletAttestationRequired: config.walletAttestationRequired,
            walletProviderTrustLists,
            walletAttestationStatusCheckMode:
                config.walletAttestationStatusCheckMode,
            authorizationServers,
            federation: config.federation,
            registrationCertificate,
            notificationEndpointEnabled: config.notificationEndpointEnabled,
            credentialResponseEncryption: config.credentialResponseEncryption,
            credentialRequestEncryption: config.credentialRequestEncryption,
            txCodeMaxAttempts: config.txCodeMaxAttempts,
            offerLifetimeSeconds: config.offerLifetimeSeconds,
            signedMetadata: config.signedMetadata,
        };
    }
}
