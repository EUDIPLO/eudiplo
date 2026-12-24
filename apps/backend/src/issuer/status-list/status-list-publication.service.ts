import { randomUUID } from "node:crypto";
import {
    ConflictException,
    ForbiddenException,
    Inject,
    Injectable,
    Logger,
} from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Not, Repository } from "typeorm";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../audit-log/audit-log.service.js";
import { resolveAuditActor } from "../../audit-log/audit-log-context.util.js";
import { effectiveRoles, Role } from "../../auth/roles/role.enum.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import type { StatusListPublication } from "../../auth/tenant/schemas/status-list-publication.schema.js";
import {
    assertStatusListPublicationTarget,
    redactStatusListPublication,
    restoreStatusListPublicationSecret,
    statusListKeyPrefix,
    statusListPublicationFingerprint,
    statusListPublicationSecretRef,
    statusListPublicationSecretUse,
} from "../../auth/tenant/status-list-publication-target.js";
import type { TokenPayload } from "../../auth/token.decorator.js";
import { digestOf } from "../../event-register/domain/digest.js";
import { configuredReason } from "../../event-register/domain/event-reasons.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
} from "../../event-register/ports/event-recorder.js";
import {
    SECRET_REFERENCES,
    type SecretReferences,
} from "../../platform/secrets/application/secret-references.js";
import {
    SECRET_FIELD_VALUES,
    type SecretFieldValues,
} from "../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import {
    SECRET_USAGE,
    type SecretUsage,
} from "../../platform/secrets/tenant-secrets/application/secret-usage.js";
import type { SecretUser } from "../../platform/secrets/tenant-secrets/domain/secret-user.js";
import { OutboundUrlPolicyService } from "../../webhook/outbound-url-policy.service.js";
import {
    externalStatusListUris,
    isPublishableListId,
    publicationFailureReason,
    publicationRetryAt,
    publishedTokenCacheControl,
    publishedTokensDue,
    STATUS_LIST_MEDIA_TYPES,
    statusListObjectKey,
} from "./domain/status-list-publication.js";
import { StatusListEntity } from "./entities/status-list.entity.js";
import {
    STATUS_LIST_PUBLISHERS,
    type StatusListObject,
    type StatusListPublisher,
} from "./ports/status-list-publisher.js";
import {
    STATUS_LIST_TOKENS_SIGNED,
    StatusListService,
    type StatusListTokensSigned,
} from "./status-list.service.js";
import { StatusListConfigService } from "./status-list-config.service.js";

/** How long one worker holds a push; longer than a push can take. */
const LEASE_MS = 2 * 60_000;

/** Tenants whose pending lists one sweep pushes at the same time. */
const TENANTS_IN_PARALLEL = 8;

/** Pushes in a row while the tokens keep changing during the push. */
const MAX_PUSH_ROUNDS = 3;

/** What one call of {@link StatusListPublicationService.publishList} did. */
export type PublishOutcome = "published" | "failed" | "skipped";

/** Columns a push state change writes without touching the list's version. */
const KEEP_VERSION = { version: () => "version" } as const;

const AUDIT_ACTOR = {
    type: "system",
    display: "Status list publication",
} as const;

/**
 * Pushes the signed tokens of a tenant's status lists to the tenant's
 * publication target, and manages that target.
 *
 * Tokens stay in the database, which is the source of every push: a push
 * always sends the newest tokens, and a failed push is retried with
 * backoff until one succeeds. Lists of a tenant with a target are signed
 * again once half their time to live is over, since nobody fetches them
 * from EUDIPLO, which would sign them on demand.
 */
@Injectable()
export class StatusListPublicationService {
    private readonly logger = new Logger(StatusListPublicationService.name);
    private readonly publishers: ReadonlyMap<string, StatusListPublisher>;

    constructor(
        @InjectRepository(TenantEntity)
        private readonly tenants: Repository<TenantEntity>,
        @InjectRepository(StatusListEntity)
        private readonly lists: Repository<StatusListEntity>,
        private readonly statusLists: StatusListService,
        private readonly statusListConfig: StatusListConfigService,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
        private readonly outbound: OutboundUrlPolicyService,
        @Inject(STATUS_LIST_PUBLISHERS)
        publishers: readonly StatusListPublisher[],
        private readonly auditLog: AuditLogService,
        @Inject(EVENT_RECORDER)
        private readonly events: EventRecorder,
        @Inject(SECRET_FIELD_VALUES)
        private readonly secretValues: SecretFieldValues,
        @Inject(SECRET_USAGE)
        secretUsage: SecretUsage,
    ) {
        this.publishers = new Map(publishers.map((p) => [p.type, p]));
        secretUsage.register((tenantId, secretId) =>
            this.targetNaming(tenantId, secretId),
        );
        statusLists.registerFirstPush((tenantId, listId) =>
            this.firstPush(tenantId, listId),
        );
    }

    /** The tenant's target, when its secret is the secret, for its `usedBy`. */
    private async targetNaming(
        tenantId: string,
        secretId: string,
    ): Promise<SecretUser[]> {
        const target = await this.storedTarget(tenantId);
        return statusListPublicationSecretRef(target) === secretId
            ? [
                  {
                      kind: "Tenant",
                      id: tenantId,
                      description: "the status list publication target",
                  },
              ]
            : [];
    }

    /** The tenant's target with a literal secret redacted, or null. */
    async getTarget(tenantId: string): Promise<StatusListPublication | null> {
        const target = await this.storedTarget(tenantId);
        return target ? this.redact(target) : null;
    }

    /**
     * Store the tenant's target. A `<redacted>` secret keeps the stored one
     * while endpoint and bucket stay the same. Every list is pushed again
     * when the target writes somewhere else, and lists waiting for a retry
     * are tried again right away.
     */
    async setTarget(
        tenantId: string,
        input: StatusListPublication,
        actorToken: TokenPayload,
        requestMeta: AuditLogRequestMeta,
    ): Promise<StatusListPublication> {
        const stored = await this.storedTarget(tenantId);
        const target = restoreStatusListPublicationSecret(input, stored);
        // The URL every new credential's status refers to: whoever sets it
        // decides which server answers for the status of those credentials.
        const isTenantAdmin = effectiveRoles(actorToken.roles ?? []).includes(
            Role.TenantAdmin,
        );
        if (!isTenantAdmin && target.publicBaseUrl !== stored?.publicBaseUrl) {
            throw new ForbiddenException(
                "Setting or changing publicBaseUrl needs the tenant:admin role",
            );
        }
        // While lists are served from the target, its endpoint and bucket
        // are where verifiers' tokens come from.
        if (
            !isTenantAdmin &&
            stored &&
            (target.endpoint !== stored.endpoint ||
                target.bucket !== stored.bucket) &&
            (await this.lists.countBy({ tenantId, uri: Not(IsNull()) })) > 0
        ) {
            throw new ForbiddenException(
                "Changing the endpoint or bucket while status lists are served from the target needs the tenant:admin role",
            );
        }
        await this.assertImportedTarget(tenantId, target);
        await this.tenants.update(
            { id: tenantId },
            { statusListPublication: target },
        );
        await this.lists.update(
            { tenantId },
            { publicationRetryAt: null, ...KEEP_VERSION },
        );
        {
            await this.auditLog.record({
                tenantId,
                actionType: "status_list_publication_updated",
                actor: resolveAuditActor(actorToken),
                before: stored ? this.redact(stored) : undefined,
                after: this.redact(target),
                requestMeta,
            });
        }
        this.publishTenantSoon(tenantId);
        return this.redact(target);
    }

    /**
     * Remove the tenant's target. Refused while a list's URI points to it:
     * credentials of those lists reference the target, so its tokens would
     * expire there.
     *
     * @throws ConflictException while lists are served from the target
     */
    async removeTarget(
        tenantId: string,
        actorToken: TokenPayload,
        requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        const stored = await this.storedTarget(tenantId);
        if (!stored) return;
        const served = await this.lists.countBy({
            tenantId,
            uri: Not(IsNull()),
        });
        if (served > 0) {
            throw new ConflictException(
                `${served === 1 ? "1 status list is" : `${served} status lists are`} served from the publication target: credentials reference its URLs. Keep a target that writes to the same place, or delete those lists once their credentials have expired.`,
            );
        }
        await this.tenants.update(
            { id: tenantId },
            { statusListPublication: null },
        );
        // Nothing is pushed any more: the lists' push state would only
        // describe a target that is gone.
        await this.lists.update(
            { tenantId },
            {
                publicationPending: true,
                publishedTarget: null,
                publishedAt: null,
                publicationAttempts: 0,
                publicationRetryAt: null,
                publicationError: null,
                ...KEEP_VERSION,
            },
        );
        {
            await this.auditLog.record({
                tenantId,
                actionType: "status_list_publication_removed",
                actor: resolveAuditActor(actorToken),
                before: this.redact(stored),
                requestMeta,
            });
        }
    }

    /**
     * Checks a target before any path stores it: the endpoint against the
     * outbound URL policy, a secret reference against the secret policy, a
     * named secret of the tenant against its `uses` and `destinations`, and
     * that every list served from the target keeps its URI.
     *
     * @param options.later secrets stored after the target, as by a bundle
     * that brings both (assertStatusListPublicationTarget)
     * @throws BadRequestException naming the field
     * @throws ConflictException when a served list would lose its URI
     */
    async assertImportedTarget(
        tenantId: string,
        target: StatusListPublication,
        path?: string,
        options: { later?: (secretId: string) => boolean } = {},
    ): Promise<void> {
        await assertStatusListPublicationTarget(
            this.secretValues,
            this.outbound,
            tenantId,
            target,
            path,
            options,
        );
        const stranded = await this.strandedLists(tenantId, target);
        if (stranded.length > 0) {
            throw new ConflictException(
                `${stranded.length === 1 ? "1 status list is" : `${stranded.length} status lists are`} served from the publication target at URIs this target would not write (for example ${stranded[0]}): credentials reference them. Keep publicBaseUrl and prefix as they are.`,
            );
        }
    }

    /** URIs of served lists whose objects `target` would not write. */
    private async strandedLists(
        tenantId: string,
        target: StatusListPublication,
    ): Promise<string[]> {
        const served = await this.lists.find({
            select: { id: true, uri: true },
            where: { tenantId, uri: Not(IsNull()) },
        });
        return served
            .filter((list) => list.uri !== this.expectedUri(target, list.id))
            .map((list) => list.uri!);
    }

    /** The JWT URI of a list served from `target`. */
    private expectedUri(
        target: StatusListPublication,
        listId: string,
    ): string | undefined {
        return target.publicBaseUrl
            ? externalStatusListUris(
                  target.publicBaseUrl,
                  statusListKeyPrefix(target),
                  listId,
              ).uri
            : undefined;
    }

    @OnEvent(STATUS_LIST_TOKENS_SIGNED, { async: true })
    async onTokensSigned(event: StatusListTokensSigned): Promise<void> {
        try {
            await this.publishList(event.tenantId, event.listId);
        } catch (error) {
            this.logger.error(
                `[${event.tenantId}] Could not push status list ${event.listId}: ${publicationFailureReason(error)}`,
            );
        }
    }

    /**
     * Whether a new list's first tokens reached the target. Another worker
     * may hold the push (the sweep, another instance): then its outcome
     * decides, which this waits for.
     */
    async firstPush(tenantId: string, listId: string): Promise<boolean> {
        const deadline = Date.now() + LEASE_MS;
        while (Date.now() < deadline) {
            if (!(await this.storedTarget(tenantId))) return false;
            const outcome = await this.publishList(tenantId, listId);
            if (outcome !== "skipped") return outcome === "published";
            // Wait for the worker that holds the push, then take its outcome.
            while (Date.now() < deadline) {
                const state = await this.lists.findOne({
                    select: {
                        id: true,
                        publicationPending: true,
                        publicationAttempts: true,
                        publicationLease: true,
                    },
                    where: { id: listId, tenantId },
                });
                if (!state) return false;
                if (!state.publicationLease) {
                    if (!state.publicationPending) return true;
                    if (state.publicationAttempts > 0) return false;
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, 500));
            }
        }
        return false;
    }

    /**
     * One pass over every tenant with a target: sign again the tokens of
     * lists whose time to live is half over, and push every list whose
     * current tokens are not at the target yet and that waits for no retry.
     */
    async sweep(now = new Date()): Promise<void> {
        const tenants = await this.tenants.find({
            select: { id: true, statusListPublication: true },
            where: { statusListPublication: Not(IsNull()) },
        });
        // Renewals first, for every tenant: a slow target of one tenant
        // must not keep another tenant's published tokens from renewal.
        for (const tenant of tenants) {
            await this.guarded(tenant.id, () => this.renewDue(tenant.id, now));
        }
        // Pushes per tenant, several tenants at a time.
        for (
            let start = 0;
            start < tenants.length;
            start += TENANTS_IN_PARALLEL
        ) {
            await Promise.all(
                tenants
                    .slice(start, start + TENANTS_IN_PARALLEL)
                    .map((tenant) =>
                        this.guarded(tenant.id, () =>
                            this.pushPending(
                                tenant.id,
                                tenant.statusListPublication!,
                                now,
                            ),
                        ),
                    ),
            );
        }
    }

    private async guarded(
        tenantId: string,
        step: () => Promise<void>,
    ): Promise<void> {
        try {
            await step();
        } catch (error) {
            this.logger.error(
                `[${tenantId}] Status list publication sweep failed: ${publicationFailureReason(error)}`,
            );
        }
    }

    /** Sign again the lists whose time to live is half over. */
    private async renewDue(tenantId: string, now: Date): Promise<void> {
        const { ttl } =
            await this.statusListConfig.getEffectiveConfig(tenantId);
        const lists = await this.lists.find({
            select: { id: true, expiresAt: true },
            where: { tenantId },
            order: { createdAt: "ASC" },
        });
        for (const list of lists) {
            if (!publishedTokensDue(list.expiresAt, ttl!, now)) continue;
            try {
                // Signing emits STATUS_LIST_TOKENS_SIGNED, which pushes.
                await this.statusLists.renewTokens(tenantId, list.id);
            } catch (error) {
                this.logger.error(
                    `[${tenantId}] Status list ${list.id} cannot be signed again, its published token expires: ${publicationFailureReason(error)}`,
                );
            }
        }
    }

    /** Push every list whose current tokens are not at the target yet. */
    private async pushPending(
        tenantId: string,
        target: StatusListPublication,
        now: Date,
    ): Promise<void> {
        const fingerprint = statusListPublicationFingerprint(target);
        const lists = await this.lists.find({
            select: {
                id: true,
                publicationPending: true,
                publishedTarget: true,
            },
            where: { tenantId },
            order: { createdAt: "ASC" },
        });
        for (const list of lists) {
            if (list.publicationPending || list.publishedTarget !== fingerprint)
                await this.publishList(tenantId, list.id, now);
        }
    }

    private async sweepTenant(
        tenantId: string,
        target: StatusListPublication,
        now: Date,
    ): Promise<void> {
        await this.renewDue(tenantId, now);
        await this.pushPending(tenantId, target, now);
    }

    /**
     * Push a list's current tokens to the tenant's target, unless another
     * worker pushes it now or a retry is not due yet. Never throws for a
     * failed push: it is recorded and retried.
     */
    async publishList(
        tenantId: string,
        listId: string,
        now = new Date(),
    ): Promise<PublishOutcome> {
        let outcome: PublishOutcome = "skipped";
        for (let round = 0; round < MAX_PUSH_ROUNDS; round++) {
            const result = await this.pushOnce(tenantId, listId, now);
            if (result !== "again") return result;
            outcome = "published";
            now = new Date();
        }
        return outcome;
    }

    /**
     * One push under a lease. `again`: pushed, but the tokens changed while
     * they were pushed, so the newer ones still have to go.
     */
    private async pushOnce(
        tenantId: string,
        listId: string,
        now: Date,
    ): Promise<PublishOutcome | "again"> {
        const target = await this.storedTarget(tenantId);
        if (!target) return "skipped";
        const publisher = this.publishers.get(target.type);
        if (!publisher) {
            this.logger.error(
                `[${tenantId}] No publisher for status list targets of type ${target.type}`,
            );
            return "skipped";
        }
        const head = await this.lists.findOne({
            select: {
                id: true,
                publicationLease: true,
                publicationRetryAt: true,
            },
            where: { id: listId, tenantId },
        });
        if (!head) return "skipped";
        if (head.publicationRetryAt && head.publicationRetryAt > now)
            return "skipped";
        const lease = await this.takeLease(tenantId, head, now);
        if (!lease) return "skipped";

        let list: StatusListEntity | null = null;
        try {
            list = await this.lists.findOne({
                select: {
                    id: true,
                    tenantId: true,
                    jwt: true,
                    cwt: true,
                    expiresAt: true,
                    uri: true,
                    cwtUri: true,
                    version: true,
                    publicationAttempts: true,
                },
                where: { id: listId, tenantId },
            });
            if (!list?.jwt || !list.cwt || !list.expiresAt) {
                await this.releaseLease(tenantId, listId, lease);
                return "skipped";
            }
            if (!isPublishableListId(list.id)) {
                // Its ID would name another object than the list's own.
                await this.releaseLease(tenantId, listId, lease);
                return "skipped";
            }
            if (list.uri && list.uri !== this.expectedUri(target, list.id)) {
                throw new Error(
                    `the target does not write ${list.uri}, which credentials of this list reference; restore its publicBaseUrl and prefix`,
                );
            }
            const objects = await this.objects(target, list, now);
            // A named secret is read and checked again at every push, so a
            // replaced secret is used at once.
            const secret = await this.secretValues.valueOf(
                target.secretAccessKey,
                statusListPublicationSecretUse(tenantId, target),
            );
            await publisher.publish(
                { ...target, secretAccessKey: secret },
                objects,
            );
            return await this.succeeded(target, list, lease, objects);
        } catch (error) {
            await this.failed(tenantId, listId, target, list, lease, error);
            return "failed";
        }
    }

    private async objects(
        target: StatusListPublication,
        list: StatusListEntity,
        now: Date,
    ): Promise<StatusListObject[]> {
        const { ttl } = await this.statusListConfig.getEffectiveConfig(
            list.tenantId,
        );
        const remaining = (list.expiresAt!.getTime() - now.getTime()) / 1000;
        // Renewed once half the ttl is over: a cache must not keep a copy
        // longer, or it could serve it past `exp`.
        const cacheControl = publishedTokenCacheControl(
            Math.min(ttl! / 2, remaining),
        );
        const prefix = statusListKeyPrefix(target);
        return [
            {
                key: statusListObjectKey(prefix, list.id, "jwt"),
                body: Buffer.from(list.jwt!, "utf8"),
                contentType: STATUS_LIST_MEDIA_TYPES.jwt,
                cacheControl,
            },
            {
                key: statusListObjectKey(prefix, list.id, "cwt"),
                body: Buffer.from(list.cwt!, "base64url"),
                contentType: STATUS_LIST_MEDIA_TYPES.cwt,
                cacheControl,
            },
        ];
    }

    private async succeeded(
        target: StatusListPublication,
        list: StatusListEntity,
        lease: string,
        objects: readonly StatusListObject[],
    ): Promise<PublishOutcome | "again"> {
        const { tenantId, id: listId } = list;
        const publishedAt = new Date();
        const cleared = {
            publicationLease: null,
            publicationAttempts: 0,
            publicationRetryAt: null,
            publicationError: null,
            ...KEEP_VERSION,
        };
        // Pushed tokens count as published only while they are still the
        // list's current tokens.
        const current = await this.lists.update(
            {
                id: listId,
                tenantId,
                version: list.version,
                publicationLease: lease,
            },
            {
                ...cleared,
                publicationPending: false,
                publishedTarget: statusListPublicationFingerprint(target),
                publishedAt,
            },
        );
        if (current.affected !== 1) {
            await this.lists.update(
                { id: listId, tenantId, publicationLease: lease },
                cleared,
            );
        }
        if (list.publicationAttempts > 0) {
            await this.recordOutcome(target, list, objects, "success");
        }
        return current.affected === 1 ? "published" : "again";
    }

    private async failed(
        tenantId: string,
        listId: string,
        target: StatusListPublication,
        list: StatusListEntity | null,
        lease: string,
        error: unknown,
    ): Promise<void> {
        const reason = publicationFailureReason(error);
        const attempts = (list?.publicationAttempts ?? 0) + 1;
        const retryAt = publicationRetryAt(new Date(), attempts);
        try {
            await this.lists.update(
                { id: listId, tenantId, publicationLease: lease },
                {
                    publicationLease: null,
                    publicationAttempts: attempts,
                    publicationRetryAt: retryAt,
                    publicationError: reason,
                    ...KEEP_VERSION,
                },
            );
        } catch (stateError) {
            this.logger.error(
                `[${tenantId}] Could not store the failed push of status list ${listId}: ${publicationFailureReason(stateError)}`,
            );
        }
        this.logger.warn(
            `[${tenantId}] Push of status list ${listId} to ${target.type} ${target.endpoint} (bucket ${target.bucket}) failed (attempt ${attempts}), retrying at ${retryAt.toISOString()}: ${reason}`,
        );
        if (attempts === 1 && list) {
            await this.recordOutcome(
                target,
                list,
                await this.objects(target, list, new Date()).catch(() => []),
                "failure",
                reason,
            );
        }
    }

    /**
     * Records the start and the end of a series of failed pushes in the
     * event register and the audit log. Both happen after the push, so a
     * failure to record is logged.
     */
    private async recordOutcome(
        target: StatusListPublication,
        list: StatusListEntity,
        objects: readonly StatusListObject[],
        outcome: "success" | "failure",
        reason?: string,
    ): Promise<void> {
        const details = {
            statusListId: list.id,
            target: {
                type: target.type,
                endpoint: target.endpoint,
                bucket: target.bucket,
            },
            keys: objects.map((object) => object.key),
            uri: this.statusLists.listUri(list, "jwt"),
            cwtUri: this.statusLists.listUri(list, "cwt"),
            ...(list.jwt && { jwtDigest: digestOf(Buffer.from(list.jwt)) }),
            ...(list.cwt && {
                cwtDigest: digestOf(Buffer.from(list.cwt, "base64url")),
            }),
            attempts:
                list.publicationAttempts + (outcome === "failure" ? 1 : 0),
        };
        try {
            // A failure without a session is not wallet-triggered here, and
            // only the first of a series is recorded, so it is bounded.
            await this.events.record({
                tenantId: list.tenantId,
                type: "status_list.pushed",
                outcome,
                // An error of the publication target, which gets no personal data.
                reason: reason ? configuredReason(reason) : null,
                details,
            });
        } catch (error) {
            this.logger.error(
                `[${list.tenantId}] Could not record the push of status list ${list.id} in the event register: ${publicationFailureReason(error)}`,
            );
        }
        await this.auditLog.recordSafely({
            tenantId: list.tenantId,
            actionType:
                outcome === "failure"
                    ? "status_list_publication_failed"
                    : "status_list_publication_recovered",
            actor: AUDIT_ACTOR,
            after: { ...details, ...(reason && { reason }) },
        });
    }

    /** Take the push lease of a list, or undefined while another holds it. */
    private async takeLease(
        tenantId: string,
        head: Pick<StatusListEntity, "id" | "publicationLease">,
        now: Date,
    ): Promise<string | undefined> {
        const held = head.publicationLease;
        if (held && Number(held.split(":")[0]) > now.getTime()) return;
        const lease = `${now.getTime() + LEASE_MS}:${randomUUID()}`;
        const result = await this.lists.update(
            {
                id: head.id,
                tenantId,
                publicationLease: held ?? IsNull(),
            },
            { publicationLease: lease, ...KEEP_VERSION },
        );
        return result.affected === 1 ? lease : undefined;
    }

    private async releaseLease(
        tenantId: string,
        listId: string,
        lease: string,
    ): Promise<void> {
        await this.lists.update(
            { id: listId, tenantId, publicationLease: lease },
            { publicationLease: null, ...KEEP_VERSION },
        );
    }

    /** Push every list of a tenant in the background, after a target change. */
    private publishTenantSoon(tenantId: string): void {
        void this.tenants
            .findOne({
                select: { id: true, statusListPublication: true },
                where: { id: tenantId },
            })
            .then((tenant) =>
                tenant?.statusListPublication
                    ? this.sweepTenant(
                          tenantId,
                          tenant.statusListPublication,
                          new Date(),
                      )
                    : undefined,
            )
            .catch((error: unknown) =>
                this.logger.error(
                    `[${tenantId}] Could not push the status lists to the new target: ${publicationFailureReason(error)}`,
                ),
            );
    }

    private async storedTarget(
        tenantId: string,
    ): Promise<StatusListPublication | null> {
        const tenant = await this.tenants.findOne({
            select: { id: true, statusListPublication: true },
            where: { id: tenantId },
        });
        return tenant?.statusListPublication ?? null;
    }

    private redact(target: StatusListPublication): StatusListPublication {
        return redactStatusListPublication(target, (value) =>
            this.secrets.isShown(value),
        );
    }
}
