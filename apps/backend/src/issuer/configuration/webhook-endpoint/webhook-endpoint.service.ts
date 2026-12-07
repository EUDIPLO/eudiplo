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
import type { WebhookEndpointData } from "./domain/webhook-endpoint-data.js";
import { CreateWebhookEndpointDto } from "./dto/create-webhook-endpoint.dto.js";
import {
    WEBHOOK_ENDPOINT_REPOSITORY,
    type WebhookEndpointRepository,
} from "./ports/webhook-endpoint.repository.js";
import type {
    CreateWebhookEndpoint,
    UpdateWebhookEndpoint,
} from "./schemas/webhook-endpoint.schema.js";

@Injectable()
export class WebhookEndpointService {
    constructor(
        @Inject(WEBHOOK_ENDPOINT_REPOSITORY)
        private readonly repo: WebhookEndpointRepository,
        private readonly configImportService: ConfigImportService,
        private readonly configImportOrchestrator: ConfigImportOrchestratorService,
        private readonly tenantActionLogService: AuditLogService,
        private readonly outboundUrlPolicyService: OutboundUrlPolicyService,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
        @Inject(SECRET_FIELD_VALUES)
        private readonly secretValues: SecretFieldValues,
        @Inject(SECRET_USAGE)
        secretUsage: SecretUsage,
    ) {
        secretUsage.register(async (tenantId, secretId) =>
            entriesNaming(
                "WebhookEndpoint",
                await this.repo.listForTenant(tenantId),
                secretId,
            ),
        );
        secretUsage.registerFields(async (tenantId) =>
            entriesWithKeys(
                "WebhookEndpoint",
                await this.repo.listForTenant(tenantId),
            ),
        );
        this.configImportOrchestrator.register(
            "webhook-endpoints",
            ImportPhase.CORE,
            (tenantId) => this.importForTenant(tenantId),
        );
    }

    private async importForTenant(tenantId: string) {
        await this.configImportService.importConfigsForTenant<CreateWebhookEndpointDto>(
            tenantId,
            {
                subfolder: "webhook-endpoints",
                fileExtension: ".json",
                validationSchema: CreateWebhookEndpointDto,
                resourceType: "webhook endpoint",
                checkExists: (tid, data) =>
                    this.getById(tid, data.id)
                        .then(() => true)
                        .catch(() => false),
                deleteExisting: async (tid, data) => {
                    // Reject before deleting, so a file naming a refused
                    // secret reference does not remove the stored entry.
                    await assertStoredWebhookSecret(
                        this.secretValues,
                        "WebhookEndpoint",
                        tid,
                        data,
                    );
                    await this.repo.deleteForTenant(tid, data.id);
                },
                loadData: (filePath, tenantId) =>
                    loadConfigDto(filePath, CreateWebhookEndpointDto, (value) =>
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
            throw new NotFoundException(`Webhook endpoint '${id}' not found`);
        }
        return entity;
    }

    async create(
        tenantId: string,
        dto: CreateWebhookEndpoint,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        // Checked before the outbound URL check for a clear answer; the
        // insert below decides between concurrent creates.
        if (await this.repo.existsForTenant(tenantId, dto.id)) {
            throw new ResourceIdTaken("Webhook endpoint", dto.id);
        }
        await this.outboundUrlPolicyService.assertSafeUrl(dto.url);
        await assertStoredWebhookSecret(
            this.secretValues,
            "WebhookEndpoint",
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
                actionType: "webhook_endpoint_created",
                actor: resolveAuditActor(actorToken),
                changedFields: getChangedFields(
                    undefined,
                    this.sanitizeWebhookEndpointForLog(saved),
                ),
                after: this.sanitizeWebhookEndpointForLog(saved),
                requestMeta,
            });
        }

        return saved;
    }

    async update(
        tenantId: string,
        id: string,
        dto: UpdateWebhookEndpoint,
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
            "WebhookEndpoint",
            tenantId,
            next,
        );

        const saved = await this.repo.save(next);

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "webhook_endpoint_updated",
                actor: resolveAuditActor(actorToken),
                changedFields: changedEndpointFields(existing, saved),
                before: this.sanitizeWebhookEndpointForLog(existing),
                after: this.sanitizeWebhookEndpointForLog(saved),
                requestMeta,
            });
        }

        return saved;
    }

    async delete(
        tenantId: string,
        id: string,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        const existing = await this.getById(tenantId, id);
        const result = await this.repo.deleteForTenant(tenantId, id);

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "webhook_endpoint_deleted",
                actor: resolveAuditActor(actorToken),
                before: this.sanitizeWebhookEndpointForLog(existing),
                requestMeta,
            });
        }

        return result;
    }

    private sanitizeWebhookEndpointForLog(
        endpoint: WebhookEndpointData,
    ): Record<string, unknown> {
        return {
            id: endpoint.id,
            name: endpoint.name,
            url: endpoint.url,
            description: endpoint.description,
            auth: redactWebhookAuth(endpoint.auth, (value) =>
                this.secrets.isShown(value),
            ),
            events: endpoint.events ?? null,
        };
    }
}
