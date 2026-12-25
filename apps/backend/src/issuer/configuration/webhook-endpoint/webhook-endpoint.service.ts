import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../../audit-log/audit-log.service.js";
import {
    getChangedFields,
    resolveAuditActor,
} from "../../../audit-log/audit-log-context.util.js";
import {
    assertManagesSides,
    type ConfigurationSide,
    soleSideManagedBy,
} from "../../../auth/domain/configuration-side.js";
import { throwUsedByOtherSide } from "../../../auth/roles/used-by-other-side.exception.js";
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
import { WebhookEndpointSides } from "./application/webhook-endpoint-sides.js";
import { WebhookEndpointUsers } from "./application/webhook-endpoint-users.js";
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
        private readonly users: WebhookEndpointUsers,
        private readonly sides: WebhookEndpointSides,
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
     * Refuses a change of the endpoint by a caller that does not manage
     * every side using it: the endpoint receives what those sides send,
     * presented and issued credentials included, so whoever changes its
     * address, its authentication or its signing secret, deletes it or
     * sends its events again decides who gets them. A side uses the
     * endpoint when it is recorded on it (`sides`), or when one of its
     * configurations, sessions or undelivered events names it.
     *
     * @param roles the effective roles of the caller
     * @throws NotFoundException when the tenant has no such endpoint
     * @throws UsedByOtherSideException
     */
    async assertManagedBy(
        tenantId: string,
        id: string,
        roles: readonly string[] | undefined,
    ): Promise<void> {
        const endpoint = await this.getById(tenantId, id);
        await this.assertManagesUsers(tenantId, id, roles, endpoint.sides);
    }

    /**
     * {@link assertManagedBy} for a change that decides where the events
     * of the endpoint go or how its receiver checks them: a caller that
     * manages one side alone also records that side on an endpoint without
     * one ({@link recordSideOfChange}). Sending its events again
     * (a resume) changes nothing about it and records none.
     *
     * @param token the caller
     * @throws NotFoundException when the tenant has no such endpoint
     * @throws UsedByOtherSideException
     */
    async authorizeChange(
        tenantId: string,
        id: string,
        token: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ): Promise<void> {
        await this.assertManagedBy(tenantId, id, token.roles);
        await this.recordSideOfChange(tenantId, id, token, requestMeta);
    }

    /**
     * Records the side of a caller that manages one side alone on the
     * endpoint it changes, as creating it does. An endpoint without a
     * recorded side that nothing stored names is open to both manage
     * roles, also when the refresh tokens of the issuance side still name
     * it. Whoever points it elsewhere takes it for their side: the other
     * side then no longer sends to it, instead of sending to an address
     * it did not choose. A caller that manages both sides records none.
     *
     * @throws UsedByOtherSideException when the other side was recorded
     * since the caller was checked
     */
    private async recordSideOfChange(
        tenantId: string,
        id: string,
        token: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ): Promise<void> {
        const side = soleSideManagedBy(token.roles);
        if (!side) return;
        try {
            await this.sides.claim(
                tenantId,
                id,
                side,
                {
                    roles: token.roles,
                    actor: resolveAuditActor(token),
                    requestId: requestMeta?.requestId,
                },
                "changing it",
            );
        } catch (error) {
            throwUsedByOtherSide(error);
        }
    }

    /**
     * The check of {@link assertManagedBy} for an ID alone. A configuration,
     * a session or an event can name an endpoint the tenant does not have,
     * after its delete or before its import: whoever creates it under that
     * ID receives what they send.
     *
     * @param recorded the sides recorded on the endpoint, when it exists
     * @throws UsedByOtherSideException
     */
    private async assertManagesUsers(
        tenantId: string,
        id: string,
        roles: readonly string[] | undefined,
        recorded: readonly ConfigurationSide[] = [],
    ): Promise<void> {
        const sides = [
            ...recorded,
            ...(await this.users.sidesUsing(tenantId, id)),
        ];
        try {
            assertManagesSides(
                `Webhook endpoint ${JSON.stringify(id)}`,
                roles ?? [],
                sides,
            );
        } catch (error) {
            throwUsedByOtherSide(error);
        }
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
        // Last before the insert, after the outbound URL check: that one
        // resolves a host name of the caller and can take long, and a
        // session that names the ID in the meantime must still count.
        if (actorToken)
            await this.assertManagesUsers(tenantId, dto.id, actorToken.roles);

        const saved = await this.repo.create({
            ...dto,
            tenantId,
            sides,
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
        if (actorToken)
            await this.assertManagesUsers(
                tenantId,
                id,
                actorToken.roles,
                existing.sides,
            );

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

        if (actorToken) {
            // Checked again, last before the change: the outbound URL check
            // resolves a host name of the caller and can take long, and a
            // side that names or records the endpoint in the meantime must
            // still count. A refused change records no side, and neither
            // does a request that changes nothing.
            await this.assertManagedBy(tenantId, id, actorToken.roles);
            if (changedEndpointFields(existing, next).length > 0)
                await this.recordSideOfChange(
                    tenantId,
                    id,
                    actorToken,
                    requestMeta,
                );
        }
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
        if (actorToken)
            await this.assertManagesUsers(
                tenantId,
                id,
                actorToken.roles,
                existing.sides,
            );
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
            sides: endpoint.sides ?? [],
        };
    }
}
