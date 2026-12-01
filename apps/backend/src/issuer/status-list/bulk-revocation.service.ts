import {
    ConflictException,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { v4 } from "uuid";
import type {
    AuditLogActor,
    AuditLogRequestMeta,
} from "../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../audit-log/audit-log.service.js";
import type { ConfigAllowList } from "../../auth/client/domain/config-allow-list.js";
import {
    BulkRevocationJob,
    bulkRevocationEntries,
} from "./adapters/bulk-revocation.job.js";
import type {
    BulkRevocationDto,
    CreateBulkRevocationDto,
} from "./dto/bulk-revocation.dto.js";
import { BulkRevocationEntity } from "./entities/bulk-revocation.entity.js";
import { StatusMapping } from "./entities/status-mapping.entity.js";
import { StatusListService } from "./status-list.service.js";

/** The most jobs a list request returns. */
const LIST_LIMIT = 100;

/**
 * Bulk revocation jobs: revoke every status entry of a tenant that matches a
 * filter (key chain, credential configuration, issuance time range,
 * references). Only entries allocated before the job was created are
 * matched, so the counts stay consistent while issuance goes on.
 * {@link BulkRevocationJob} does the work.
 */
@Injectable()
export class BulkRevocationService {
    constructor(
        @InjectRepository(BulkRevocationEntity)
        private readonly jobs: Repository<BulkRevocationEntity>,
        @InjectRepository(StatusMapping)
        private readonly mappings: Repository<StatusMapping>,
        private readonly statusLists: StatusListService,
        private readonly auditLog: AuditLogService,
        private readonly worker: BulkRevocationJob,
    ) {}

    /**
     * Create a job and start it in the background.
     * @param allowedCredentialConfigurationIds The configurations the client
     * is limited to; the job only revokes entries of those
     * @throws BadRequestException for a reason not in `STATUS_CHANGE_REASONS`
     */
    async create(
        tenantId: string,
        request: CreateBulkRevocationDto,
        allowedCredentialConfigurationIds: ConfigAllowList | undefined,
        actor: AuditLogActor,
        requestMeta?: AuditLogRequestMeta,
    ): Promise<BulkRevocationDto> {
        this.statusLists.assertStatusChangeReason(request.reason);
        // One job per tenant at a time: every job reads and signs again all
        // the lists it matches, so parallel jobs would only multiply that.
        const active = await this.jobs.findOne({
            select: { id: true },
            where: { tenantId, state: In(["pending", "running"]) },
        });
        if (active) {
            throw new ConflictException(
                `Bulk revocation ${active.id} of this tenant is not finished yet; wait until it is completed or failed`,
            );
        }
        const { reason, comment, ...filter } = request;
        const now = new Date();
        const job: BulkRevocationEntity = {
            id: v4(),
            tenantId,
            filter,
            allowedCredentialConfigurationIds:
                allowedCredentialConfigurationIds == null
                    ? null
                    : [...allowedCredentialConfigurationIds],
            reason,
            comment: comment ?? null,
            actorType: actor.type,
            actorId: actor.id ?? null,
            actorDisplay: actor.display ?? null,
            requestId: requestMeta?.requestId ?? null,
            state: "pending",
            requested: 0,
            processed: 0,
            revoked: 0,
            published: 0,
            lastStatusListId: null,
            error: null,
            createdAt: now,
            updatedAt: now,
            completedAt: null,
        };
        job.requested = await bulkRevocationEntries(
            this.mappings,
            job,
        ).getCount();
        await this.jobs.insert(job);
        await this.auditLog.record({
            tenantId,
            actionType: "bulk_revocation_created",
            actor,
            after: {
                id: job.id,
                filter,
                reason,
                ...(comment && { comment }),
                requested: job.requested,
            },
            requestMeta,
        });
        // run() never throws; the job continues in the background.
        void this.worker.run(job.id);
        return toDto(job);
    }

    /**
     * The tenant's jobs, newest first. A client limited to some credential
     * configurations sees only the jobs it created.
     */
    async list(
        tenantId: string,
        createdBy?: string,
    ): Promise<BulkRevocationDto[]> {
        const jobs = await this.jobs.find({
            where: {
                tenantId,
                ...(createdBy !== undefined && { actorId: createdBy }),
            },
            order: { createdAt: "DESC" },
            take: LIST_LIMIT,
        });
        return jobs.map(toDto);
    }

    /** @throws NotFoundException for a job of another tenant or not visible to the caller */
    async get(
        tenantId: string,
        id: string,
        createdBy?: string,
    ): Promise<BulkRevocationDto> {
        const job = await this.jobs.findOneBy({
            tenantId,
            id,
            ...(createdBy !== undefined && { actorId: createdBy }),
        });
        if (!job) {
            throw new NotFoundException(`Bulk revocation ${id} not found`);
        }
        return toDto(job);
    }
}

function toDto(job: BulkRevocationEntity): BulkRevocationDto {
    return {
        id: job.id,
        state: job.state,
        filter: job.filter,
        reason: job.reason,
        ...(job.comment && { comment: job.comment }),
        requested: job.requested,
        processed: job.processed,
        revoked: job.revoked,
        published: job.published,
        ...(job.error && { error: job.error }),
        createdByType: job.actorType,
        ...(job.actorId && { createdById: job.actorId }),
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString(),
        ...(job.completedAt && {
            completedAt: job.completedAt.toISOString(),
        }),
    };
}
