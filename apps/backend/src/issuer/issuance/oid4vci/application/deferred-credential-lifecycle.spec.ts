import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { CredentialLifetimeExhausted } from "../../../configuration/credentials/domain/maintenance-period.js";
import { CredentialOutlivesSigningCertificate } from "../../../configuration/credentials/domain/signing-certificate-coverage.js";
import { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";
import type {
    DeferredCredentialIssuer,
    DeferredTransactionData,
    DeferredTransactionRepository,
} from "../ports/deferred-transaction.repository.js";
import { CompleteDeferredCredential } from "./complete-deferred-credential.js";
import { FailDeferredCredential } from "./fail-deferred-credential.js";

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
        await new CompleteDeferredCredential(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(async () => transaction),
                markFailed: vi.fn(),
            },
            { getForTenant: vi.fn(async () => session) },
            { issue: vi.fn(async () => "credential-jwt") },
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

    it("records a transaction that failed because the attestations ended", async () => {
        const events = recorder();
        await new CompleteDeferredCredential(
            {
                findPending: vi.fn(async () => transaction),
                markReady: vi.fn(),
                markFailed: vi.fn(async () => transaction),
            },
            { getForTenant: vi.fn(async () => session) },
            {
                issue: vi.fn(async () => {
                    throw new CredentialLifetimeExhausted(new Date(0));
                }),
            },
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
                reason: "Document check failed",
                details,
            }),
        );
        await useCase.execute({
            tenantId: "tenant-1",
            transactionId: "transaction-1",
        });
        expect(events.recordQuietly).toHaveBeenCalledOnce();
    });
});
