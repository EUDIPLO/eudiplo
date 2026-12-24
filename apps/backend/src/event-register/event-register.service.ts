import { createHmac, hkdfSync, randomInt, randomUUID } from "node:crypto";
import {
    canonicalJson,
    computeEventHash,
    EVENT_CANONICALIZATION,
    EVENT_HASH_ALGORITHM,
    EVENT_REGISTER_FORMAT,
    type EventChainResult,
    EventChainVerifier,
    type EventExportManifest,
    GENESIS_HASH,
    type RegisterEvent,
} from "@eudiplo/config-format/event-register.js";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { InjectRepository } from "@nestjs/typeorm";
import {
    Between,
    type FindOptionsWhere,
    LessThanOrEqual,
    MoreThanOrEqual,
    Repository,
} from "typeorm";
import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import { isUniqueViolation } from "../database/insert-new.js";
import {
    ENCRYPTION_KEY_PROVIDER,
    type EncryptionKeyProvider,
} from "../platform/data-encryption/providers/encryption-key-provider.interface.js";
import { RegisterEventEntity } from "./entities/register-event.entity.js";
import {
    EVENT_REGISTER_SETTINGS,
    type EventRegisterSettings,
} from "./event-register-settings.js";
import type { CheckpointRegister } from "./ports/checkpoint-register.js";
import type { EventDetailFilter, EventReader } from "./ports/event-reader.js";
import {
    EVENT_RECORDED,
    type EventRecorder,
    type RecordEventInput,
} from "./ports/event-recorder.js";

/** Attempts to append when other instances take the same sequence number. */
const MAX_APPEND_ATTEMPTS = 20;
/** Events read per query while verifying or exporting. */
const BATCH_SIZE = 500;
/**
 * Failure events kept per session, a soft limit (concurrent failures may
 * pass it by a few). Wallets trigger failures at will, for example by
 * repeating a bad token request; beyond this many, further ones of the
 * session are logged instead, so they neither grow the register without
 * bound nor queue in front of the appends of other issuances.
 */
export const MAX_FAILURE_EVENTS_PER_SESSION = 20;
const KEYED_DIGEST_INFO = "eudiplo-event-register-keyed-digest";

export interface EventRangeFilter {
    from?: Date;
    to?: Date;
}

export interface EventListFilter {
    sessionId?: string;
    type?: string[];
    /** Only events with a sequence greater than this. */
    afterSequence?: number;
}

/** Detail keys go into the query text, so they are restricted to these. */
const DETAIL_KEY = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * The event register: appends hash-chained events per tenant, lists,
 * verifies and exports them. There is deliberately no method to change or
 * delete an event.
 */
@Injectable()
export class EventRegisterService
    implements EventRecorder, EventReader, CheckpointRegister
{
    private readonly logger = new Logger(EventRegisterService.name);
    /** Appends of this process, per tenant, run one after another. */
    private readonly tails = new Map<string, Promise<unknown>>();
    private digestKey?: Promise<Buffer>;

    constructor(
        @InjectRepository(RegisterEventEntity)
        private readonly repository: Repository<RegisterEventEntity>,
        @Optional()
        @Inject(ENCRYPTION_KEY_PROVIDER)
        private readonly keyProvider?: EncryptionKeyProvider,
        @Optional()
        private readonly emitter?: EventEmitter2,
        @Optional()
        @Inject(EVENT_REGISTER_SETTINGS)
        private readonly settings: EventRegisterSettings = {
            storeReference: true,
        },
    ) {}

    async keyedDigest(tenantId: string, value: unknown): Promise<string> {
        if (!this.keyProvider)
            throw new Error("The event register has no encryption key");
        this.digestKey ??= this.keyProvider
            .getKey()
            .then((root) =>
                Buffer.from(
                    hkdfSync("sha256", root, "", KEYED_DIGEST_INFO, 32),
                ),
            )
            .catch((error) => {
                // The next call tries again.
                this.digestKey = undefined;
                throw error;
            });
        const json = canonicalJson(JSON.parse(JSON.stringify(value ?? null)));
        const mac = createHmac("sha256", await this.digestKey)
            .update(`${tenantId}|${json}`)
            .digest("hex");
        return `hmac-sha-256:${mac}`;
    }

    async record(input: RecordEventInput): Promise<void> {
        await this.append(input);
        this.emitter?.emit(EVENT_RECORDED, input);
    }

    async recordQuietly(input: RecordEventInput): Promise<void> {
        try {
            // A failure without a session cannot be bounded per session, and
            // a wallet can provoke it at will: it is logged instead.
            if (input.outcome === "failure" && !input.sessionId) {
                this.logger.warn(
                    `Not recording ${input.type} without a session in the event register of tenant ${input.tenantId}`,
                );
                return;
            }
            if (
                input.outcome === "failure" &&
                input.sessionId &&
                (await this.repository.count({
                    where: {
                        tenantId: input.tenantId,
                        sessionId: input.sessionId,
                        outcome: "failure",
                    },
                })) >= MAX_FAILURE_EVENTS_PER_SESSION
            ) {
                this.logger.warn(
                    `Not recording ${input.type} of session ${input.sessionId}: it has ${MAX_FAILURE_EVENTS_PER_SESSION} failure events already`,
                );
                return;
            }
            await this.record(input);
        } catch (error) {
            this.logger.error(
                `Could not record ${input.type} in the event register of tenant ${input.tenantId}: ${(error as Error).message}`,
            );
        }
    }

    /**
     * Append one event at the tenant's next sequence number. Appends of this
     * process are queued per tenant; another instance appending at the same
     * time loses on the unique (tenant, sequence) index and retries on the
     * new head, so the chain has neither gaps nor forks.
     */
    append(input: RecordEventInput): Promise<RegisterEvent> {
        const previous = this.tails.get(input.tenantId) ?? Promise.resolve();
        const next = previous
            .catch(() => undefined)
            .then(() => this.appendWithRetry(input));
        this.tails.set(input.tenantId, next);
        void next
            .catch(() => undefined)
            .finally(() => {
                if (this.tails.get(input.tenantId) === next)
                    this.tails.delete(input.tenantId);
            });
        return next;
    }

    private async appendWithRetry(
        input: RecordEventInput,
    ): Promise<RegisterEvent> {
        for (let attempt = 1; ; attempt++) {
            const head = await this.head(input.tenantId);
            const event = await buildEvent(input, head, this.settings);
            try {
                await this.repository.insert(
                    event as QueryDeepPartialEntity<RegisterEventEntity>,
                );
                return event;
            } catch (error) {
                if (!isUniqueViolation(error) || attempt >= MAX_APPEND_ATTEMPTS)
                    throw error;
                await new Promise((resolve) =>
                    setTimeout(resolve, randomInt(10 * attempt + 1)),
                );
            }
        }
    }

    /** The tenant's last event, or `undefined` for an empty register. */
    async head(
        tenantId: string,
    ): Promise<{ sequence: number; hash: string } | undefined> {
        const last = await this.repository.findOne({
            select: { sequence: true, hash: true },
            where: { tenantId },
            order: { sequence: "DESC" },
        });
        return last ?? undefined;
    }

    /** The hash of the tenant's event at `sequence`, if it is stored. */
    async hashAt(
        tenantId: string,
        sequence: number,
    ): Promise<string | undefined> {
        const event = await this.repository.findOne({
            select: { hash: true },
            where: { tenantId, sequence },
        });
        return event?.hash;
    }

    /**
     * Every tenant ID with events, also of deleted tenants. One index lookup
     * per tenant: a `DISTINCT` would read the entry of every event.
     */
    async tenantIds(): Promise<string[]> {
        const tenantIds: string[] = [];
        for (;;) {
            const row = await this.repository
                .createQueryBuilder("event")
                .select("MIN(event.tenantId)", "next")
                .where("event.tenantId > :last", {
                    last: tenantIds.at(-1) ?? "",
                })
                .getRawOne<{ next: string | null }>();
            if (!row?.next) return tenantIds;
            tenantIds.push(row.next);
        }
    }

    /** Events of the tenant in sequence order, at most `limit`. */
    async list(
        tenantId: string,
        filter: EventListFilter,
        limit: number,
    ): Promise<RegisterEvent[]> {
        const query = this.repository
            .createQueryBuilder("event")
            .where("event.tenantId = :tenantId", { tenantId })
            .orderBy("event.sequence", "ASC")
            .take(limit);
        if (filter.sessionId)
            query.andWhere("event.sessionId = :sessionId", {
                sessionId: filter.sessionId,
            });
        if (filter.type?.length)
            query.andWhere("event.type IN (:...types)", { types: filter.type });
        if (filter.afterSequence !== undefined)
            query.andWhere("event.sequence > :after", {
                after: filter.afterSequence,
            });
        return (await query.getMany()).map(toEvent);
    }

    /**
     * Events of one type whose `details[key]` is `value`, at most `limit`.
     * Newest first with `order: "DESC"`, oldest first otherwise.
     */
    async listByDetail(
        tenantId: string,
        filter: EventDetailFilter,
        limit: number,
    ): Promise<RegisterEvent[]> {
        if (!DETAIL_KEY.test(filter.key))
            throw new Error(`Invalid detail key ${filter.key}`);
        const query = this.repository
            .createQueryBuilder("event")
            .where("event.tenantId = :tenantId", { tenantId })
            .andWhere("event.type = :type", { type: filter.type })
            .andWhere(`${this.detailExpression(filter.key)} = :detailValue`, {
                detailValue: filter.value,
            })
            .orderBy("event.sequence", filter.order ?? "ASC")
            .take(limit);
        if (filter.afterSequence !== undefined)
            query.andWhere("event.sequence > :after", {
                after: filter.afterSequence,
            });
        if (filter.beforeSequence !== undefined)
            query.andWhere("event.sequence < :before", {
                before: filter.beforeSequence,
            });
        if (filter.fromTimestamp !== undefined)
            query.andWhere("event.timestamp >= :fromTimestamp", {
                fromTimestamp: filter.fromTimestamp,
            });
        return (await query.getMany()).map(toEvent);
    }

    /** A text member of `details`, read the way the database stores JSON. */
    private detailExpression(key: string): string {
        return this.repository.manager.connection.options.type === "postgres"
            ? `(event.details ->> '${key}')`
            : `json_extract(event.details, '$.${key}')`;
    }

    /**
     * Verify the tenant's chain from its first stored event to its head, or
     * the events of a time range linked to the event before it.
     */
    async verify(
        tenantId: string,
        range: EventRangeFilter = {},
    ): Promise<EventChainResult> {
        const bounds = await this.sequenceBounds(tenantId, range);
        const expectedPrevHash = bounds
            ? await this.prevHashOf(tenantId, bounds.first)
            : undefined;
        // The register is never pruned, so every event before the range is
        // stored: a missing predecessor was deleted, as were all before it.
        if (bounds && expectedPrevHash === undefined) {
            return {
                valid: false,
                count: 0,
                firstSequence: null,
                lastSequence: null,
                firstPrevHash: null,
                headHash: null,
                error: {
                    sequence: bounds.first - 1,
                    problem: "sequence_gap",
                    message: `Event ${bounds.first - 1} before the first stored event ${bounds.first} is missing`,
                },
            };
        }
        const verifier = new EventChainVerifier({ tenantId, expectedPrevHash });
        if (bounds) {
            for await (const event of this.stream(tenantId, bounds)) {
                if (!(await verifier.add(event))) break;
            }
        }
        return verifier.result();
    }

    /**
     * The JSON Lines export of a time range: the manifest, then one event per
     * line in sequence order. The range is fixed to sequence numbers before
     * the first line, so events appended meanwhile are not included and the
     * manifest matches the lines that follow.
     */
    async *exportLines(
        tenantId: string,
        range: EventRangeFilter,
    ): AsyncGenerator<string> {
        const bounds = await this.sequenceBounds(tenantId, range);
        const [first, last] = bounds
            ? await Promise.all([
                  this.repository.findOneByOrFail({
                      tenantId,
                      sequence: bounds.first,
                  }),
                  this.repository.findOneByOrFail({
                      tenantId,
                      sequence: bounds.last,
                  }),
              ])
            : [undefined, undefined];
        const manifest: EventExportManifest = {
            format: EVENT_REGISTER_FORMAT,
            tenantId,
            from: range.from?.toISOString() ?? null,
            to: range.to?.toISOString() ?? null,
            generatedAt: new Date().toISOString(),
            hashAlgorithm: EVENT_HASH_ALGORITHM,
            canonicalization: EVENT_CANONICALIZATION,
            count: bounds ? bounds.count : 0,
            firstSequence: first?.sequence ?? null,
            lastSequence: last?.sequence ?? null,
            firstPrevHash: first?.prevHash ?? null,
            headHash: last?.hash ?? null,
        };
        yield `${JSON.stringify(manifest)}\n`;
        if (!bounds) return;
        for await (const event of this.stream(tenantId, bounds)) {
            yield `${JSON.stringify(event)}\n`;
        }
    }

    /** First and last sequence of the events in the range, and their number. */
    private async sequenceBounds(
        tenantId: string,
        range: EventRangeFilter,
    ): Promise<{ first: number; last: number; count: number } | undefined> {
        const where: FindOptionsWhere<RegisterEventEntity> = { tenantId };
        const from = range.from?.toISOString();
        const to = range.to?.toISOString();
        if (from && to) where.timestamp = Between(from, to);
        else if (from) where.timestamp = MoreThanOrEqual(from);
        else if (to) where.timestamp = LessThanOrEqual(to);
        const row = await this.repository
            .createQueryBuilder("event")
            .select("MIN(event.sequence)", "first")
            .addSelect("MAX(event.sequence)", "last")
            .addSelect("COUNT(*)", "count")
            .where(where)
            .getRawOne<{
                first: string | number | null;
                last: string | number | null;
                count: string | number;
            }>();
        if (!row || row.first === null || row.last === null) return undefined;
        return {
            first: Number(row.first),
            last: Number(row.last),
            count: Number(row.count),
        };
    }

    /**
     * The hash the event at `sequence` must link to: the genesis for the
     * first event, else the stored previous event's hash. `undefined` when
     * that event is not stored.
     */
    private async prevHashOf(
        tenantId: string,
        sequence: number,
    ): Promise<string | undefined> {
        if (sequence === 1) return GENESIS_HASH;
        const previous = await this.repository.findOne({
            select: { hash: true },
            where: { tenantId, sequence: sequence - 1 },
        });
        return previous?.hash;
    }

    /**
     * All stored events from `first` to `last`, in batches. Reads by
     * sequence, not by time, so a missing row shows up as a gap.
     */
    private async *stream(
        tenantId: string,
        bounds: { first: number; last: number },
    ): AsyncGenerator<RegisterEvent> {
        let after = bounds.first - 1;
        for (;;) {
            const batch = await this.repository.find({
                where: {
                    tenantId,
                    sequence: Between(after + 1, bounds.last),
                },
                order: { sequence: "ASC" },
                take: BATCH_SIZE,
            });
            for (const row of batch) yield toEvent(row);
            if (batch.length < BATCH_SIZE) return;
            after = batch.at(-1)!.sequence;
        }
    }
}

async function buildEvent(
    input: RecordEventInput,
    head: { sequence: number; hash: string } | undefined,
    { storeReference }: EventRegisterSettings,
): Promise<RegisterEvent> {
    const event: Omit<RegisterEvent, "hash"> = {
        eventId: randomUUID(),
        tenantId: input.tenantId,
        sequence: (head?.sequence ?? 0) + 1,
        timestamp: new Date().toISOString(),
        sessionId: input.sessionId ?? null,
        reference: storeReference ? (input.reference ?? null) : null,
        type: input.type,
        outcome: input.outcome ?? "success",
        reason: input.reason ?? null,
        // Through JSON, so the stored and the hashed details are the same.
        details: input.details
            ? (JSON.parse(JSON.stringify(input.details)) as Record<
                  string,
                  unknown
              >)
            : null,
        prevHash: head?.hash ?? GENESIS_HASH,
    };
    return { ...event, hash: await computeEventHash(event) };
}

function toEvent(row: RegisterEventEntity): RegisterEvent {
    return {
        eventId: row.eventId,
        tenantId: row.tenantId,
        sequence: row.sequence,
        timestamp: row.timestamp,
        sessionId: row.sessionId,
        reference: row.reference,
        type: row.type,
        outcome: row.outcome,
        reason: row.reason,
        details: row.details,
        prevHash: row.prevHash,
        hash: row.hash,
    };
}
