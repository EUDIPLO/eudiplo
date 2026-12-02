import {
    Injectable,
    Logger,
    type OnApplicationBootstrap,
} from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository, SelectQueryBuilder } from "typeorm";
import type { StatusChangeContext } from "../domain/status-change.js";
import {
    BulkRevocationEntity,
    type BulkRevocationFilter,
} from "../entities/bulk-revocation.entity.js";
import { StatusMapping } from "../entities/status-mapping.entity.js";
import { StatusListService } from "../status-list.service.js";

/**
 * A running job whose progress is older than this is taken over by the next
 * sweep: its worker stopped, for example with a restart.
 */
const STALE_AFTER_MS = 5 * 60 * 1000;

/** How often pending and stalled jobs are looked for. */
const SWEEP_INTERVAL_MS = 60 * 1000;

/**
 * The status entries a bulk revocation job revokes: those of its tenant that
 * match every given filter and the client's configuration limit, and were
 * allocated before the job was created.
 */
export function bulkRevocationEntries(
    mappings: Repository<StatusMapping>,
    job: Pick<
        BulkRevocationEntity,
        | "tenantId"
        | "filter"
        | "allowedCredentialConfigurationIds"
        | "createdAt"
    >,
): SelectQueryBuilder<StatusMapping> {
    const filter: BulkRevocationFilter = job.filter;
    const qb = mappings
        .createQueryBuilder("m")
        .where("m.tenantId = :tenantId", { tenantId: job.tenantId })
        // Entries allocated after the job was created are not part of it.
        .andWhere("(m.issuedAt IS NULL OR m.issuedAt <= :createdAt)", {
            createdAt: job.createdAt.getTime(),
        });
    if (filter.keyChainId !== undefined) {
        qb.andWhere("m.keyChainId = :keyChainId", {
            keyChainId: filter.keyChainId,
        });
    }
    if (filter.credentialConfigurationId !== undefined) {
        qb.andWhere("m.credentialConfigurationId = :configurationId", {
            configurationId: filter.credentialConfigurationId,
        });
    }
    if (filter.issuedFrom !== undefined) {
        qb.andWhere("m.issuedAt >= :issuedFrom", {
            issuedFrom: Date.parse(filter.issuedFrom),
        });
    }
    if (filter.issuedTo !== undefined) {
        qb.andWhere("m.issuedAt <= :issuedTo", {
            issuedTo: Date.parse(filter.issuedTo),
        });
    }
    if (filter.references !== undefined) {
        qb.andWhere("m.reference IN (:...references)", {
            references: filter.references,
        });
    }
    const allowed = job.allowedCredentialConfigurationIds;
    if (allowed != null) {
        if (allowed.length === 0) {
            qb.andWhere("1 = 0");
        } else {
            qb.andWhere("m.credentialConfigurationId IN (:...allowed)", {
                allowed,
            });
        }
    }
    return qb;
}

/**
 * Works on bulk revocation jobs, one status list at a time.
 *
 * After each list the cursor and the counts are stored; a job whose worker
 * stopped is continued by the next sweep from the list after the cursor.
 * Revoking a list again changes nothing, so a list revoked just before a
 * restart is counted once: `processed` is counted up to the cursor and
 * `revoked` from the entries the job marked. Every write of a worker is
 * conditional on the progress it stored last, so a stalled worker that
 * wakes up after another one took the job over stops.
 */
@Injectable()
export class BulkRevocationJob implements OnApplicationBootstrap {
    private readonly logger = new Logger(BulkRevocationJob.name);
    /** Jobs this process works on, so a sweep does not start them twice. */
    private readonly running = new Set<string>();

    constructor(
        @InjectRepository(BulkRevocationEntity)
        private readonly jobs: Repository<BulkRevocationEntity>,
        @InjectRepository(StatusMapping)
        private readonly mappings: Repository<StatusMapping>,
        private readonly statusLists: StatusListService,
    ) {}

    onApplicationBootstrap(): void {
        void this.sweep();
    }

    /** Start pending jobs and take over stalled ones. */
    @Interval(SWEEP_INTERVAL_MS)
    async sweep(): Promise<void> {
        try {
            const jobs = await this.jobs
                .createQueryBuilder("job")
                .select("job.id", "id")
                .where("job.state = :pending", { pending: "pending" })
                // Epoch milliseconds, as the column stores them.
                .orWhere("(job.state = :running AND job.updatedAt < :stale)", {
                    running: "running",
                    stale: Date.now() - STALE_AFTER_MS,
                })
                .orderBy("job.createdAt", "ASC")
                .getRawMany<{ id: string }>();
            for (const { id } of jobs) {
                await this.run(id);
            }
        } catch (error) {
            this.logger.error(
                `Could not look for bulk revocations to run: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    /**
     * Work on a job until it is completed or failed, if this process can
     * claim it: a pending job, or a running one without progress for
     * {@link STALE_AFTER_MS}. Never throws.
     */
    async run(id: string): Promise<void> {
        if (this.running.has(id)) return;
        this.running.add(id);
        let job: BulkRevocationEntity | null = null;
        try {
            job = await this.claim(id);
            if (job) await this.work(job);
        } catch (error) {
            const message =
                error instanceof Error ? error.message : String(error);
            this.logger.error(`Bulk revocation ${id} failed: ${message}`);
            if (job) {
                await this.jobs
                    .update(
                        { id, state: "running", updatedAt: job.updatedAt },
                        {
                            state: "failed",
                            error: message.slice(0, 1000),
                            updatedAt: new Date(),
                            completedAt: new Date(),
                        },
                    )
                    .catch((markError: unknown) =>
                        this.logger.error(
                            `Bulk revocation ${id} could not be marked as failed; the next sweep takes it over: ${markError instanceof Error ? markError.message : String(markError)}`,
                        ),
                    );
            }
        } finally {
            this.running.delete(id);
        }
    }

    /** Claim the job with a conditional update, so one worker runs it. */
    private async claim(id: string): Promise<BulkRevocationEntity | null> {
        const job = await this.jobs.findOneBy({ id });
        if (!job) return null;
        const now = new Date();
        const claimable =
            job.state === "pending" ||
            (job.state === "running" &&
                job.updatedAt.getTime() < now.getTime() - STALE_AFTER_MS);
        if (!claimable) return null;
        const result = await this.jobs.update(
            { id, state: job.state, updatedAt: job.updatedAt },
            { state: "running", updatedAt: now },
        );
        if (!result.affected) return null;
        return { ...job, state: "running", updatedAt: now };
    }

    /**
     * Store progress if this worker still owns the job.
     * @returns false when another worker took the job over
     */
    private async progress(
        job: BulkRevocationEntity,
        update: Partial<BulkRevocationEntity>,
    ): Promise<boolean> {
        const updatedAt = new Date(
            Math.max(Date.now(), job.updatedAt.getTime() + 1),
        );
        const result = await this.jobs.update(
            { id: job.id, state: "running", updatedAt: job.updatedAt },
            { ...update, updatedAt },
        );
        if (!result.affected) return false;
        job.updatedAt = updatedAt;
        return true;
    }

    private async work(job: BulkRevocationEntity): Promise<void> {
        const context: StatusChangeContext = {
            cause: "bulk_revocation",
            actor: {
                type: job.actorType,
                ...(job.actorId && { id: job.actorId }),
                ...(job.actorDisplay && { display: job.actorDisplay }),
            },
            reason: job.reason,
            ...(job.comment && { comment: job.comment }),
            bulkRevocationId: job.id,
            ...(job.requestId && { requestId: job.requestId }),
        };
        const matching = () => bulkRevocationEntries(this.mappings, job);
        let cursor = job.lastStatusListId ?? null;
        let { processed, published } = job;
        for (;;) {
            const next = matching()
                .select("m.statusListId", "statusListId")
                .orderBy("m.statusListId", "ASC")
                .limit(1);
            if (cursor !== null) {
                next.andWhere("m.statusListId > :cursor", { cursor });
            }
            const row = await next.getRawOne<{ statusListId: string }>();
            if (!row) break;
            const listId = row.statusListId;
            const indexes = (
                await matching()
                    .select("m.index", "index")
                    .andWhere("m.statusListId = :listId", { listId })
                    .getRawMany<{ index: number | string }>()
            ).map((entry) => Number(entry.index));
            const result = await this.statusLists.revokeListEntries(
                job.tenantId,
                listId,
                indexes,
                context,
            );
            cursor = listId;
            // Counted up to the cursor, so a list handled again after a
            // restart is not counted twice.
            processed = await matching()
                .andWhere("m.statusListId <= :cursor", { cursor })
                .getCount();
            if (result.published) {
                published = Math.min(published + indexes.length, processed);
            }
            const owned = await this.progress(job, {
                lastStatusListId: cursor,
                processed,
                published,
                revoked: await this.revokedBy(job),
            });
            if (!owned) return;
        }
        await this.progress(job, {
            state: "completed",
            processed,
            published,
            revoked: await this.revokedBy(job),
            completedAt: new Date(),
        });
    }

    /** Entries this job revoked: revocation is final, so their mark stays. */
    private revokedBy(job: BulkRevocationEntity): Promise<number> {
        return this.mappings.countBy({
            tenantId: job.tenantId,
            bulkRevocationId: job.id,
        });
    }
}
