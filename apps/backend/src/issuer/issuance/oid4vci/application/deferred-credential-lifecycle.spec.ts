import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { CredentialLifetimeExhausted } from "../../../configuration/credentials/domain/maintenance-period.js";
import { CredentialOutlivesSigningCertificate } from "../../../configuration/credentials/domain/signing-certificate-coverage.js";
import { SubjectBindingRejected } from "../../../configuration/credentials/domain/subject-binding.js";
import { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";
import type {
    DeferredCredentialIssuer,
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";
import {
    CompleteDeferredCredential,
    DeferredCompletionHeldForReview,
} from "./complete-deferred-credential.js";
import { FailDeferredCredential } from "./fail-deferred-credential.js";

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

        const result = await new CompleteDeferredCredential(
            repository,
            sessions,
            issuer,
            noSubjectBinding,
        ).execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
            claims: { given_name: "Ada" },
        });

        expect(result?.status).toBe(DeferredTransactionStatus.Ready);
        expect(issuer.issue).toHaveBeenCalledWith(
            "credential-1",
            transaction.holderCnf,
            session,
            { given_name: "Ada" },
            undefined,
            transaction.walletUnit,
        );
        expect(markReady).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            "credential-jwt",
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

        await new CompleteDeferredCredential(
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
        );
        expect(markReady).toHaveBeenCalledWith(
            "tenant-1",
            "transaction-1",
            "unbound-jwt",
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
        const result = await new CompleteDeferredCredential(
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

        const result = await new CompleteDeferredCredential(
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
            new CompleteDeferredCredential(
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
                new CompleteDeferredCredential(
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
        };
        const issuer: DeferredCredentialIssuer = {
            issue: vi.fn(async () => "credential-jwt"),
        };
        return {
            repository,
            issuer,
            useCase: new CompleteDeferredCredential(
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
            "subject_binding_mismatch: Subject binding mismatch: surname",
        );
        expect(f.issuer.issue).not.toHaveBeenCalled();
    });

    it("keeps the transaction pending when the check defers", async () => {
        const binding = {
            execute: vi.fn(async () => ({
                ...record,
                outcome: "mismatch",
                action: "defer",
            })),
        };
        const f = fixture(binding);
        await expect(
            f.useCase.execute({
                tenantId: "tenant-1",
                transactionId: "transaction-1",
                claims: {},
                session: "session-1",
            }),
        ).rejects.toBeInstanceOf(DeferredCompletionHeldForReview);
        expect(f.repository.markFailed).not.toHaveBeenCalled();
        expect(f.issuer.issue).not.toHaveBeenCalled();
    });
});
