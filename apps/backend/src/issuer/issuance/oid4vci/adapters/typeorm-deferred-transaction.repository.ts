import { InjectRepository } from "@nestjs/typeorm";
import {
    And,
    type FindOptionsWhere,
    In,
    IsNull,
    LessThan,
    LessThanOrEqual,
    MoreThan,
    MoreThanOrEqual,
    Not,
    Repository,
} from "typeorm";
import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import { validate as isUuid } from "uuid";
import type { DeferredApproval } from "../domain/deferred-approval.js";
import { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";
import { DeferredTransactionEntity } from "../entities/deferred-transaction.entity.js";
import type {
    DeferredDatasetUpdate,
    DeferredRejection,
    DeferredTransactionData,
    DeferredTransactionFilter,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";

/**
 * Transaction IDs are stored in a `uuid` column, and the deferred credential
 * endpoint passes the wallet's `transaction_id` as it is. PostgreSQL refuses
 * to compare a value that is not a UUID with that column, so such an ID is
 * treated as unknown without a query, as SQLite would answer it.
 */
export class TypeOrmDeferredTransactionRepository
    implements DeferredTransactionRepository
{
    constructor(
        @InjectRepository(DeferredTransactionEntity)
        private readonly repository: Repository<DeferredTransactionEntity>,
    ) {}

    async create(transaction: DeferredTransactionData): Promise<void> {
        await this.repository.save(this.repository.create(transaction));
    }

    async findPending(tenantId: string, transactionId: string) {
        return this.findByStatus(
            tenantId,
            transactionId,
            DeferredTransactionStatus.Pending,
        );
    }

    async find(tenantId: string, transactionId: string) {
        if (!isUuid(transactionId)) return null;
        return this.map(
            await this.repository.findOneBy({ tenantId, transactionId }),
        );
    }

    async markReady(
        tenantId: string,
        transactionId: string,
        credential: string,
        revision?: number,
    ) {
        // The dataset is no longer needed once the credential exists.
        return this.finish(tenantId, transactionId, revision, {
            status: DeferredTransactionStatus.Ready,
            credential,
            claims: null,
            claimsValidUntil: null,
        });
    }

    async markFailed(
        tenantId: string,
        transactionId: string,
        errorMessage: string,
        revision?: number,
    ) {
        return this.finish(tenantId, transactionId, revision, {
            status: DeferredTransactionStatus.Failed,
            errorMessage,
            claims: null,
            claimsValidUntil: null,
        });
    }

    /**
     * Writes the outcome of an issuance; with `revision` only to a
     * transaction still pending at it.
     */
    private async finish(
        tenantId: string,
        transactionId: string,
        revision: number | undefined,
        outcome: QueryDeepPartialEntity<DeferredTransactionEntity>,
    ): Promise<DeferredTransactionData | null> {
        const result = await this.repository.update(
            revision === undefined
                ? { tenantId, transactionId }
                : {
                      tenantId,
                      transactionId,
                      status: DeferredTransactionStatus.Pending,
                      revision,
                  },
            outcome,
        );
        if (revision !== undefined && (result.affected ?? 0) === 0) return null;
        const transaction = await this.find(tenantId, transactionId);
        if (!transaction) throw new Error("Deferred transaction disappeared");
        return transaction;
    }

    async markRetrieved(
        tenantId: string,
        transactionId: string,
    ): Promise<boolean> {
        if (!isUuid(transactionId)) return false;
        const result = await this.repository.update(
            {
                tenantId,
                transactionId,
                status: DeferredTransactionStatus.Ready,
            },
            { status: DeferredTransactionStatus.Retrieved },
        );
        return (result.affected ?? 0) > 0;
    }

    async list(tenantId: string, filter: DeferredTransactionFilter) {
        const where: FindOptionsWhere<DeferredTransactionEntity> = {
            tenantId,
        };
        if (filter.status) where.status = filter.status;
        if (filter.awaitingApproval) {
            where.status = DeferredTransactionStatus.Pending;
            where.approvalsRequired = MoreThan(0);
            where.datasetDigest = Not(IsNull());
        }
        if (filter.credentialConfigurationIds) {
            where.credentialConfigurationId = In([
                ...filter.credentialConfigurationIds,
            ]);
        }
        const created = [
            filter.createdAfter && MoreThanOrEqual(filter.createdAfter),
            filter.createdBefore && LessThanOrEqual(filter.createdBefore),
        ].filter((operator) => !!operator);
        if (created.length === 1) where.createdAt = created[0];
        if (created.length === 2) where.createdAt = And(...created);
        const [rows, total] = await this.repository.findAndCount({
            where,
            order: { createdAt: "DESC", transactionId: "ASC" },
            take: filter.limit,
            skip: filter.offset,
        });
        return {
            items: rows.map((row) => this.map(row) as DeferredTransactionData),
            total,
        };
    }

    async storeDataset(
        tenantId: string,
        transactionId: string,
        revision: number,
        dataset: DeferredDatasetUpdate,
    ): Promise<boolean> {
        if (!isUuid(transactionId)) return false;
        const result = await this.repository.update(
            {
                tenantId,
                transactionId,
                status: DeferredTransactionStatus.Pending,
                revision,
            },
            {
                // A JSON column; TypeORM's deep-partial type does not fit a record.
                claims: dataset.claims as QueryDeepPartialEntity<
                    Record<string, unknown>
                >,
                claimsValidUntil: dataset.claimsValidUntil,
                datasetDigest: dataset.datasetDigest,
                approvalsRequired: dataset.approvalsRequired,
                approvals: [],
                revision: revision + 1,
            },
        );
        return (result.affected ?? 0) > 0;
    }

    async recordApprovals(
        tenantId: string,
        transactionId: string,
        revision: number,
        approvals: DeferredApproval[],
    ): Promise<boolean> {
        if (!isUuid(transactionId)) return false;
        const result = await this.repository.update(
            {
                tenantId,
                transactionId,
                status: DeferredTransactionStatus.Pending,
                revision,
            },
            { approvals, revision: revision + 1 },
        );
        return (result.affected ?? 0) > 0;
    }

    async markRejected(
        tenantId: string,
        transactionId: string,
        rejection: DeferredRejection,
    ): Promise<boolean> {
        if (!isUuid(transactionId)) return false;
        const result = await this.repository.update(
            {
                tenantId,
                transactionId,
                status: DeferredTransactionStatus.Pending,
            },
            {
                status: DeferredTransactionStatus.Rejected,
                revision: () => '"revision" + 1',
                rejectionReason: rejection.reason,
                rejectionText: rejection.text ?? null,
                decidedBy: rejection.decidedBy,
                errorMessage: rejection.walletMessage,
                // The dataset is no longer needed once it will not be issued.
                claims: null,
                claimsValidUntil: null,
            },
        );
        return (result.affected ?? 0) > 0;
    }

    async markExpired(tenantId: string, transactionId: string): Promise<void> {
        if (!isUuid(transactionId)) return;
        await this.repository.update(
            { tenantId, transactionId },
            { status: DeferredTransactionStatus.Expired },
        );
    }

    async deleteExpired(now: Date): Promise<void> {
        await this.repository.delete({ expiresAt: LessThan(now) });
    }

    private async findByStatus(
        tenantId: string,
        transactionId: string,
        status: DeferredTransactionStatus,
    ) {
        if (!isUuid(transactionId)) return null;
        return this.map(
            await this.repository.findOneBy({
                tenantId,
                transactionId,
                status,
            }),
        );
    }

    private map(
        transaction: DeferredTransactionEntity | null,
    ): DeferredTransactionData | null {
        if (!transaction) return null;
        return {
            transactionId: transaction.transactionId,
            tenantId: transaction.tenantId,
            sessionId: transaction.sessionId,
            credentialConfigurationId: transaction.credentialConfigurationId,
            issuanceSetId: transaction.issuanceSetId,
            holderCnf: transaction.holderCnf,
            walletUnit: transaction.walletUnit,
            status: transaction.status,
            credential: transaction.credential,
            errorMessage: transaction.errorMessage,
            interval: transaction.interval,
            expiresAt: transaction.expiresAt,
            createdAt: transaction.createdAt,
            claims: transaction.claims,
            claimsValidUntil: transaction.claimsValidUntil,
            datasetDigest: transaction.datasetDigest,
            approvalsRequired: transaction.approvalsRequired,
            approvals: transaction.approvals ?? [],
            revision: transaction.revision,
            checks: transaction.checks,
            rejectionReason: transaction.rejectionReason,
            rejectionText: transaction.rejectionText,
            decidedBy: transaction.decidedBy,
        };
    }
}
