import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../../audit-log/audit-log.service.js";
import {
    getChangedFields,
    resolveAuditActor,
} from "../../../audit-log/audit-log-context.util.js";
import { soleSideManagedBy } from "../../../auth/roles/shared-resource-access.js";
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
import type { ConfigurationSide } from "../../../shared/domain/configuration-side.js";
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
import { WebhookEndpointReferences } from "./application/webhook-endpoint-references.js";
import { WebhookEndpointSides } from "./application/webhook-endpoint-sides.js";
import type { WebhookEndpointData } from "./domain/webhook-endpoint-data.js";
import { WebhookEndpointInUseError } from "./domain/webhook-endpoint-reference.js";
import { CreateWebhookEndpointDto } from "./dto/create-webhook-endpoint.dto.js";
import {
    WEBHOOK_ENDPOINT_REPOSITORY,
    type WebhookEndpointRepository,
} from "./ports/webhook-endpoint.repository.js";
import {
    WEBHOOK_ENDPOINT_OFFER_USE,
    type WebhookEndpointOfferUse,
} from "./ports/webhook-endpoint-offer-use.js";
import type {
    CreateWebhookEndpoint,
    UpdateWebhookEndpoint,
} from "./schemas/webhook-endpoint.schema.js";
import { recordSideOfChange } from "./webhook-endpoint-access.js";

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
        private readonly sides: WebhookEndpointSides,
        @Inject(WEBHOOK_ENDPOINT_OFFER_USE)
        private readonly offerUse: WebhookEndpointOfferUse,
        private readonly references: WebhookEndpointReferences,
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
        // A file replaces its stored endpoint, which is deleted and created
        // again; the sides recorded on it are kept.
        const recorded = new Map<string, ConfigurationSide[]>();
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
                    const stored = await this.repo.findForTenant(tid, data.id);
                    recorded.set(data.id, stored?.sides ?? []);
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
                    await this.insert(tid, dto, recorded.get(dto.id) ?? []);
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

    /**
     * Creates an endpoint. One created by a caller that manages only one
     * side is recorded for that side, so that the other cannot point it
     * elsewhere before a configuration or an offer names it. The roles of
     * a caller that manages both sides do not say which side it is for;
     * neither does an import. Such an endpoint has no side until an offer
     * names it.
     */
    create(
        tenantId: string,
        dto: CreateWebhookEndpoint,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ) {
        const side = soleSideManagedBy(actorToken?.roles);
        return this.insert(
            tenantId,
            dto,
            side ? [side] : [],
            actorToken,
            requestMeta,
        );
    }

    private async insert(
        tenantId: string,
        dto: CreateWebhookEndpoint,
        sides: ConfigurationSide[],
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

        // An ID that credential offers named stays with issuance, also for
        // the endpoint created under it again.
        const offered = await this.offerUse.isMarked(tenantId, dto.id);
        const saved = await this.repo.create({
            ...dto,
            tenantId,
            sides:
                offered && !sides.includes("issuance")
                    ? [...sides, "issuance"]
                    : sides,
        });

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "webhook_endpoint_created",
                actor: resolveAuditActor(actorToken),
                changedFields: getChangedFields(
                    undefined,
                    this.withSidesForLog(saved),
                ),
                after: this.withSidesForLog(saved),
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

        // Last before the change: a refused change records no side, and
        // neither does a request that changes nothing.
        if (actorToken && changedEndpointFields(existing, next).length > 0)
            await recordSideOfChange(
                this.sides,
                tenantId,
                id,
                actorToken,
                requestMeta,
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

    /**
     * @param options.checkReferences Refuse while presentation or credential
     *   configs name the endpoint (default); offers, sessions and events never
     *   do. A configuration import turns it off: its plan checks the
     *   configurations that survive the import.
     * @throws WebhookEndpointInUseError naming those configurations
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
            // Not atomic: a configuration saved between this lookup and the
            // delete can still name the endpoint. Accepted for administrative
            // CRUD; its events are then not delivered.
            const references = await this.references.configurationsNaming(
                tenantId,
                id,
            );
            if (references.length > 0) {
                throw new WebhookEndpointInUseError(id, references);
            }
        }
        const result = await this.repo.deleteForTenant(tenantId, id);

        if (actorToken) {
            await this.tenantActionLogService.record({
                tenantId,
                actionType: "webhook_endpoint_deleted",
                actor: resolveAuditActor(actorToken),
                before: this.withSidesForLog(existing),
                requestMeta,
            });
        }

        return result;
    }

    /**
     * The endpoint with its recorded sides, for the entries of a creation
     * and a deletion. A side that a change records has an entry of its own.
     */
    private withSidesForLog(
        endpoint: WebhookEndpointData,
    ): Record<string, unknown> {
        return {
            ...this.sanitizeWebhookEndpointForLog(endpoint),
            sides: endpoint.sides ?? [],
        };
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
