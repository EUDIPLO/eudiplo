import type { SessionType } from "../../src/session/domain/session-list.js";
import {
    HELD_UNTIL,
    type NewWebhookEvent,
    WebhookDeliveryStatus,
    type WebhookEventRecord,
} from "../../src/webhook/domain/webhook-event.js";
import type {
    WebhookEndpointDelivery,
    WebhookEventPage,
    WebhookOutboxStore,
    WebhookTargetRef,
} from "../../src/webhook/ports/webhook-outbox-store.js";

interface Row extends WebhookEventRecord {
    leaseUntil: Date | null;
}

const copy = (row: Row): WebhookEventRecord => {
    const { leaseUntil: _lease, ...record } = row;
    return structuredClone(record);
};

/** The outbox store in memory, with the semantics of the TypeORM adapter. */
export class InMemoryWebhookOutboxStore implements WebhookOutboxStore {
    readonly rows: Row[] = [];
    private readonly sequences = new Map<string, number>();
    readonly endpoints = new Map<string, WebhookEndpointDelivery>();

    private row(id: string): Row {
        const row = this.rows.find((candidate) => candidate.id === id);
        if (!row) throw new Error(`no event ${id}`);
        return row;
    }

    private endpointKey(tenantId: string, endpointId: string) {
        return `${tenantId}/${endpointId}`;
    }

    async append(event: NewWebhookEvent): Promise<WebhookEventRecord> {
        const sequence = (this.sequences.get(event.tenantId) ?? 0) + 1;
        this.sequences.set(event.tenantId, sequence);
        const row: Row = {
            ...structuredClone(event),
            sequence,
            leaseUntil: null,
        };
        this.rows.push(row);
        return copy(row);
    }

    async head(tenantId: string, targetKey: string) {
        const pending = this.rows
            .filter(
                (row) =>
                    row.tenantId === tenantId &&
                    row.targetKey === targetKey &&
                    row.delivery.status === WebhookDeliveryStatus.Pending,
            )
            .sort((a, b) => a.sequence - b.sequence);
        return pending[0] ? copy(pending[0]) : null;
    }

    async claim(id: string, now: Date, leaseUntil: Date) {
        const row = this.row(id);
        if (
            row.delivery.status !== WebhookDeliveryStatus.Pending ||
            row.delivery.nextAttemptAt > now ||
            (row.leaseUntil && row.leaseUntil >= now)
        ) {
            return false;
        }
        row.leaseUntil = leaseUntil;
        return true;
    }

    async markDelivered(id: string, at: Date, attempts: number) {
        const row = this.row(id);
        Object.assign(row.delivery, {
            status: WebhookDeliveryStatus.Delivered,
            deliveredAt: at,
            lastAttemptAt: at,
            attempts,
        });
        row.leaseUntil = null;
    }

    async markRetry(
        id: string,
        update: {
            attempts: number;
            lastAttemptAt: Date;
            lastError: string;
            nextAttemptAt: Date;
        },
    ) {
        const row = this.row(id);
        Object.assign(row.delivery, update, {
            lastError: update.lastError.slice(0, 500),
        });
        row.leaseUntil = null;
    }

    async markFailed(
        id: string,
        update: { attempts: number; lastAttemptAt: Date; lastError: string },
    ) {
        const row = this.row(id);
        Object.assign(row.delivery, update, {
            lastError: update.lastError.slice(0, 500),
            status: WebhookDeliveryStatus.Failed,
        });
        row.leaseUntil = null;
    }

    async holdTarget(tenantId: string, targetKey: string) {
        for (const row of this.rows) {
            if (
                row.tenantId === tenantId &&
                row.targetKey === targetKey &&
                row.delivery.status === WebhookDeliveryStatus.Pending
            ) {
                row.delivery.nextAttemptAt = HELD_UNTIL;
            }
        }
    }

    async requeueTarget(
        tenantId: string,
        targetKey: string,
        now: Date,
        retryUntil: Date,
    ) {
        let count = 0;
        for (const row of this.rows) {
            if (
                row.tenantId === tenantId &&
                row.targetKey === targetKey &&
                row.delivery.status !== WebhookDeliveryStatus.Delivered
            ) {
                Object.assign(row.delivery, {
                    status: WebhookDeliveryStatus.Pending,
                    attempts: 0,
                    nextAttemptAt: now,
                    retryUntil,
                    lastAttemptAt: null,
                    lastError: null,
                });
                count++;
            }
        }
        return count;
    }

    async requeue(tenantId: string, id: string, now: Date, retryUntil: Date) {
        const row = this.rows.find(
            (candidate) =>
                candidate.tenantId === tenantId && candidate.id === id,
        );
        if (!row) return false;
        Object.assign(row.delivery, {
            status: WebhookDeliveryStatus.Pending,
            attempts: 0,
            nextAttemptAt: now,
            retryUntil,
            lastAttemptAt: null,
            lastError: null,
            deliveredAt: null,
        });
        return true;
    }

    async retrySooner(id: string, at: Date) {
        const row = this.rows.find((candidate) => candidate.id === id);
        if (
            !row ||
            row.delivery.status !== WebhookDeliveryStatus.Pending ||
            row.delivery.nextAttemptAt <= at ||
            row.delivery.nextAttemptAt >= HELD_UNTIL
        ) {
            return false;
        }
        row.delivery.nextAttemptAt = at;
        return true;
    }

    async dueTargets(
        now: Date,
        limit: number,
        perTenant: number,
    ): Promise<WebhookTargetRef[]> {
        // Only the head of each target (lowest pending sequence) counts;
        // held events are left out, as in the TypeORM store.
        const heads = new Map<string, Row>();
        for (const row of this.rows) {
            if (
                row.delivery.status !== WebhookDeliveryStatus.Pending ||
                row.delivery.nextAttemptAt >= HELD_UNTIL
            ) {
                continue;
            }
            const key = `${row.tenantId}/${row.targetKey}`;
            const head = heads.get(key);
            if (!head || row.sequence < head.sequence) heads.set(key, row);
        }
        const due = new Map<string, { ref: WebhookTargetRef; due: number }>();
        for (const [key, row] of heads) {
            if (
                row.delivery.nextAttemptAt > now ||
                (row.leaseUntil && row.leaseUntil >= now)
            ) {
                continue;
            }
            due.set(key, {
                ref: { tenantId: row.tenantId, targetKey: row.targetKey },
                due: row.delivery.nextAttemptAt.getTime(),
            });
        }
        const ranked = new Map<string, number>();
        return [...due.values()]
            .sort((a, b) => a.due - b.due)
            .map((entry) => {
                const rank = (ranked.get(entry.ref.tenantId) ?? 0) + 1;
                ranked.set(entry.ref.tenantId, rank);
                return { ...entry, rank };
            })
            .filter((entry) => entry.rank <= perTenant)
            .sort((a, b) => a.rank - b.rank || a.due - b.due)
            .slice(0, limit)
            .map((entry) => entry.ref);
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
        const rows = this.rows
            .filter(
                (row) =>
                    row.tenantId === tenantId &&
                    row.sequence > query.after &&
                    (!query.sessionTypes ||
                        query.sessionTypes.includes(row.scope.sessionType)) &&
                    (!query.targetKey || row.targetKey === query.targetKey) &&
                    (!query.status || row.delivery.status === query.status),
            )
            .sort((a, b) => a.sequence - b.sequence)
            .slice(0, query.limit);
        return {
            events: rows.map(copy),
            lastSequence: rows.at(-1)?.sequence ?? null,
        };
    }

    async get(tenantId: string, id: string) {
        const row = this.rows.find(
            (candidate) =>
                candidate.tenantId === tenantId && candidate.id === id,
        );
        return row ? copy(row) : null;
    }

    async undeliveredSessionTypes(tenantId: string, targetKey: string) {
        return [
            ...new Set(
                this.rows
                    .filter(
                        (row) =>
                            row.tenantId === tenantId &&
                            row.targetKey === targetKey &&
                            row.delivery.status !== "delivered",
                    )
                    .map((row) => row.scope.sessionType),
            ),
        ];
    }

    async countByStatus(tenantId: string, targetKey: string) {
        const counts = { pending: 0, delivered: 0, failed: 0 };
        for (const row of this.rows) {
            if (row.tenantId === tenantId && row.targetKey === targetKey) {
                counts[row.delivery.status]++;
            }
        }
        return counts;
    }

    async deleteExpired(now: Date) {
        const before = this.rows.length;
        const kept = this.rows.filter((row) => row.expiresAt >= now);
        this.rows.splice(0, this.rows.length, ...kept);
        return before - kept.length;
    }

    async endpointDelivery(tenantId: string, endpointId: string) {
        return (
            this.endpoints.get(this.endpointKey(tenantId, endpointId)) ?? {
                stored: false,
                signingSecret: null,
                pausedAt: null,
                pauseReason: null,
            }
        );
    }

    private async updateEndpoint(
        tenantId: string,
        endpointId: string,
        update: Partial<WebhookEndpointDelivery>,
    ) {
        const current = await this.endpointDelivery(tenantId, endpointId);
        this.endpoints.set(this.endpointKey(tenantId, endpointId), {
            ...current,
            ...update,
            stored: true,
        });
    }

    setSigningSecret(tenantId: string, endpointId: string, secret: string) {
        return this.updateEndpoint(tenantId, endpointId, {
            signingSecret: secret,
        });
    }

    pauseEndpoint(
        tenantId: string,
        endpointId: string,
        at: Date,
        reason: string,
    ) {
        return this.updateEndpoint(tenantId, endpointId, {
            pausedAt: at,
            pauseReason: reason,
        });
    }

    async resumeEndpoint(tenantId: string, endpointId: string) {
        const current = await this.endpointDelivery(tenantId, endpointId);
        if (!current.pausedAt) return false;
        await this.updateEndpoint(tenantId, endpointId, {
            pausedAt: null,
            pauseReason: null,
        });
        return true;
    }
}
