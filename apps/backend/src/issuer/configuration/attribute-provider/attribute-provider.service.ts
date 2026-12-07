import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../../audit-log/audit-log.service.js";
import {
    getChangedFields,
    resolveAuditActor,
} from "../../../audit-log/audit-log-context.util.js";
import { TokenPayload } from "../../../auth/token.decorator.js";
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
    SECRET_FIELD_VALUES,
    type SecretFieldValues,
} from "../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import {
    SECRET_USAGE,
    type SecretUsage,
} from "../../../platform/secrets/tenant-secrets/application/secret-usage.js";
import { ResourceIdTaken } from "../../../shared/domain/conflict-error.js";
import { loadConfigDto } from "../../../shared/utils/config-file-loader.util.js";
import {
    changedEndpointFields,
    entriesNaming,
    entriesWithKeys,
    redactWebhookAuth,
} from "../../../webhook/domain/webhook-configuration.js";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";
import { assertStoredWebhookSecret } from "../../../webhook/stored-webhook-secret.js";
import { AttributeProviderReferences } from "./application/attribute-provider-references.js";
import type { AttributeProviderData } from "./domain/attribute-provider-data.js";
import { AttributeProviderInUseError } from "./domain/attribute-provider-reference.js";
import { CreateAttributeProviderDto } from "./dto/create-attribute-provider.dto.js";
import {
    ATTRIBUTE_PROVIDER_REPOSITORY,
    type AttributeProviderRepository,
} from "./ports/attribute-provider.repository.js";
import type {
    CreateAttributeProvider,
    UpdateAttributeProvider,
} from "./schemas/attribute-provider.schema.js";

@Injectable()
export class AttributeProviderService {
    constructor(
        @Inject(ATTRIBUTE_PROVIDER_REPOSITORY)
        private readonly repo: AttributeProviderRepository,
        private readonly configImportService: ConfigImportService,
        private readonly configImportOrchestrator: ConfigImportOrchestratorService,
        private readonly tenantActionLogService: AuditLogService,
        private readonly outboundUrlPolicyService: OutboundUrlPolicyService,
        private readonly references: AttributeProviderReferences,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
        @Inject(SECRET_FIELD_VALUES)
        private readonly secretValues: SecretFieldValues,
        @Inject(SECRET_USAGE)
        secretUsage: SecretUsage,
    ) {
        secretUsage.register(async (tenantId, secretId) =>
            entriesNaming(
                "AttributeProvider",
                await this.repo.listForTenant(tenantId),
                secretId,
            ),
        );
        secretUsage.registerFields(async (tenantId) =>
            entriesWithKeys(
                "AttributeProvider",
                await this.repo.listForTenant(tenantId),
            ),
        );
        this.configImportOrchestrator.register(
            "attribute-providers",
            ImportPhase.CORE,
            (tenantId) => this.importForTenant(tenantId),
        );
    }

    private async importForTenant(tenantId: string) {
        await this.configImportService.importConfigsForTenant<CreateAttributeProviderDto>(
            tenantId,
            {
                subfolder: "attribute-providers",
                fileExtension: ".json",
                validationSchema: CreateAttributeProviderDto,
                resourceType: "attribute provider",
                checkExists: (tid, data) =>
                    this.getById(tid, data.id)
                        .then(() => true)
                        .catch(() => false),
                deleteExisting: async (tid, data) => {
                    // Reject before deleting, so a file naming a refused
                    // secret reference does not remove the stored entry.
                    await assertStoredWebhookSecret(
                        this.secretValues,
                        "AttributeProvider",
                        tid,
                        data,
                    );
                    await this.repo.deleteForTenant(tid, data.id);
                },
                loadData: (filePath, tenantId) =>
                    loadConfigDto(
                        filePath,
                        CreateAttributeProviderDto,
                        (value) =>
                            this.configImportService.replacePlaceholders(
                                value,
                                "tenant",
                                "resolve",
                                tenantId,
                            ),
                    ),
                processItem: async (tid, dto) => {
                    await this.create(tid, dto);
                },
            },
        );
    }

    getAll(tenantId: string) {
        return this.repo.listForTenant(tenantId);
    }

    async getById(tenantId: string, id: string) {
        const entity = await this.repo.findForTenant(tenantId, id);
        if (!entity) {
            throw new NotFoundException(`Attribute provider '${id}' not found`);
        }
        return entity;
    }

    async create(
        tenantId: string,
        dto: CreateAttributeProvider,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        // Checked before the outbound URL check for a clear answer; the
        // insert below decides between concurrent creates.
        if (await this.repo.existsForTenant(tenantId, dto.id)) {
            throw new ResourceIdTaken("Attribute provider", dto.id);
        }
        await this.outboundUrlPolicyService.assertSafeUrl(dto.url);
        await assertStoredWebhookSecret(
            this.secretValues,
            "AttributeProvider",
            tenantId,
            dto,
        );

        const saved = await this.repo.create({
            ...dto,
            tenantId,
        });

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "attribute_provider_created",
                actor: resolveAuditActor(actorToken),
                changedFields: getChangedFields(
                    undefined,
                    this.sanitizeAttributeProviderForLog(saved),
                ),
                after: this.sanitizeAttributeProviderForLog(saved),
                requestMeta,
            });
        }

        return saved;
    }

    async update(
        tenantId: string,
        id: string,
        dto: UpdateAttributeProvider,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        const existing = await this.getById(tenantId, id);

        if (dto.url) {
            await this.outboundUrlPolicyService.assertSafeUrl(dto.url);
        }

        const next = { ...existing, ...dto, id, tenantId };
        // Also when only the URL changes: a reference may be bound to it.
        await assertStoredWebhookSecret(
            this.secretValues,
            "AttributeProvider",
            tenantId,
            next,
        );

        const saved = await this.repo.save(next);

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "attribute_provider_updated",
                actor: resolveAuditActor(actorToken),
                changedFields: changedEndpointFields(existing, saved),
                before: this.sanitizeAttributeProviderForLog(existing),
                after: this.sanitizeAttributeProviderForLog(saved),
                requestMeta,
            });
        }

        return saved;
    }

    /**
     * @param options.checkReferences Refuse while credential configs name the
     *   provider (default). A configuration import turns it off: it deletes
     *   left-out credential configs before their providers.
     * @throws AttributeProviderInUseError naming those credential configs
     */
    async delete(
        tenantId: string,
        id: string,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
        { checkReferences = true }: { checkReferences?: boolean } = {},
    ) {
        const existing = await this.getById(tenantId, id);
        if (checkReferences) {
            // Not atomic: a credential config saved between this lookup and
            // the delete can still name the provider. Accepted for
            // administrative CRUD; issuance then fails to fetch attributes.
            const references = await this.references.find(tenantId, id);
            if (references.length > 0) {
                throw new AttributeProviderInUseError(id, references);
            }
        }
        const result = await this.repo.deleteForTenant(tenantId, id);

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "attribute_provider_deleted",
                actor: resolveAuditActor(actorToken),
                before: this.sanitizeAttributeProviderForLog(existing),
                requestMeta,
            });
        }

        return result;
    }

    private sanitizeAttributeProviderForLog(
        provider: AttributeProviderData,
    ): Record<string, unknown> {
        return {
            id: provider.id,
            name: provider.name,
            description: provider.description,
            url: provider.url,
            auth: redactWebhookAuth(provider.auth, (value) =>
                this.secrets.isShown(value),
            ),
        };
    }
}
