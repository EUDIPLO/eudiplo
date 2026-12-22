import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { beforeEach, describe, expect, it } from "vitest";
import { ClientEntity } from "../../src/auth/client/entities/client.entity.js";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { TypeOrmDeferredTransactionRepository } from "../../src/issuer/issuance/oid4vci/adapters/typeorm-deferred-transaction.repository.js";
import { DeferredTransactionStatus } from "../../src/issuer/issuance/oid4vci/domain/deferred-transaction-status.js";
import { DeferredTransactionEntity } from "../../src/issuer/issuance/oid4vci/entities/deferred-transaction.entity.js";
import type { DeferredTransactionData } from "../../src/issuer/issuance/oid4vci/ports/deferred-transaction.repository.js";

export const deferredTransactionEntities = [
    TenantEntity,
    ClientEntity,
    DeferredTransactionEntity,
];

const tenantId = "deferred-contract";
const otherTenant = "deferred-contract-other";

/**
 * The approval queue's queries and its revision-guarded writes, which must
 * behave the same on SQLite and PostgreSQL: conditional updates that report
 * whether they applied, the raw revision increment of a rejection, the list
 * filters and the encrypted dataset.
 */
export function deferredTransactionRepositoryContract(
    getDataSource: () => DataSource,
) {
    describe("deferred transaction repository", () => {
        const repository = () =>
            new TypeOrmDeferredTransactionRepository(
                getDataSource().getRepository(DeferredTransactionEntity),
            );

        async function create(
            overrides: Partial<DeferredTransactionData> = {},
        ): Promise<string> {
            const transactionId = randomUUID();
            await repository().create({
                transactionId,
                tenantId,
                sessionId: randomUUID(),
                credentialConfigurationId: "pid",
                holderCnf: null,
                status: DeferredTransactionStatus.Pending,
                interval: 5,
                expiresAt: new Date(Date.now() + 3_600_000),
                ...overrides,
            });
            return transactionId;
        }

        /** Sets the creation time, which the age filters compare. */
        async function createdAt(transactionId: string, at: Date) {
            await getDataSource()
                .createQueryBuilder()
                .update(DeferredTransactionEntity)
                .set({ createdAt: at })
                .where({ transactionId })
                .execute();
        }

        const dataset = {
            claims: { given_name: "Ada" },
            claimsValidUntil: new Date("2027-06-30T23:59:59Z") as Date | null,
            datasetDigest: "digest-1",
            approvalsRequired: 2,
        };

        beforeEach(async () => {
            const db = getDataSource();
            await db.getRepository(DeferredTransactionEntity).clear();
            await db
                .getRepository(TenantEntity)
                .save([{ id: tenantId }, { id: otherTenant }]);
        });

        it("stores the dataset encrypted and reads it back", async () => {
            const id = await create({ ...dataset, approvals: [] });
            const [raw] = await getDataSource().query(
                `SELECT "claims" FROM "deferred_transaction_entity" WHERE "transactionId" = '${id}'`,
            );
            expect(String(raw.claims)).not.toContain("Ada");
            await expect(
                repository().find(tenantId, id),
            ).resolves.toMatchObject({
                claims: { given_name: "Ada" },
                datasetDigest: "digest-1",
                approvalsRequired: 2,
                approvals: [],
                revision: 0,
            });
        });

        it("stores a dataset only at the revision it read, and drops the approvals given", async () => {
            const id = await create();
            const transactions = repository();
            await transactions.recordApprovals(tenantId, id, 0, [
                { approver: "user:a", approvedAt: "x", datasetDigest: "old" },
            ]);

            await expect(
                transactions.storeDataset(tenantId, id, 0, dataset),
            ).resolves.toBe(false);
            await expect(
                transactions.storeDataset(tenantId, id, 1, dataset),
            ).resolves.toBe(true);
            await expect(
                transactions.find(tenantId, id),
            ).resolves.toMatchObject({
                claims: { given_name: "Ada" },
                claimsValidUntil: dataset.claimsValidUntil,
                approvals: [],
                revision: 2,
            });
            // A new dataset without an end of validity drops the earlier one.
            await transactions.storeDataset(tenantId, id, 2, {
                ...dataset,
                claimsValidUntil: null,
            });
            expect(
                (await transactions.find(tenantId, id))?.claimsValidUntil,
            ).toBeNull();
            // Another tenant's transaction is untouched.
            await expect(
                transactions.storeDataset(otherTenant, id, 3, dataset),
            ).resolves.toBe(false);
        });

        it("counts only one of two approvals at the same revision", async () => {
            const id = await create(dataset);
            const transactions = repository();
            const results = await Promise.all([
                transactions.recordApprovals(tenantId, id, 0, [
                    { approver: "user:a", approvedAt: "x", datasetDigest: "d" },
                ]),
                transactions.recordApprovals(tenantId, id, 0, [
                    { approver: "user:b", approvedAt: "x", datasetDigest: "d" },
                ]),
            ]);
            expect(results.filter(Boolean)).toHaveLength(1);
            const stored = await transactions.find(tenantId, id);
            expect(stored?.approvals).toHaveLength(1);
            expect(stored?.revision).toBe(1);
        });

        it("marks ready only while pending at the revision, and clears the dataset", async () => {
            const id = await create(dataset);
            const transactions = repository();
            // A new dataset moved the revision; the transaction stays pending.
            await transactions.storeDataset(tenantId, id, 0, dataset);
            await expect(
                transactions.markReady(tenantId, id, "credential", 0),
            ).resolves.toBeNull();
            await expect(
                transactions.find(tenantId, id),
            ).resolves.toMatchObject({
                status: DeferredTransactionStatus.Pending,
                credential: null,
            });

            await expect(
                transactions.markReady(tenantId, id, "credential", 1),
            ).resolves.toMatchObject({
                status: DeferredTransactionStatus.Ready,
                credential: "credential",
                claims: null,
                claimsValidUntil: null,
            });
        });

        it("marks failed only while pending at the revision", async () => {
            const id = await create(dataset);
            const transactions = repository();
            await expect(
                transactions.markFailed(tenantId, id, "ended", 5),
            ).resolves.toBeNull();
            await expect(
                transactions.markFailed(tenantId, id, "ended", 0),
            ).resolves.toMatchObject({
                status: DeferredTransactionStatus.Failed,
                errorMessage: "ended",
                claims: null,
                claimsValidUntil: null,
            });
        });

        it("rejects once, raises the revision, and keeps a later issuance from overwriting it", async () => {
            const id = await create(dataset);
            const transactions = repository();
            const rejection = {
                reason: "subject_mismatch" as const,
                text: "Surname differs",
                decidedBy: "user:a",
                walletMessage: "The attributes do not belong to the subject",
            };
            await expect(
                transactions.markRejected(tenantId, id, rejection),
            ).resolves.toBe(true);
            await expect(
                transactions.find(tenantId, id),
            ).resolves.toMatchObject({
                status: DeferredTransactionStatus.Rejected,
                rejectionReason: "subject_mismatch",
                rejectionText: "Surname differs",
                decidedBy: "user:a",
                errorMessage: rejection.walletMessage,
                claims: null,
                claimsValidUntil: null,
                revision: 1,
            });
            await expect(
                transactions.markRejected(tenantId, id, rejection),
            ).resolves.toBe(false);
            await expect(
                transactions.markReady(tenantId, id, "credential", 0),
            ).resolves.toBeNull();
            await expect(
                transactions.markReady(tenantId, id, "credential", 1),
            ).resolves.toBeNull();
        });

        describe("list", () => {
            const now = Date.now();
            let waiting: string;
            let waitingOld: string;
            let forClaims: string;
            let otherConfig: string;
            let rejected: string;

            beforeEach(async () => {
                waiting = await create(dataset);
                waitingOld = await create(dataset);
                forClaims = await create();
                otherConfig = await create({
                    ...dataset,
                    credentialConfigurationId: "membership",
                });
                rejected = await create(dataset);
                await repository().markRejected(tenantId, rejected, {
                    reason: "other",
                    decidedBy: "user:a",
                    walletMessage: "The request was rejected",
                });
                await create({ ...dataset, tenantId: otherTenant });
                await createdAt(waiting, new Date(now - 60_000));
                await createdAt(waitingOld, new Date(now - 7_200_000));
                await createdAt(forClaims, new Date(now - 120_000));
                await createdAt(otherConfig, new Date(now - 180_000));
                await createdAt(rejected, new Date(now - 240_000));
            });

            const ids = (page: { items: DeferredTransactionData[] }) =>
                page.items.map((item) => item.transactionId);

            it("lists the tenant's transactions newest first, with the total", async () => {
                const page = await repository().list(tenantId, {
                    limit: 2,
                    offset: 0,
                });
                expect(page.total).toBe(5);
                expect(ids(page)).toEqual([waiting, forClaims]);
                const next = await repository().list(tenantId, {
                    limit: 2,
                    offset: 2,
                });
                expect(ids(next)).toEqual([otherConfig, rejected]);
            });

            it("filters by status and by awaiting approval", async () => {
                const rejectedPage = await repository().list(tenantId, {
                    status: DeferredTransactionStatus.Rejected,
                    limit: 10,
                    offset: 0,
                });
                expect(ids(rejectedPage)).toEqual([rejected]);
                const awaiting = await repository().list(tenantId, {
                    awaitingApproval: true,
                    limit: 10,
                    offset: 0,
                });
                expect(ids(awaiting)).toEqual([
                    waiting,
                    otherConfig,
                    waitingOld,
                ]);
            });

            it("filters by credential configuration and by age", async () => {
                const configs = await repository().list(tenantId, {
                    credentialConfigurationIds: ["membership"],
                    limit: 10,
                    offset: 0,
                });
                expect(ids(configs)).toEqual([otherConfig]);

                const between = await repository().list(tenantId, {
                    createdBefore: new Date(now - 90_000),
                    createdAfter: new Date(now - 200_000),
                    limit: 10,
                    offset: 0,
                });
                expect(ids(between)).toEqual([forClaims, otherConfig]);

                const older = await repository().list(tenantId, {
                    createdBefore: new Date(now - 3_600_000),
                    limit: 10,
                    offset: 0,
                });
                expect(ids(older)).toEqual([waitingOld]);
            });
        });
    });
}
