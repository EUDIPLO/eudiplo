import { describe, expect, it, vi } from "vitest";
import { EVENT_REASONS } from "../../../../event-register/domain/event-reasons.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type { CheckSubjectBinding } from "../../../configuration/credentials/application/check-subject-binding.js";
import { CredentialLifetimeExhausted } from "../../../configuration/credentials/domain/maintenance-period.js";
import { CredentialOutlivesSigningCertificate } from "../../../configuration/credentials/domain/signing-certificate-coverage.js";
import { SubjectBindingRejected } from "../../../configuration/credentials/domain/subject-binding.js";
import { DeferredTransactionChanged } from "../domain/deferred-approval.js";
import { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";
import type {
    DeferredCredentialIssuer,
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";
import {
    type DeferredTransactionEvents,
    NO_DEFERRED_TRANSACTION_EVENTS,
} from "../ports/deferred-transaction-events.js";
import {
    CompleteDeferredCredential,
    CompletedClaimsNoLongerValid,
} from "./complete-deferred-credential.js";
import { FailDeferredCredential } from "./fail-deferred-credential.js";
import { IssueDeferredCredential } from "./issue-deferred-credential.js";

/** Completion of a configuration without approval, as before #1748. */
function completeWith(
    repository: Pick<DeferredTransactionRepository, "findPending"> &
        Partial<DeferredTransactionRepository>,
    sessions: { getForTenant: (...args: never[]) => unknown },
    issuer: DeferredCredentialIssuer,
    subjectBinding: Pick<CheckSubjectBinding, "execute"> = noSubjectBinding,
    events: EventRecorder = NO_EVENTS,
    transactionEvents: DeferredTransactionEvents = NO_DEFERRED_TRANSACTION_EVENTS,
): CompleteDeferredCredential {
    return new CompleteDeferredCredential(
        repository as DeferredTransactionRepository,
        sessions as never,
        {
            approvalFor: async () => null,
            assertClaimsValid: async () => undefined,
        },
        new IssueDeferredCredential(
            repository as DeferredTransactionRepository,
            sessions as never,
            issuer,
            { releaseUnissuedEntries: async () => undefined },
            events,
            transactionEvents,
        ),
        subjectBinding,
        events,
        transactionEvents,
    );
}

const noSubjectBinding = { execute: vi.fn(async () => undefined) };

const transaction: DeferredTransactionData = {
    transactionId: "transaction-1",
    tenantId: "tenant-1",
    sessionId: "session-1",
    credentialConfigurationId: "credential-1",
    holderCnf: { kty: "EC", crv: "P-256" },
    walletUnit: {
        statusUri: "https://wp.example/wua-status",
        statusIdx: 7,
        certificates: ["leaf"],
    },
    status: DeferredTransactionStatus.Pending,
    interval: 5,
    expiresAt: new Date("2026-09-28T00:00:00.000Z"),
};

describe("deferred credential lifecycle", () => {
    it("issues and marks a pending transaction ready", async () => {
        const markReady = vi.fn(async () => ({
            ...transaction,
            status: DeferredTransactionStatus.Ready,
            credential: "credential-jwt",
        }));
        const repository: Pick<
            DeferredTransactionRepository,
            "findPending" | "markReady" | "markFailed"
        > = {
            findPending: vi.fn(async () => transaction),
            markReady,
            markFailed: vi.fn(),
        };
        const session = {
            id: "session-1",
            tenantId: "tenant-1",
        } as SessionData;
        const issuer: DeferredCredentialIssuer = {
            issue: vi.fn(async () => "credential-jwt"),
        };
        const sessions = { getForTenant: vi.fn(async () => session) };

        const result = await completeWith(repository, sessions, issuer).execute(
            {
                tenantId: "tenant-1",
                transactionId: "transaction-1",
                claims: { given_name: "Ada" },
                validUntil: new Date("2027-06-30T12:00:00Z"),
            },
        );

        expect(result?.status).toBe(DeferredTransactionStatus.Ready);
        expect(issuer.issue).toHaveBeenCalledWith(
            "credential-1",
            transaction.holderCnf,
            session,
            { given_name: "Ada" },
            undefined,
            transaction.walletUnit,
            [],
            new Date("2027-06-30T12:00:00Z"),
        );
        expect(markReady).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            "credential-jwt",
            0,
        );
    });

    it("releases the status entry of a credential that could not be stored", async () => {
        const entry = { uri: "https://issuer/status-management/l1", idx: 3 };
        const release = {
            releaseUnissuedEntries: vi.fn(async () => undefined),
        };
        const session = {
            id: "session-1",
            tenantId: "tenant-1",
        } as SessionData;
        const issuer: DeferredCredentialIssuer = {
            issue: vi.fn(async (...args: unknown[]) => {
                (args[6] as unknown[]).push(entry);
                return "credential-jwt";
            }),
        };
        // Rejected at the same moment: the credential is not stored.
        const markReady = vi.fn(async () => null);
        const useCase = new IssueDeferredCredential(
            {
                markReady,
                markFailed: vi.fn(),
            } as unknown as DeferredTransactionRepository,
            { getForTenant: vi.fn(async () => session) } as never,
            issuer,
            release,
        );

        await expect(
            useCase.execute(transaction, { given_name: "Ada" }),
        ).rejects.toBeInstanceOf(DeferredTransactionChanged);
        expect(release.releaseUnissuedEntries).toHaveBeenCalledExactlyOnceWith(
            session,
            [entry],
        );
    });

    it("issues a transaction without a holder key bound to no key", async () => {
        const unbound = { ...transaction, holderCnf: null, walletUnit: null };
        const markReady = vi.fn(async () => ({
            ...unbound,
            status: DeferredTransactionStatus.Ready,
            credential: "unbound-jwt",
        }));
        const session = {
            id: "session-1",
            tenantId: "tenant-1",
        } as SessionData;
        const issuer: DeferredCredentialIssuer = {
            issue: vi.fn(async () => "unbound-jwt"),
        };

        await completeWith(
            { findPending: vi.fn(async () => unbound), markReady },
            { getForTenant: vi.fn(async () => session) },
            issuer,
            noSubjectBinding,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
        });

        expect(issuer.issue).toHaveBeenCalledWith(
            "credential-1",
            undefined,
            session,
            {},
            undefined,
            undefined,
            [],
            undefined,
        );
        expect(markReady).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            "unbound-jwt",
            0,
        );
    });

    it("does not issue when the transaction is not pending", async () => {
        const issuer: DeferredCredentialIssuer = {
            issue: vi.fn(async () => "credential-jwt"),
        };
        const repository: Pick<
            DeferredTransactionRepository,
            "findPending" | "markReady" | "markFailed"
        > = {
            findPending: vi.fn(async () => null),
            markReady: vi.fn(),
            markFailed: vi.fn(),
        };
        const result = await completeWith(
            repository,
            { getForTenant: vi.fn() },
            issuer,
            noSubjectBinding,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "missing",
            claims: {},
        });

        expect(result).toBeNull();
        expect(issuer.issue).not.toHaveBeenCalled();
    });

    it("fails the transaction when the maintenance period of its attestations has ended", async () => {
        const markFailed = vi.fn(async () => ({
            ...transaction,
            status: DeferredTransactionStatus.Failed,
        }));
        const repository: Pick<
            DeferredTransactionRepository,
            "findPending" | "markReady" | "markFailed"
        > = {
            findPending: vi.fn(async () => transaction),
            markReady: vi.fn(),
            markFailed,
        };
        const issuer: DeferredCredentialIssuer = {
            issue: vi.fn(async () => {
                throw new CredentialLifetimeExhausted("key");
            }),
        };

        const result = await completeWith(
            repository,
            { getForTenant: vi.fn(async () => ({}) as SessionData) },
            issuer,
            noSubjectBinding,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
        });

        expect(result?.status).toBe(DeferredTransactionStatus.Failed);
        expect(markFailed).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            expect.stringContaining("key_storage_status.exp"),
            0,
        );
        expect(repository.markReady).not.toHaveBeenCalled();
    });

    it("leaves the transaction pending when the credential would outlive its signing certificate", async () => {
        const repository: Pick<
            DeferredTransactionRepository,
            "findPending" | "markReady" | "markFailed"
        > = {
            findPending: vi.fn(async () => transaction),
            markReady: vi.fn(),
            markFailed: vi.fn(),
        };
        const error = new CredentialOutlivesSigningCertificate(
            "attestation",
            1_800_003_600,
            new Date(1_800_000_000_000),
        );
        const issuer: DeferredCredentialIssuer = {
            issue: vi.fn(async () => {
                throw error;
            }),
        };

        await expect(
            completeWith(
                repository,
                { getForTenant: vi.fn(async () => ({}) as SessionData) },
                issuer,
                noSubjectBinding,
            ).execute({
                tenantId: "tenant-1",
                transactionId: "transaction-1",
                claims: {},
            }),
        ).rejects.toBe(error);

        expect(repository.markFailed).not.toHaveBeenCalled();
        expect(repository.markReady).not.toHaveBeenCalled();
    });

    it("uses the existing failure message or the default", async () => {
        const markFailed = vi.fn(async () => ({
            ...transaction,
            status: DeferredTransactionStatus.Failed,
            errorMessage: "Identity verification failed",
        }));
        const repository: Pick<
            DeferredTransactionRepository,
            "find" | "markFailed"
        > = {
            find: vi.fn(async () => transaction),
            markFailed,
        };

        await new FailDeferredCredential(repository).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            errorMessage: "Identity verification failed",
        });
        expect(markFailed).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            "Identity verification failed",
        );

        await new FailDeferredCredential(repository).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
        });
        expect(markFailed).toHaveBeenLastCalledWith(
            "tenant-1",
            "transaction-1",
            "Transaction marked as failed",
        );
    });

    it.each([[[]], [["other-credential"]]])(
        "treats a transaction outside the caller's allow-list %j as missing",
        async (allowed) => {
            const issuer: DeferredCredentialIssuer = { issue: vi.fn() };
            const repository = {
                find: vi.fn(async () => transaction),
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(),
                markFailed: vi.fn(),
            };

            await expect(
                completeWith(
                    repository,
                    { getForTenant: vi.fn() },
                    issuer,
                    noSubjectBinding,
                ).execute({
                    tenantId: "tenant-1",
                    transactionId: "transaction-1",
                    claims: {},
                    allowedCredentialConfigurationIds: allowed,
                }),
            ).resolves.toBeNull();
            await expect(
                new FailDeferredCredential(repository).execute({
                    tenantId: "tenant-1",
                    transactionId: "transaction-1",
                    allowedCredentialConfigurationIds: allowed,
                }),
            ).resolves.toBeNull();
            expect(issuer.issue).not.toHaveBeenCalled();
            expect(repository.markReady).not.toHaveBeenCalled();
            expect(repository.markFailed).not.toHaveBeenCalled();
        },
    );
});

describe("deferred completion subject binding", () => {
    const session = { id: "session-1", tenantId: "tenant-1" } as SessionData;
    const record = {
        credentialConfigurationId: "credential-1",
        stage: "deferred_completion" as const,
        checkedAt: "2026-12-01T00:00:00.000Z",
        fields: [
            {
                presented: ["family_name"],
                source: ["surname"],
                result: "mismatch" as const,
            },
        ],
    };
    function fixture(binding: { execute: ReturnType<typeof vi.fn> }) {
        const repository = {
            findPending: vi.fn(async () => transaction),
            markReady: vi.fn(async () => ({
                ...transaction,
                status: DeferredTransactionStatus.Ready,
            })),
            markFailed: vi.fn(async () => ({
                ...transaction,
                status: DeferredTransactionStatus.Failed,
            })),
            storeDataset: vi.fn(async () => true),
        };
        const issuer: DeferredCredentialIssuer = {
            issue: vi.fn(async () => "credential-jwt"),
        };
        return {
            repository,
            issuer,
            useCase: completeWith(
                repository,
                { getForTenant: vi.fn(async () => session) },
                issuer,
                binding,
            ),
        };
    }

    it("refuses claims for another session and keeps the transaction pending", async () => {
        const binding = { execute: vi.fn() };
        const f = fixture(binding);
        await expect(
            f.useCase.execute({
                tenantId: "tenant-1",
                transactionId: "transaction-1",
                claims: {},
                session: "session-2",
            }),
        ).rejects.toMatchObject({ name: "SubjectBindingSessionMismatch" });
        expect(binding.execute).not.toHaveBeenCalled();
        expect(f.repository.markFailed).not.toHaveBeenCalled();
        expect(f.repository.markReady).not.toHaveBeenCalled();
    });

    it("checks the completed claims with the session the caller named", async () => {
        const binding = {
            execute: vi.fn(async () => ({
                ...record,
                outcome: "match",
                action: "issue",
            })),
        };
        const f = fixture(binding);
        const result = await f.useCase.execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: { surname: "Doe" },
            session: "session-1",
        });
        expect(result?.status).toBe(DeferredTransactionStatus.Ready);
        expect(binding.execute).toHaveBeenCalledWith({
            session,
            credentialConfigurationId: "credential-1",
            claims: { surname: "Doe" },
            stage: "deferred_completion",
            sourceAnswer: { session: "session-1" },
        });
    });

    it("fails the transaction with the coded reason when the check rejects", async () => {
        const binding = {
            execute: vi.fn(async () => {
                throw new SubjectBindingRejected({
                    ...record,
                    outcome: "mismatch",
                    action: "reject",
                });
            }),
        };
        const f = fixture(binding);
        const result = await f.useCase.execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
            session: "session-1",
        });
        expect(result?.status).toBe(DeferredTransactionStatus.Failed);
        expect(f.repository.markFailed).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            "subject_binding_mismatch: Subject binding mismatch",
            0,
        );
        expect(f.issuer.issue).not.toHaveBeenCalled();
    });

    it("holds the claims for approval when the check defers", async () => {
        const binding = {
            execute: vi.fn(async () => ({
                ...record,
                outcome: "mismatch",
                action: "defer",
            })),
        };
        const f = fixture(binding);
        const result = await f.useCase.execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: { surname: "Doe" },
            session: "session-1",
        });
        expect(result?.status).toBe(DeferredTransactionStatus.Pending);
        expect(f.repository.storeDataset).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            0,
            expect.objectContaining({
                claims: { surname: "Doe" },
                approvalsRequired: 1,
            }),
        );
        expect(f.repository.markFailed).not.toHaveBeenCalled();
        expect(f.issuer.issue).not.toHaveBeenCalled();
    });
});

describe("deferred credential lifecycle in the event register", () => {
    const recorder = () => ({
        record: vi.fn(async () => undefined),
        recordQuietly: vi.fn(async () => undefined),
        keyedDigest: vi.fn(async () => ""),
    });
    const session = {
        id: "session-1",
        tenantId: "tenant-1",
        reference: "case-1",
    } as SessionData;
    const details = {
        transactionId: "transaction-1",
        credentialConfigurationId: "credential-1",
    };

    it("records a completed transaction", async () => {
        const events = recorder();
        await completeWith(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(async () => transaction),
                markFailed: vi.fn(),
            },
            { getForTenant: vi.fn(async () => session) },
            { issue: vi.fn(async () => "credential-jwt") },
            noSubjectBinding,
            events,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
        });
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant-1",
            sessionId: "session-1",
            reference: "case-1",
            type: "deferred.completed",
            details,
        });
    });

    it("refuses claims that are no longer valid and leaves the transaction pending", async () => {
        const markFailed = vi.fn();
        const issue = vi.fn();
        await expect(
            completeWith(
                {
                    findPending: vi.fn(async () => transaction),
                    markReady: vi.fn(),
                    markFailed,
                },
                { getForTenant: vi.fn(async () => session) },
                { issue },
                noSubjectBinding,
                recorder(),
            ).execute({
                tenantId: "tenant-1",
                transactionId: "transaction-1",
                claims: {},
                validUntil: new Date("2020-01-01T00:00:00Z"),
            }),
        ).rejects.toBeInstanceOf(CompletedClaimsNoLongerValid);
        expect(issue).not.toHaveBeenCalled();
        expect(markFailed).not.toHaveBeenCalled();
    });

    it("records a transaction that failed because the attestations ended", async () => {
        const events = recorder();
        await completeWith(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(),
                markFailed: vi.fn(async () => transaction),
            },
            { getForTenant: vi.fn(async () => session) },
            {
                issue: vi.fn(async () => {
                    throw new CredentialLifetimeExhausted("key");
                }),
            },
            noSubjectBinding,
            events,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
        });
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "deferred.failed",
                outcome: "failure",
                details,
            }),
        );
    });

    it("records a transaction that failed because the data is no longer valid", async () => {
        const events = recorder();
        await completeWith(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(),
                markFailed: vi.fn(async () => transaction),
            },
            { getForTenant: vi.fn(async () => session) },
            {
                issue: vi.fn(async () => {
                    throw new CredentialLifetimeExhausted("source");
                }),
            },
            noSubjectBinding,
            events,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
        });
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "deferred.failed",
                reason: expect.stringContaining("valid_until"),
                outcome: "failure",
                details,
            }),
        );
    });

    it("records a transaction that failed the subject-binding check, once", async () => {
        const events = recorder();
        const markFailed = vi
            .fn()
            .mockResolvedValueOnce(transaction)
            .mockResolvedValueOnce(null);
        const useCase = completeWith(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(),
                markFailed,
            },
            { getForTenant: vi.fn(async () => session) },
            { issue: vi.fn() },
            {
                execute: vi.fn(async () => {
                    throw new SubjectBindingRejected({
                        credentialConfigurationId: "credential-1",
                        stage: "deferred_completion",
                        outcome: "mismatch",
                        action: "reject",
                        checkedAt: "2026-12-01T00:00:00.000Z",
                        fields: [
                            {
                                presented: ["family_name"],
                                source: ["surname"],
                                result: "mismatch",
                            },
                        ],
                    });
                }),
            },
            events,
        );
        const input = {
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
            session: "session-1",
        };
        await useCase.execute(input);
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant-1",
            sessionId: "session-1",
            reference: "case-1",
            type: "deferred.failed",
            outcome: "failure",
            reason: "subject_binding_mismatch: Subject binding mismatch",
            details,
        });
        // No longer pending (failed in parallel): nothing more is recorded.
        await expect(useCase.execute(input)).rejects.toBeInstanceOf(
            DeferredTransactionChanged,
        );
        expect(events.recordQuietly).toHaveBeenCalledOnce();
    });

    it("completes a transaction whose caller names its session when there is no rule", async () => {
        const result = await completeWith(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(async () => ({
                    ...transaction,
                    status: DeferredTransactionStatus.Ready,
                })),
                markFailed: vi.fn(),
            },
            { getForTenant: vi.fn(async () => session) },
            { issue: vi.fn(async () => "credential-jwt") },
            noSubjectBinding,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
            session: "session-1",
        });
        expect(result?.status).toBe(DeferredTransactionStatus.Ready);
    });

    it("records an operator's failure, but nothing for an unknown transaction", async () => {
        const events = recorder();
        const markFailed = vi
            .fn()
            .mockResolvedValueOnce(transaction)
            .mockResolvedValueOnce(null);
        const useCase = new FailDeferredCredential(
            { find: vi.fn(async () => transaction), markFailed },
            events,
        );
        await useCase.execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            errorMessage: "Document check failed",
        });
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "deferred.failed",
                outcome: "failure",
                reason: "The transaction was marked as failed",
                diagnosis: "Document check failed",
                details,
            }),
        );
        // The transaction and the wallet's answer keep the operator's text.
        expect(markFailed).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            "Document check failed",
        );
        await useCase.execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
        });
        expect(events.recordQuietly).toHaveBeenCalledOnce();
    });

    it("records the reason when EUDIPLO itself fails the transaction", async () => {
        const events = recorder();
        const markFailed = vi.fn(async () => transaction);
        await new FailDeferredCredential(
            { find: vi.fn(async () => transaction), markFailed },
            events,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            reason: EVENT_REASONS.deferralNotEncrypted,
        });
        const text = "The deferral could not be encrypted for the wallet";
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ type: "deferred.failed", reason: text }),
        );
        expect(markFailed).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            text,
        );
    });
});

describe("deferred credential lifecycle reported to webhooks", () => {
    const session = {
        id: "session-1",
        tenantId: "tenant-1",
    } as SessionData;
    const reported = {
        tenantId: "tenant-1",
        sessionId: "session-1",
        transactionId: "transaction-1",
        credentialConfigurationId: "credential-1",
        changedAt: expect.any(Date),
    };
    const notifier = () => ({ publish: vi.fn(async () => undefined) });

    it("reports a completed transaction once it is marked ready", async () => {
        const transactionEvents = notifier();
        await completeWith(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(async () => transaction),
                markFailed: vi.fn(),
            },
            { getForTenant: vi.fn(async () => session) },
            { issue: vi.fn(async () => "credential-jwt") },
            noSubjectBinding,
            NO_EVENTS,
            transactionEvents,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: { given_name: "Ada" },
        });
        expect(transactionEvents.publish).toHaveBeenCalledExactlyOnceWith({
            ...reported,
            change: "completed",
        });
    });

    it("reports nothing when the transaction changed before it was marked ready", async () => {
        const transactionEvents = notifier();
        await expect(
            completeWith(
                {
                    findPending: vi.fn(async () => transaction),
                    markReady: vi.fn(async () => null),
                    markFailed: vi.fn(),
                },
                { getForTenant: vi.fn(async () => session) },
                { issue: vi.fn(async () => "credential-jwt") },
                noSubjectBinding,
                NO_EVENTS,
                transactionEvents,
            ).execute({
                tenantId: "tenant-1",
                transactionId: "transaction-1",
                claims: {},
            }),
        ).rejects.toBeInstanceOf(DeferredTransactionChanged);
        expect(transactionEvents.publish).not.toHaveBeenCalled();
    });

    it("reports a transaction that failed because the attestations ended, not as completed", async () => {
        const transactionEvents = notifier();
        const exhausted = new CredentialLifetimeExhausted("key");
        await completeWith(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(),
                markFailed: vi.fn(async () => transaction),
            },
            { getForTenant: vi.fn(async () => session) },
            {
                issue: vi.fn(async () => {
                    throw exhausted;
                }),
            },
            noSubjectBinding,
            NO_EVENTS,
            transactionEvents,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
        });
        expect(transactionEvents.publish).toHaveBeenCalledExactlyOnceWith({
            ...reported,
            change: "failed",
            reason: exhausted.message,
        });
    });

    it("reports a failure with the reason the wallet receives", async () => {
        const transactionEvents = notifier();
        await completeWith(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(),
                markFailed: vi.fn(async () => transaction),
            },
            { getForTenant: vi.fn(async () => session) },
            { issue: vi.fn() },
            {
                execute: vi.fn(async () => {
                    throw new SubjectBindingRejected({
                        credentialConfigurationId: "credential-1",
                        stage: "deferred_completion",
                        outcome: "mismatch",
                        action: "reject",
                        checkedAt: "2026-12-01T00:00:00.000Z",
                        fields: [],
                    });
                }),
            },
            NO_EVENTS,
            transactionEvents,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: {},
            session: "session-1",
        });
        expect(transactionEvents.publish).toHaveBeenCalledExactlyOnceWith({
            ...reported,
            change: "failed",
            reason: "subject_binding_mismatch: Subject binding mismatch",
        });
    });

    it("reports nothing when a rejecting completion loses to a concurrent change", async () => {
        const transactionEvents = notifier();
        await expect(
            completeWith(
                {
                    findPending: vi.fn(async () => transaction),
                    markReady: vi.fn(),
                    markFailed: vi.fn(async () => null),
                },
                { getForTenant: vi.fn(async () => session) },
                { issue: vi.fn() },
                {
                    execute: vi.fn(async () => {
                        throw new SubjectBindingRejected({
                            credentialConfigurationId: "credential-1",
                            stage: "deferred_completion",
                            outcome: "mismatch",
                            action: "reject",
                            checkedAt: "2026-12-01T00:00:00.000Z",
                            fields: [],
                        });
                    }),
                },
                NO_EVENTS,
                transactionEvents,
            ).execute({
                tenantId: "tenant-1",
                transactionId: "transaction-1",
                claims: {},
                session: "session-1",
            }),
        ).rejects.toBeInstanceOf(DeferredTransactionChanged);
        expect(transactionEvents.publish).not.toHaveBeenCalled();
    });

    it("reports an operator's failure, but nothing for an unknown transaction", async () => {
        const transactionEvents = notifier();
        const markFailed = vi
            .fn()
            .mockResolvedValueOnce(transaction)
            .mockResolvedValueOnce(null);
        const useCase = new FailDeferredCredential(
            { find: vi.fn(async () => transaction), markFailed },
            NO_EVENTS,
            transactionEvents,
        );
        await useCase.execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            errorMessage: "Document check failed",
        });
        await useCase.execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
        });
        expect(transactionEvents.publish).toHaveBeenCalledExactlyOnceWith({
            ...reported,
            change: "failed",
            reason: "Document check failed",
        });
    });
});
