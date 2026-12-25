import { describe, expect, it, vi } from "vitest";
import { DeferredDecisionRecorder } from "./deferred-decision-recorder.js";

const base = {
    tenantId: "tenant-1",
    transactionId: "t-1",
    sessionId: "s-1",
    reference: "case-1",
    credentialConfigurationId: "pid",
    actor: { type: "user" as const, id: "alice", display: "Alice" },
    datasetDigest: "digest",
};

function recorder() {
    const auditLog = { record: vi.fn(async () => undefined) };
    const events = {
        recordQuietly: vi.fn(async () => undefined),
        keyedDigest: vi.fn(
            async (tenantId: string, value: unknown) =>
                `keyed:${tenantId}:${value}`,
        ),
    };
    const transactionEvents = { publish: vi.fn(async () => undefined) };
    return {
        auditLog,
        events,
        transactionEvents,
        log: new DeferredDecisionRecorder(
            auditLog as never,
            events,
            transactionEvents,
        ),
    };
}

describe("DeferredDecisionRecorder", () => {
    it("records an approval in the audit log and the event register", async () => {
        const { auditLog, events, log } = recorder();
        await log.record({
            ...base,
            decision: "approved",
            approvals: { given: 1, required: 2 },
        });
        expect(auditLog.record).toHaveBeenCalledWith(
            expect.objectContaining({
                actionType: "deferred_transaction_approved",
                actor: base.actor,
                after: expect.objectContaining({ datasetDigest: "digest" }),
            }),
        );
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant-1",
            sessionId: "s-1",
            reference: "case-1",
            type: "deferred.approved",
            details: {
                transactionId: "t-1",
                credentialConfigurationId: "pid",
                datasetDigest: "keyed:tenant-1:digest",
                approvalsGiven: 1,
                approvalsRequired: 2,
            },
        });
    });

    it("records a rejection with its code, but not the actor or the free text, in the register", async () => {
        const { auditLog, events, log } = recorder();
        await log.record({
            ...base,
            decision: "rejected",
            reason: "subject_mismatch",
            text: "Name differs from the PID",
        });
        expect(auditLog.record).toHaveBeenCalledWith(
            expect.objectContaining({
                actionType: "deferred_transaction_rejected",
                after: expect.objectContaining({
                    reason: "subject_mismatch",
                    text: "Name differs from the PID",
                }),
            }),
        );
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant-1",
            sessionId: "s-1",
            reference: "case-1",
            type: "deferred.rejected",
            outcome: "failure",
            details: {
                transactionId: "t-1",
                credentialConfigurationId: "pid",
                datasetDigest: "keyed:tenant-1:digest",
                reason: "subject_mismatch",
            },
        });
    });

    it("records the decision without the digest when it cannot be keyed", async () => {
        const { events, log } = recorder();
        events.keyedDigest.mockRejectedValue(new Error("no key"));
        await log.record({ ...base, decision: "approved" });
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "deferred.approved",
                details: {
                    transactionId: "t-1",
                    credentialConfigurationId: "pid",
                },
            }),
        );
    });

    it("reports each decision to the webhooks, without the actor or the free text", async () => {
        const { transactionEvents, log } = recorder();
        await log.record({
            ...base,
            decision: "approved",
            approvals: { given: 1, required: 2 },
            status: "pending",
        });
        await log.record({
            ...base,
            decision: "rejected",
            reason: "subject_mismatch",
            text: "Name differs from the PID",
        });
        const reported = {
            tenantId: "tenant-1",
            sessionId: "s-1",
            transactionId: "t-1",
            credentialConfigurationId: "pid",
            changedAt: expect.any(Date),
        };
        expect(transactionEvents.publish.mock.calls).toEqual([
            [
                {
                    ...reported,
                    change: "approved",
                    approvals: { given: 1, required: 2 },
                    status: "pending",
                },
            ],
            [{ ...reported, change: "rejected", reason: "subject_mismatch" }],
        ]);
    });
});
