import { describe, expect, it, vi } from "vitest";
import { SessionNotFound } from "../../../../session/application/session-errors.js";
import { CredentialOutlivesSigningCertificate } from "../../../configuration/credentials/domain/signing-certificate-coverage.js";
import {
    DeferredApprovalRefused,
    DeferredTransactionChanged,
} from "../domain/deferred-approval.js";
import { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";
import type { DeferredTransactionData } from "../ports/deferred-transaction.repository.js";
import { CompleteDeferredCredential } from "./complete-deferred-credential.js";
import {
    ApproveDeferredCredential,
    RejectDeferredCredential,
} from "./decide-deferred-credential.js";
import { ListDeferredTransactions } from "./list-deferred-transactions.js";

const pending: DeferredTransactionData = {
    transactionId: "t-1",
    tenantId: "tenant-1",
    sessionId: "s-1",
    credentialConfigurationId: "pid",
    holderCnf: null,
    status: DeferredTransactionStatus.Pending,
    interval: 5,
    expiresAt: new Date("2030-01-01"),
    claims: { given_name: "Ada" },
    datasetDigest: "digest",
    approvalsRequired: 2,
    approvals: [],
    revision: 3,
};

const actor = (id: string) => ({ type: "user" as const, id });

function setup(transaction = pending) {
    const transactions = {
        findPending: vi.fn(async () => transaction),
        recordApprovals: vi.fn(async () => true),
        markRejected: vi.fn(async () => true),
        find: vi.fn(async () => ({
            ...transaction,
            status: DeferredTransactionStatus.Rejected,
        })),
        storeDataset: vi.fn(async () => true),
    };
    const sessions = {
        getForTenant: vi.fn(async () => ({ createdBy: "client:creator" })),
    };
    const issue = {
        execute: vi.fn(async (t: DeferredTransactionData) => ({
            ...t,
            status: DeferredTransactionStatus.Ready,
        })),
    };
    const decisions = { record: vi.fn(async () => undefined) };
    return {
        transactions,
        sessions,
        issue,
        decisions,
        approve: new ApproveDeferredCredential(
            transactions,
            sessions as never,
            issue,
            decisions,
            () => new Date("2026-12-01T00:00:00Z"),
        ),
        reject: new RejectDeferredCredential(
            transactions,
            sessions as never,
            decisions,
        ),
    };
}

describe("ApproveDeferredCredential", () => {
    it("records the first of two approvals at the read revision without issuing", async () => {
        const { approve, transactions, issue, decisions } = setup();
        const result = await approve.execute({
            tenantId: "tenant-1",
            transactionId: "t-1",
            datasetDigest: "digest",
            actor: actor("a"),
        });
        expect(result?.status).toBe(DeferredTransactionStatus.Pending);
        expect(transactions.recordApprovals).toHaveBeenCalledWith(
            "tenant-1",
            "t-1",
            3,
            [expect.objectContaining({ approver: "user:a" })],
        );
        expect(issue.execute).not.toHaveBeenCalled();
        expect(decisions.record).toHaveBeenCalledWith(
            expect.objectContaining({
                decision: "approved",
                datasetDigest: "digest",
                approvals: { given: 1, required: 2 },
                status: DeferredTransactionStatus.Pending,
            }),
        );
    });

    it("issues with the stored claims on the last approval", async () => {
        const claimsValidUntil = new Date("2027-01-01T00:00:00Z");
        const { approve, issue, decisions } = setup({
            ...pending,
            claimsValidUntil,
            approvals: [
                {
                    approver: "user:a",
                    approvedAt: "x",
                    datasetDigest: "digest",
                },
            ],
        });
        const result = await approve.execute({
            tenantId: "tenant-1",
            transactionId: "t-1",
            datasetDigest: "digest",
            actor: actor("b"),
        });
        expect(result?.status).toBe(DeferredTransactionStatus.Ready);
        expect(issue.execute).toHaveBeenCalledWith(
            expect.anything(),
            { given_name: "Ada" },
            claimsValidUntil,
        );
        // The completing approval is recorded, after the credential was issued.
        expect(decisions.record).toHaveBeenCalledWith(
            expect.objectContaining({
                decision: "approved",
                approvals: { given: 2, required: 2 },
                status: DeferredTransactionStatus.Ready,
            }),
        );
        expect(issue.execute.mock.invocationCallOrder[0]).toBeLessThan(
            decisions.record.mock.invocationCallOrder[0],
        );
    });

    it("refuses when another approval came first", async () => {
        const { approve, transactions, decisions } = setup();
        transactions.recordApprovals.mockResolvedValueOnce(false);
        await expect(
            approve.execute({
                tenantId: "tenant-1",
                transactionId: "t-1",
                datasetDigest: "digest",
                actor: actor("a"),
            }),
        ).rejects.toThrow("changed");
        expect(decisions.record).not.toHaveBeenCalled();
    });

    it("withdraws the last approval when the credential cannot be issued", async () => {
        const { approve, transactions, issue, decisions } = setup({
            ...pending,
            approvalsRequired: 1,
        });
        issue.execute.mockRejectedValueOnce(
            new CredentialOutlivesSigningCertificate("kc", 0, new Date(0)),
        );
        await expect(
            approve.execute({
                tenantId: "tenant-1",
                transactionId: "t-1",
                datasetDigest: "digest",
                actor: actor("a"),
            }),
        ).rejects.toBeInstanceOf(CredentialOutlivesSigningCertificate);
        expect(transactions.recordApprovals).toHaveBeenLastCalledWith(
            "tenant-1",
            "t-1",
            4,
            [],
        );
        // An approval that did not take effect is not recorded.
        expect(decisions.record).not.toHaveBeenCalled();
    });

    it("refuses an approver without identity", async () => {
        const { approve } = setup();
        await expect(
            approve.execute({
                tenantId: "tenant-1",
                transactionId: "t-1",
                datasetDigest: "digest",
                actor: { type: "system" },
            }),
        ).rejects.toBeInstanceOf(DeferredApprovalRefused);
    });

    it("treats a transaction outside the allow-list as missing", async () => {
        const { approve, transactions } = setup();
        await expect(
            approve.execute({
                tenantId: "tenant-1",
                transactionId: "t-1",
                datasetDigest: "digest",
                actor: actor("a"),
                allowedCredentialConfigurationIds: ["other"],
            }),
        ).resolves.toBeNull();
        expect(transactions.recordApprovals).not.toHaveBeenCalled();
    });
});

describe("RejectDeferredCredential", () => {
    it("rejects with the reason's wallet message and records the free text", async () => {
        const { reject, transactions, decisions } = setup();
        await reject.execute({
            tenantId: "tenant-1",
            transactionId: "t-1",
            reason: "subject_mismatch",
            text: "internal note",
            actor: actor("a"),
        });
        expect(transactions.markRejected).toHaveBeenCalledWith(
            "tenant-1",
            "t-1",
            expect.objectContaining({
                reason: "subject_mismatch",
                text: "internal note",
                decidedBy: "user:a",
                walletMessage: expect.not.stringContaining("internal"),
            }),
        );
        expect(decisions.record).toHaveBeenCalledWith(
            expect.objectContaining({
                decision: "rejected",
                reason: "subject_mismatch",
                text: "internal note",
            }),
        );
    });
});

describe("RejectDeferredCredential concurrency", () => {
    it("refuses when another decision came first and records nothing", async () => {
        const { reject, transactions, decisions } = setup();
        transactions.markRejected.mockResolvedValueOnce(false);
        await expect(
            reject.execute({
                tenantId: "tenant-1",
                transactionId: "t-1",
                reason: "other",
                actor: actor("a"),
            }),
        ).rejects.toBeInstanceOf(DeferredTransactionChanged);
        expect(decisions.record).not.toHaveBeenCalled();
    });
});

describe("CompleteDeferredCredential with approval", () => {
    it("stores the claims as dataset and does not issue", async () => {
        const { transactions, issue, sessions } = setup({
            ...pending,
            approvalsRequired: 0,
            datasetDigest: null,
            claims: null,
        });
        await new CompleteDeferredCredential(
            transactions,
            sessions as never,
            {
                approvalFor: async () => ({ fourEyes: true }),
                assertClaimsValid: async () => undefined,
            },
            issue,
            { execute: vi.fn(async () => undefined) },
        ).execute({
            tenantId: "tenant-1",
            transactionId: "t-1",
            claims: { given_name: "Bob" },
        });
        expect(issue.execute).not.toHaveBeenCalled();
        expect(transactions.storeDataset).toHaveBeenCalledWith(
            "tenant-1",
            "t-1",
            3,
            expect.objectContaining({
                claims: { given_name: "Bob" },
                approvalsRequired: 2,
                datasetDigest: expect.any(String),
            }),
        );
    });

    it("keeps requiring approval when the configuration dropped the rule", async () => {
        const { transactions, issue, sessions } = setup();
        await new CompleteDeferredCredential(
            transactions,
            sessions as never,
            {
                approvalFor: async () => null,
                assertClaimsValid: async () => undefined,
            },
            issue,
            { execute: vi.fn(async () => undefined) },
        ).execute({
            tenantId: "tenant-1",
            transactionId: "t-1",
            claims: {},
        });
        expect(issue.execute).not.toHaveBeenCalled();
        expect(transactions.storeDataset).toHaveBeenCalled();
    });
});

describe("deferred decisions without the session", () => {
    it("records a rejection when retention removed the session", async () => {
        const { reject, sessions, decisions } = setup();
        sessions.getForTenant.mockRejectedValueOnce(new SessionNotFound());
        await reject.execute({
            tenantId: "tenant-1",
            transactionId: "t-1",
            actor: actor("alice"),
            reason: "other",
        });
        expect(decisions.record).toHaveBeenCalledWith(
            expect.objectContaining({ decision: "rejected", reference: null }),
        );
    });
});

describe("CompleteDeferredCredential after a hold", () => {
    it("keeps requiring approval when the subject-binding check now lets the claims issue", async () => {
        const { transactions, issue, sessions } = setup();
        await new CompleteDeferredCredential(
            transactions,
            sessions as never,
            {
                approvalFor: async () => null,
                assertClaimsValid: async () => undefined,
            },
            issue,
            { execute: vi.fn(async () => ({ action: "issue" }) as never) },
        ).execute({
            tenantId: "tenant-1",
            transactionId: "t-1",
            claims: { given_name: "Bob" },
        });
        expect(issue.execute).not.toHaveBeenCalled();
        expect(transactions.storeDataset).toHaveBeenCalled();
    });
});

describe("ListDeferredTransactions", () => {
    const now = new Date("2026-12-01T12:00:00Z");

    it("limits a restricted caller to its configurations and converts ages", async () => {
        const list = vi.fn(async () => ({ items: [], total: 0 }));
        await new ListDeferredTransactions({ list }).execute({
            tenantId: "tenant-1",
            minAgeSeconds: 60,
            maxAgeSeconds: 3600,
            limit: 25,
            offset: 0,
            allowedCredentialConfigurationIds: ["pid"],
            now,
        });
        expect(list).toHaveBeenCalledWith(
            "tenant-1",
            expect.objectContaining({
                credentialConfigurationIds: ["pid"],
                createdBefore: new Date("2026-12-01T11:59:00Z"),
                createdAfter: new Date("2026-12-01T11:00:00Z"),
            }),
        );
    });

    it("returns nothing for a configuration outside the allow-list or an empty list", async () => {
        const list = vi.fn();
        const use = new ListDeferredTransactions({ list });
        await expect(
            use.execute({
                tenantId: "t",
                credentialConfigurationId: "other",
                allowedCredentialConfigurationIds: ["pid"],
                limit: 25,
                offset: 0,
            }),
        ).resolves.toEqual({ items: [], total: 0 });
        await expect(
            use.execute({
                tenantId: "t",
                allowedCredentialConfigurationIds: [],
                limit: 25,
                offset: 0,
            }),
        ).resolves.toEqual({ items: [], total: 0 });
        expect(list).not.toHaveBeenCalled();
    });
});
