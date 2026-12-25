import { Injectable } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, IsNull, Not, Repository } from "typeorm";
import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import type { SessionType } from "../../session/domain/session-list.js";
import {
    HELD_UNTIL,
    type NewWebhookEvent,
    WebhookDeliveryStatus,
    type WebhookEventRecord,
} from "../domain/webhook-event.js";
import {
    WebhookEndpointDeliveryEntity,
    WebhookEventEntity,
    WebhookEventSequenceEntity,
} from "../entities/webhook-event.entity.js";
import type {
    WebhookEndpointDelivery,
    WebhookEventPage,
    WebhookOutboxStore,
    WebhookTargetRef,
} from "../ports/webhook-outbox-store.js";

function toRecord(row: WebhookEventEntity): WebhookEventRecord {
    return {
        id: row.id,
        tenantId: row.tenantId,
        sequence: Number(row.sequence),
        type: row.type,
        occurredAt: row.occurredAt,
        sessionId: row.sessionId,
        scope: {
            sessionType: row.sessionType,
            requestId: row.requestId,
            credentialConfigurationIds: row.credentialConfigurationIds,
        },
        payload: row.payload,
        target: row.webhookEndpointId
            ? { kind: "endpoint", endpointId: row.webhookEndpointId }
            : {
                  kind: "inline",
                  webhook: row.inlineWebhook as NonNullable<
                      WebhookEventEntity["inlineWebhook"]
                  >,
              },
        targetKey: row.targetKey,
        delivery: {
            status: row.status,
            attempts: Number(row.attempts),
            nextAttemptAt: row.nextAttemptAt,
            retryUntil: row.retryUntil,
            lastAttemptAt: row.lastAttemptAt,
            lastError: row.lastError,
            deliveredAt: row.deliveredAt,
        },
        expiresAt: row.expiresAt,
    };
}

function toEntity(record: WebhookEventRecord): WebhookEventEntity {
    return {
        id: record.id,
        tenantId: record.tenantId,
        sequence: record.sequence,
        type: record.type,
        occurredAt: record.occurredAt,
        sessionId: record.sessionId,
        sessionType: record.scope.sessionType,
        requestId: record.scope.requestId,
        credentialConfigurationIds: record.scope.credentialConfigurationIds,
        payload: record.payload,
        webhookEndpointId:
            record.target.kind === "endpoint" ? record.target.endpointId : null,
        inlineWebhook:
            record.target.kind === "inline" ? record.target.webhook : null,
        targetKey: record.targetKey,
        status: record.delivery.status,
        attempts: record.delivery.attempts,
        nextAttemptAt: record.delivery.nextAttemptAt,
        retryUntil: record.delivery.retryUntil,
        leaseUntil: null,
        lastAttemptAt: record.delivery.lastAttemptAt,
        lastError: record.delivery.lastError,
        deliveredAt: record.delivery.deliveredAt,
        expiresAt: record.expiresAt,
    } as WebhookEventEntity;
}

/** Longest `lastError` kept; the column is a plain varchar. */
const MAX_ERROR_LENGTH = 500;
const truncate = (error: string) =>
    error.length > MAX_ERROR_LENGTH ? error.slice(0, MAX_ERROR_LENGTH) : error;

/**
 * No legal hold names the event's session, by its ID or its `reference`
 * (read from the session, which a hold keeps). Identifiers are quoted for
 * PostgreSQL, where the session ID is a uuid.
 */
const NOT_HELD_EVENT = `NOT EXISTS (SELECT 1 FROM "legal_hold" "h" LEFT JOIN "session" "hs" ON CAST("hs"."id" AS varchar) = "webhook_event"."sessionId" AND "hs"."tenantId" = "h"."tenantId" WHERE "h"."tenantId" = "webhook_event"."tenantId" AND ("h"."sessionId" = "webhook_event"."sessionId" OR "h"."reference" = "hs"."reference"))`;

@Injectable()
export class TypeOrmWebhookOutboxStore implements WebhookOutboxStore {
    /**
     * SQLite has one connection, on which TypeORM cannot run two
     * transactions at once; appends of this process wait for each other.
     * PostgreSQL serializes them with the row lock of the sequence.
     */
    private appending: Promise<unknown> = Promise.resolve();

    constructor(
        @InjectDataSource() private readonly dataSource: DataSource,
        @InjectRepository(WebhookEventEntity)
        private readonly events: Repository<WebhookEventEntity>,
        @InjectRepository(WebhookEndpointDeliveryEntity)
        private readonly endpoints: Repository<WebhookEndpointDeliveryEntity>,
    ) {}

    append(event: NewWebhookEvent): Promise<WebhookEventRecord> {
        const run = () =>
            this.dataSource.transaction(async (manager) => {
                await manager
                    .createQueryBuilder()
                    .insert()
                    .into(WebhookEventSequenceEntity)
                    .values({ tenantId: event.tenantId, lastSequence: 0 })
                    .orIgnore()
                    .execute();
                await manager
                    .createQueryBuilder()
                    .update(WebhookEventSequenceEntity)
                    .set({ lastSequence: () => `"lastSequence" + 1` })
                    .where(`"tenantId" = :tenantId`, {
                        tenantId: event.tenantId,
                    })
                    .execute();
                const counter = await manager.findOneByOrFail(
                    WebhookEventSequenceEntity,
                    { tenantId: event.tenantId },
                );
                const record: WebhookEventRecord = {
                    ...event,
                    sequence: Number(counter.lastSequence),
                };
                // The JSON columns hold plain objects, which the insert
                // types do not accept for a Record column.
                await manager.insert(
                    WebhookEventEntity,
                    toEntity(
                        record,
                    ) as unknown as QueryDeepPartialEntity<WebhookEventEntity>,
                );
                return record;
            });
        if (this.dataSource.options.type === "postgres") return run();
        const next = this.appending.then(run, run);
        this.appending = next.catch(() => undefined);
        return next;
    }

    async head(
        tenantId: string,
        targetKey: string,
    ): Promise<WebhookEventRecord | null> {
        const row = await this.events.findOne({
            where: {
                tenantId,
                targetKey,
                status: WebhookDeliveryStatus.Pending,
            },
            order: { sequence: "ASC" },
        });
        return row ? toRecord(row) : null;
    }

    async claim(id: string, now: Date, leaseUntil: Date): Promise<boolean> {
        const result = await this.events
            .createQueryBuilder()
            .update()
            .set({ leaseUntil })
            .where("id = :id", { id })
            .andWhere("status = :pending", {
                pending: WebhookDeliveryStatus.Pending,
            })
            .andWhere(`"nextAttemptAt" <= :now`, { now: now.getTime() })
            .andWhere(`("leaseUntil" IS NULL OR "leaseUntil" < :now)`, {
                now: now.getTime(),
            })
            .execute();
        return result.affected === 1;
    }

    async markDelivered(id: string, at: Date, attempts: number): Promise<void> {
        await this.events.update(
            { id },
            {
                status: WebhookDeliveryStatus.Delivered,
                deliveredAt: at,
                lastAttemptAt: at,
                attempts,
                leaseUntil: null,
            },
        );
    }

    async markRetry(
        id: string,
        update: {
            attempts: number;
            lastAttemptAt: Date;
            lastError: string;
            nextAttemptAt: Date;
        },
    ): Promise<void> {
        await this.events.update(
            { id },
            {
                ...update,
                lastError: truncate(update.lastError),
                leaseUntil: null,
            },
        );
    }

    async markFailed(
        id: string,
        update: { attempts: number; lastAttemptAt: Date; lastError: string },
    ): Promise<void> {
        await this.events.update(
            { id },
            {
                ...update,
                lastError: truncate(update.lastError),
                status: WebhookDeliveryStatus.Failed,
                leaseUntil: null,
            },
        );
    }

    async holdTarget(tenantId: string, targetKey: string): Promise<void> {
        await this.events.update(
            { tenantId, targetKey, status: WebhookDeliveryStatus.Pending },
            { nextAttemptAt: HELD_UNTIL },
        );
    }

    async requeueTarget(
        tenantId: string,
        targetKey: string,
        now: Date,
        retryUntil: Date,
    ): Promise<number> {
        const result = await this.events.update(
            {
                tenantId,
                targetKey,
                status: In([
                    WebhookDeliveryStatus.Pending,
                    WebhookDeliveryStatus.Failed,
                ]),
            },
            {
                status: WebhookDeliveryStatus.Pending,
                attempts: 0,
                nextAttemptAt: now,
                retryUntil,
                lastAttemptAt: null,
                lastError: null,
            },
        );
        return result.affected ?? 0;
    }

    async requeue(
        tenantId: string,
        id: string,
        now: Date,
        retryUntil: Date,
    ): Promise<boolean> {
        const result = await this.events.update(
            { tenantId, id },
            {
                status: WebhookDeliveryStatus.Pending,
                attempts: 0,
                nextAttemptAt: now,
                retryUntil,
                lastAttemptAt: null,
                lastError: null,
                deliveredAt: null,
            },
        );
        return result.affected === 1;
    }

    async retrySooner(id: string, at: Date): Promise<boolean> {
        const result = await this.events
            .createQueryBuilder()
            .update()
            .set({ nextAttemptAt: at })
            .where("id = :id", { id })
            .andWhere("status = :pending", {
                pending: WebhookDeliveryStatus.Pending,
            })
            .andWhere(`"nextAttemptAt" > :at`, { at: at.getTime() })
            .andWhere(`"nextAttemptAt" < :held`, {
                held: HELD_UNTIL.getTime(),
            })
            .execute();
        return result.affected === 1;
    }

    async dueTargets(
        now: Date,
        limit: number,
        perTenant: number,
    ): Promise<WebhookTargetRef[]> {
        // Only the head of a target counts: later events wait behind it, so
        // a target whose head is not due has nothing to deliver. Held events
        // do not count: a paused endpoint has only held ones, and those of an
        // endpoint deleted while paused must not hide a later due event,
        // which takes the job to them to fail them.
        // Each tenant's targets are ranked by how long they are due; all
        // first-ranked targets come before any second-ranked one, so one
        // tenant with many due targets cannot crowd out the others.
        const [sql, parameters] =
            this.dataSource.driver.escapeQueryWithParameters(
                `SELECT "tenantId", "targetKey" FROM (
                    SELECT "event"."tenantId", "event"."targetKey",
                        "event"."nextAttemptAt" AS "due",
                        ROW_NUMBER() OVER (
                            PARTITION BY "event"."tenantId"
                            ORDER BY "event"."nextAttemptAt"
                        ) AS "rank"
                    FROM "webhook_event" "event"
                    WHERE "event"."status" = :pending
                        AND "event"."nextAttemptAt" <= :now
                        AND ("event"."leaseUntil" IS NULL
                            OR "event"."leaseUntil" < :now)
                        AND NOT EXISTS (
                            SELECT 1 FROM "webhook_event" "earlier"
                            WHERE "earlier"."tenantId" = "event"."tenantId"
                                AND "earlier"."targetKey" = "event"."targetKey"
                                AND "earlier"."status" = :pending
                                AND "earlier"."sequence" < "event"."sequence"
                                AND "earlier"."nextAttemptAt" < :held
                        )
                ) "ranked"
                WHERE "rank" <= :perTenant
                ORDER BY "rank", "due"
                LIMIT :limit`,
                {
                    pending: WebhookDeliveryStatus.Pending,
                    now: now.getTime(),
                    perTenant,
                    limit,
                    held: HELD_UNTIL.getTime(),
                },
            );
        const rows: { tenantId: string; targetKey: string }[] =
            await this.dataSource.query(sql, parameters);
        return rows.map((row) => ({
            tenantId: row.tenantId,
            targetKey: row.targetKey,
        }));
    }

    async list(
        tenantId: string,
        query: {
            after: number;
            limit: number;
            sessionTypes?: SessionType[];
            targetKey?: string;
            status?: WebhookDeliveryStatus;
        },
    ): Promise<WebhookEventPage> {
        const builder = this.events
            .createQueryBuilder("event")
            .where(`event."tenantId" = :tenantId`, { tenantId })
            .andWhere("event.sequence > :after", { after: query.after })
            .orderBy("event.sequence", "ASC")
            .take(query.limit);
        if (query.sessionTypes) {
            builder.andWhere(`event."sessionType" IN (:...types)`, {
                types: query.sessionTypes.length ? query.sessionTypes : [""],
            });
        }
        if (query.targetKey) {
            builder.andWhere(`event."targetKey" = :targetKey`, {
                targetKey: query.targetKey,
            });
        }
        if (query.status) {
            builder.andWhere("event.status = :status", {
                status: query.status,
            });
        }
        const rows = await builder.getMany();
        return {
            events: rows.map(toRecord),
            lastSequence: rows.length
                ? Number(rows[rows.length - 1].sequence)
                : null,
        };
    }

    async get(
        tenantId: string,
        id: string,
    ): Promise<WebhookEventRecord | null> {
        const row = await this.events.findOneBy({ tenantId, id });
        return row ? toRecord(row) : null;
    }

    async undeliveredSessionTypes(
        tenantId: string,
        targetKey: string,
    ): Promise<SessionType[]> {
        const rows: { sessionType: SessionType }[] = await this.events
            .createQueryBuilder("event")
            .select("event.sessionType", "sessionType")
            .distinct(true)
            .where(`event."tenantId" = :tenantId`, { tenantId })
            .andWhere(`event."targetKey" = :targetKey`, { targetKey })
            .andWhere("event.status != :delivered", {
                delivered: WebhookDeliveryStatus.Delivered,
            })
            .getRawMany();
        return rows.map((row) => row.sessionType);
    }

    async countByStatus(
        tenantId: string,
        targetKey: string,
    ): Promise<Record<WebhookDeliveryStatus, number>> {
        const rows: { status: WebhookDeliveryStatus; count: string }[] =
            await this.events
                .createQueryBuilder("event")
                .select("event.status", "status")
                .addSelect("COUNT(*)", "count")
                .where(`event."tenantId" = :tenantId`, { tenantId })
                .andWhere(`event."targetKey" = :targetKey`, { targetKey })
                .groupBy("event.status")
                .getRawMany();
        const counts = { pending: 0, delivered: 0, failed: 0 };
        for (const row of rows) counts[row.status] = Number(row.count);
        return counts;
    }

    async deleteExpired(now: Date): Promise<number> {
        const result = await this.events
            .createQueryBuilder()
            .delete()
            .where(`"expiresAt" < :now`, { now: now.getTime() })
            // Events of a session under legal hold stay until it is lifted:
            // their bodies can hold presented credentials, which are evidence.
            .andWhere(NOT_HELD_EVENT)
            .execute();
        return result.affected ?? 0;
    }

    async endpointDelivery(
        tenantId: string,
        endpointId: string,
    ): Promise<WebhookEndpointDelivery> {
        const row = await this.endpoints.findOneBy({ tenantId, endpointId });
        return {
            stored: row !== null,
            signingSecret: row?.signingSecret ?? null,
            pausedAt: row?.pausedAt ?? null,
            pauseReason: row?.pauseReason ?? null,
        };
    }

    async setSigningSecret(
        tenantId: string,
        endpointId: string,
        secret: string,
    ): Promise<void> {
        await this.endpoints.upsert(
            { tenantId, endpointId, signingSecret: secret },
            ["tenantId", "endpointId"],
        );
    }

    async pauseEndpoint(
        tenantId: string,
        endpointId: string,
        at: Date,
        reason: string,
    ): Promise<void> {
        await this.endpoints.upsert(
            {
                tenantId,
                endpointId,
                pausedAt: at,
                pauseReason: truncate(reason),
            },
            ["tenantId", "endpointId"],
        );
    }

    async resumeEndpoint(
        tenantId: string,
        endpointId: string,
    ): Promise<boolean> {
        const result = await this.endpoints.update(
            { tenantId, endpointId, pausedAt: Not(IsNull()) },
            { pausedAt: null, pauseReason: null },
        );
        return result.affected === 1;
    }
}
