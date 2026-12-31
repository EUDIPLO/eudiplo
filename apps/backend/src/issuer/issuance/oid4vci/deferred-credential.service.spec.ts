import type { HttpException } from "@nestjs/common";
import type { IssuerMetadataResult } from "@openid4vc/openid4vci";
import type { Jwk } from "@owf/jose";
import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../session/domain/session-data.js";
import { RevocationCheckMode } from "../../../trust/types.js";
import { CredentialSessionAuthorizationDenied } from "./application/correlate-credential-token-session.js";
import { ResolveAuthorizedCredentialConfiguration } from "./application/resolve-authorized-credential-configuration.js";
import { ResolveDeferredCredentialRetrieval } from "./application/resolve-deferred-credential-retrieval.js";
import { DeferredCredentialService } from "./deferred-credential.service.js";
import { InvalidCredentialProof } from "./domain/credential-proof-errors.js";
import type { DeferredResponseContent } from "./domain/deferred-response-content.js";
import { DeferredTransactionStatus } from "./domain/deferred-transaction-status.js";
import type {
    KeyAttestationRequirements,
    VerifiedKeyAttestation,
} from "./domain/key-attestation-requirements.js";
import type { DeferredTransactionData } from "./ports/deferred-transaction.repository.js";

const proof = (payload: Record<string, unknown>) =>
    `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

const transaction: DeferredTransactionData = {
    transactionId: "tx",
    tenantId: "tenant",
    sessionId: "session",
    credentialConfigurationId: "pid",
    holderCnf: { kty: "EC" },
    status: DeferredTransactionStatus.Ready,
    credential: "credential-jwt",
    interval: 5,
    expiresAt: new Date(Date.now() + 60_000),
};

function setup(
    options: {
        holderKeys?: unknown[];
        keyAttestation?: VerifiedKeyAttestation;
        nonceDeleted?: boolean;
        nonceExpiresAt?: Date;
        stored?: DeferredTransactionData | null;
        markRetrieved?: boolean;
        authorizationDetails?: unknown;
        belongsToSession?: boolean;
    } = {},
) {
    const transactions = {
        create: vi.fn(),
        find: vi.fn(async () =>
            options.stored === undefined ? transaction : options.stored,
        ),
        markRetrieved: vi.fn(async () => options.markRetrieved ?? true),
        markExpired: vi.fn(),
    };
    const verify = vi.fn(async () => ({
        holderKeys: (options.holderKeys ?? [{ kty: "EC" }]) as Jwk[],
        keyAttestation: options.keyAttestation,
    }));
    const prepare = vi.fn(async () => ({ verify }));
    const nonces = {
        find: vi.fn(async () =>
            options.nonceDeleted === false
                ? null
                : {
                      nonce: "nonce-1",
                      tenantId: "tenant-1",
                      expiresAt:
                          options.nonceExpiresAt ??
                          new Date(Date.now() + 60_000),
                  },
        ),
        delete: vi.fn(async () => options.nonceDeleted ?? true),
    };
    const accessTokens = {
        verify: vi.fn(async () => ({
            sub: "session",
            authorization_details: options.authorizationDetails,
        })),
    };
    const tokenSessions = {
        belongsToSession: vi.fn(async () => options.belongsToSession ?? true),
        execute: vi.fn(async () => ({
            kind: "local",
            sessionId: "session",
            authorizationServerId: "built-in",
        })),
        assertServerAuthorizes: vi.fn(async (): Promise<void> => undefined),
    };
    const events = {
        record: vi.fn(async () => undefined),
        recordQuietly: vi.fn(async () => undefined),
        keyedDigest: vi.fn(async () => ""),
    };
    const transactionEvents = { publish: vi.fn(async () => undefined) };
    const service = new DeferredCredentialService(
        {
            getIssuanceConfiguration: vi.fn(async () => ({
                walletProviderTrustLists: ["trust-list"],
                dPopRequired: true,
            })),
        } as never,
        { getSpan: () => undefined } as never,
        accessTokens as never,
        nonces as never,
        { prepare },
        transactions as never,
        new ResolveDeferredCredentialRetrieval(),
        new ResolveAuthorizedCredentialConfiguration(),
        tokenSessions as never,
        events,
        transactionEvents,
    );
    return {
        service,
        events,
        transactionEvents,
        transactions,
        prepare,
        verify,
        nonces,
        accessTokens,
        tokenSessions,
    };
}

async function protocolError(promise: Promise<unknown>) {
    const error = await promise.then(
        () => {
            throw new Error("expected a rejection");
        },
        (e: HttpException) => e,
    );
    return error.getResponse();
}

describe("DeferredCredentialService.createDeferredTransaction", () => {
    const create = (
        service: DeferredCredentialService,
        proofType: "jwt" | "attestation",
        proofs = [proof({ nonce: "n-1" })],
        keyAttestationsRequired?: KeyAttestationRequirements,
    ) =>
        service.createDeferredTransaction({
            parsedCredentialRequest: {
                proofs: { proofType, values: proofs },
                credentialConfigurationId: "pid",
            },
            session: { id: "session" } as SessionData,
            tenantId: "tenant",
            issuanceSetId: "set",
            cause: "claims_source",
            keyAttestationsRequired,
        });

    it("consumes the nonce, verifies the proof with the shared verifier and stores the holder key", async () => {
        const { service, transactions, prepare, verify, nonces } = setup();

        const response = await create(service, "jwt");

        expect(response).toEqual({
            transaction_id: expect.any(String),
            interval: 5,
        });
        expect(nonces.delete).toHaveBeenCalledWith("tenant", "n-1");
        expect(prepare).toHaveBeenCalledWith(
            "tenant",
            ["trust-list"],
            RevocationCheckMode.BestEffort,
        );
        expect(verify).toHaveBeenCalledWith(expect.any(String), "jwt");
        expect(transactions.create).toHaveBeenCalledWith(
            expect.objectContaining({
                transactionId: response.transaction_id,
                tenantId: "tenant",
                sessionId: "session",
                credentialConfigurationId: "pid",
                issuanceSetId: "set",
                holderCnf: { kty: "EC" },
                status: DeferredTransactionStatus.Pending,
            }),
        );
    });

    it("reports the new transaction with its cause, interval and expiry", async () => {
        const { service, transactionEvents } = setup();

        const response = await service.createDeferredTransaction({
            parsedCredentialRequest: { credentialConfigurationId: "pid" },
            session: { id: "session", reference: "order-1" } as SessionData,
            tenantId: "tenant",
            interval: 30,
            cause: "approval",
        });

        expect(transactionEvents.publish).toHaveBeenCalledOnce();
        expect(transactionEvents.publish).toHaveBeenCalledWith({
            tenantId: "tenant",
            sessionId: "session",
            transactionId: response.transaction_id,
            credentialConfigurationId: "pid",
            change: "pending",
            changedAt: expect.any(Date),
            cause: "approval",
            interval: 30,
            expiresAt: expect.any(Date),
        });
    });

    it("reports nothing when the transaction is refused", async () => {
        const { service, transactionEvents } = setup({ nonceDeleted: false });
        await protocolError(create(service, "jwt"));
        expect(transactionEvents.publish).not.toHaveBeenCalled();
    });

    it("stores no holder key and consumes no nonce without proofs", async () => {
        const { service, transactions, prepare, nonces } = setup();

        const response = await service.createDeferredTransaction({
            parsedCredentialRequest: { credentialConfigurationId: "pid" },
            session: { id: "session" } as SessionData,
            tenantId: "tenant",
            issuanceSetId: "set",
            cause: "claims_source",
        });

        expect(response).toEqual({
            transaction_id: expect.any(String),
            interval: 5,
        });
        expect(nonces.delete).not.toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
        expect(transactions.create).toHaveBeenCalledWith(
            expect.objectContaining({
                credentialConfigurationId: "pid",
                holderCnf: null,
                walletUnit: null,
                status: DeferredTransactionStatus.Pending,
            }),
        );
    });

    it("rejects batches, missing nonces and reused nonces", async () => {
        expect(
            await protocolError(
                create(setup().service, "jwt", [proof({}), proof({})]),
            ),
        ).toEqual({
            error: "invalid_proof",
            error_description:
                "Deferred issuance requires exactly one key proof",
        });
        expect(
            await protocolError(create(setup().service, "jwt", [proof({})])),
        ).toMatchObject({ error: "invalid_proof" });
        const reused = setup({ nonceDeleted: false });
        expect(
            await protocolError(create(reused.service, "jwt")),
        ).toMatchObject({ error: "invalid_nonce" });
        expect(reused.prepare).not.toHaveBeenCalled();
    });

    it("rejects an expired nonce, as a credential issued at once does", async () => {
        const expired = setup({ nonceExpiresAt: new Date(Date.now() - 1) });
        expect(await protocolError(create(expired.service, "jwt"))).toEqual({
            error: "invalid_nonce",
            error_description: "The nonce in the key proof has expired",
        });
        // Used up all the same, and no proof is verified.
        expect(expired.nonces.delete).toHaveBeenCalled();
        expect(expired.prepare).not.toHaveBeenCalled();
    });

    it("requires exactly one attested key", async () => {
        const none = setup({ holderKeys: [] });
        expect(
            await protocolError(create(none.service, "attestation")),
        ).toEqual({
            error: "invalid_proof",
            error_description:
                "Attestation proof does not contain any attested keys",
        });
        const many = setup({ holderKeys: [{}, {}] });
        expect(
            await protocolError(create(many.service, "attestation")),
        ).toEqual({
            error: "invalid_proof",
            error_description:
                "Deferred issuance supports exactly one attested key",
        });
        expect(many.transactions.create).not.toHaveBeenCalled();
    });

    it("enforces the key attestation requirements of the credential configuration", async () => {
        const holderKey = { kty: "EC", crv: "P-256", x: "x", y: "y" };
        const unattested = setup({ holderKeys: [holderKey] });
        expect(
            await protocolError(
                create(unattested.service, "jwt", undefined, {}),
            ),
        ).toMatchObject({ error: "invalid_proof" });
        expect(unattested.transactions.create).not.toHaveBeenCalled();

        const moderate = setup({
            holderKeys: [holderKey],
            keyAttestation: {
                attestedKeys: [holderKey],
                keyStorage: ["iso_18045_moderate"],
            },
        });
        expect(
            await protocolError(
                create(moderate.service, "jwt", undefined, {
                    key_storage: ["iso_18045_high"],
                }),
            ),
        ).toMatchObject({ error: "invalid_proof" });

        const high = setup({
            holderKeys: [holderKey],
            keyAttestation: {
                attestedKeys: [holderKey],
                keyStorage: ["iso_18045_high"],
            },
        });
        await create(high.service, "jwt", undefined, {
            key_storage: ["iso_18045_high"],
        });
        expect(high.transactions.create).toHaveBeenCalledOnce();
    });

    it("keeps the wallet unit of the key attestation with the transaction", async () => {
        const holderKey = { kty: "EC", crv: "P-256", x: "x", y: "y" };
        const walletUnit = {
            statusUri: "https://wp.example/wua-status",
            statusIdx: 7,
            certificates: ["leaf"],
        };
        const { service, transactions } = setup({
            holderKeys: [holderKey],
            keyAttestation: { attestedKeys: [holderKey], walletUnit },
        });

        await create(service, "jwt", undefined, {});

        expect(transactions.create).toHaveBeenCalledWith(
            expect.objectContaining({ walletUnit }),
        );
    });

    it("refuses a transaction whose key attestation's maintenance period has ended, with revokeWithWalletUnit", async () => {
        const holderKey = { kty: "EC", crv: "P-256", x: "x", y: "y" };
        const walletUnit = {
            statusUri: "https://wp.example/wua-status",
            statusIdx: 7,
            certificates: ["leaf"],
            maintainedUntil: Math.floor(Date.now() / 1000) - 60,
        };
        const ended = () =>
            setup({
                holderKeys: [holderKey],
                keyAttestation: { attestedKeys: [holderKey], walletUnit },
            });
        const request = (service: DeferredCredentialService, follow: boolean) =>
            service.createDeferredTransaction({
                parsedCredentialRequest: {
                    proofs: {
                        proofType: "jwt",
                        values: [proof({ nonce: "n-1" })],
                    },
                    credentialConfigurationId: "pid",
                },
                session: { id: "session" } as SessionData,
                tenantId: "tenant",
                issuanceSetId: "set",
                cause: "claims_source",
                keyAttestationsRequired: {},
                revokeWithWalletUnit: follow,
            });

        const refused = ended();
        expect(await protocolError(request(refused.service, true))).toEqual({
            error: "credential_request_denied",
            error_description: expect.stringContaining(
                "key_storage_status.exp",
            ),
        });
        expect(refused.transactions.create).not.toHaveBeenCalled();

        const unbounded = ended();
        await request(unbounded.service, false);
        expect(unbounded.transactions.create).toHaveBeenCalledOnce();
    });

    it.each([true, false])(
        "refuses a transaction that relies on the wallet attestation when none is known (proofs: %s)",
        async (withProofs) => {
            const request = (
                service: DeferredCredentialService,
                walletInstanceStatus?: object,
            ) =>
                service.createDeferredTransaction({
                    parsedCredentialRequest: {
                        proofs: withProofs
                            ? {
                                  proofType: "jwt",
                                  values: [proof({ nonce: "n-1" })],
                              }
                            : undefined,
                        credentialConfigurationId: "pid",
                    },
                    session: {
                        id: "session",
                        walletInstanceStatus,
                    } as SessionData,
                    tenantId: "tenant",
                    issuanceSetId: "set",
                    cause: "claims_source",
                    revokeWithWalletUnit: true,
                });

            const refused = setup();
            expect(await protocolError(request(refused.service))).toMatchObject(
                { error: "credential_request_denied" },
            );
            expect(refused.transactions.create).not.toHaveBeenCalled();

            const known = setup();
            await request(known.service, {
                statusUri: "https://wp.example/wia",
                statusIdx: 1,
                certificates: ["leaf"],
            });
            expect(known.transactions.create).toHaveBeenCalledOnce();
        },
    );

    it("accepts a required key attestation without status, as its status check mode decides", async () => {
        const holderKey = { kty: "EC", crv: "P-256", x: "x", y: "y" };
        const { service, transactions } = setup({
            holderKeys: [holderKey],
            keyAttestation: { attestedKeys: [holderKey] },
        });
        await service.createDeferredTransaction({
            parsedCredentialRequest: {
                proofs: { proofType: "jwt", values: [proof({ nonce: "n-1" })] },
                credentialConfigurationId: "pid",
            },
            session: { id: "session" } as SessionData,
            tenantId: "tenant",
            issuanceSetId: "set",
            cause: "claims_source",
            keyAttestationsRequired: {},
            revokeWithWalletUnit: true,
        });
        expect(transactions.create).toHaveBeenCalledOnce();
    });

    it("answers invalid_proof for a key attestation whose status rejects it", async () => {
        const { service, verify, transactions } = setup();
        verify.mockRejectedValueOnce(
            new InvalidCredentialProof(
                "Key attestation is not valid: Invalid/Revoked",
            ),
        );

        expect(await protocolError(create(service, "jwt"))).toMatchObject({
            error: "invalid_proof",
            error_description: "Key attestation is not valid: Invalid/Revoked",
        });
        expect(transactions.create).not.toHaveBeenCalled();
    });
});

describe("DeferredCredentialService.getDeferredCredential", () => {
    const request = {
        method: "POST",
        url: "/deferred_credential",
        headers: {},
        contentType: "application/json",
        body: {},
    };
    const metadata = {} as IssuerMetadataResult;
    const retrieve = (
        service: DeferredCredentialService,
        buildResponse: (
            content: DeferredResponseContent,
        ) => Promise<unknown> = async (content) => content,
    ) =>
        service.getDeferredCredential(
            request,
            "tx",
            "tenant",
            metadata,
            buildResponse,
        );

    it("returns a ready credential once and marks it retrieved", async () => {
        const { service, transactions, accessTokens } = setup();
        await expect(retrieve(service)).resolves.toEqual({
            kind: "ready",
            credential: "credential-jwt",
        });
        expect(accessTokens.verify).toHaveBeenCalledWith(
            request,
            "tenant",
            metadata,
            true,
        );
        expect(transactions.markRetrieved).toHaveBeenCalledWith("tenant", "tx");
    });

    it("reports the delivery once the credential is marked retrieved", async () => {
        const { service, transactionEvents } = setup();
        await retrieve(service);
        expect(transactionEvents.publish).toHaveBeenCalledWith({
            tenantId: "tenant",
            sessionId: "session",
            transactionId: "tx",
            credentialConfigurationId: "pid",
            change: "delivered",
            changedAt: expect.any(Date),
        });

        const second = setup({ markRetrieved: false });
        await protocolError(retrieve(second.service));
        expect(second.transactionEvents.publish).not.toHaveBeenCalled();
    });

    it("rejects a token of another session like an unknown transaction", async () => {
        const unknown = setup({ stored: null });
        const foreign = setup({ belongsToSession: false });
        const expected = await protocolError(retrieve(unknown.service));
        expect(await protocolError(retrieve(foreign.service))).toEqual(
            expected,
        );
        expect(expected).toEqual({
            error: "invalid_transaction_id",
            error_description: "The transaction_id is invalid or has expired",
        });
        expect(foreign.tokenSessions.belongsToSession).toHaveBeenCalledWith(
            "tenant",
            expect.objectContaining({ sub: "session" }),
            "session",
        );
        expect(foreign.transactions.markRetrieved).not.toHaveBeenCalled();
        expect(foreign.transactions.markExpired).not.toHaveBeenCalled();
    });

    it("refuses a configuration that no longer allows the token's authorization server", async () => {
        const { service, tokenSessions, transactions } = setup();
        tokenSessions.assertServerAuthorizes.mockRejectedValue(
            new CredentialSessionAuthorizationDenied(
                "This authorization server does not authorize: pid",
            ),
        );
        expect(await protocolError(retrieve(service))).toEqual({
            error: "credential_request_denied",
            error_description:
                "This authorization server does not authorize: pid",
        });
        expect(tokenSessions.assertServerAuthorizes).toHaveBeenCalledWith(
            "tenant",
            expect.objectContaining({ authorizationServerId: "built-in" }),
            "pid",
        );
        expect(transactions.markRetrieved).not.toHaveBeenCalled();
    });

    it("checks the session before handling an expired transaction", async () => {
        const { service, transactions } = setup({
            belongsToSession: false,
            stored: { ...transaction, expiresAt: new Date(0) },
        });
        expect(await protocolError(retrieve(service))).toMatchObject({
            error_description: "The transaction_id is invalid or has expired",
        });
        expect(transactions.markExpired).not.toHaveBeenCalled();
    });

    it("builds the response before it marks the transaction retrieved", async () => {
        const { service, transactions } = setup();
        const failure = new Error("encryption failed");
        await expect(
            retrieve(service, async () => {
                throw failure;
            }),
        ).rejects.toBe(failure);
        expect(transactions.markRetrieved).not.toHaveBeenCalled();
    });

    it("returns the built response", async () => {
        const { service } = setup();
        await expect(
            retrieve(service, async (content) => ({
                credentials: [
                    {
                        credential:
                            content.kind === "ready" && content.credential,
                    },
                ],
            })),
        ).resolves.toEqual({ credentials: [{ credential: "credential-jwt" }] });
    });

    it("answers a pending transaction with its transaction_id and interval (Section 9.2)", async () => {
        const { service, transactions } = setup({
            stored: {
                ...transaction,
                status: DeferredTransactionStatus.Pending,
                credential: undefined,
                interval: 30,
            },
        });
        await expect(retrieve(service)).resolves.toEqual({
            kind: "pending",
            transactionId: "tx",
            interval: 30,
        });
        expect(transactions.markRetrieved).not.toHaveBeenCalled();
    });

    it("denies a failed transaction with credential_request_denied (Section 9.3)", async () => {
        const failed = setup({
            stored: {
                ...transaction,
                status: DeferredTransactionStatus.Failed,
                credential: undefined,
                errorMessage: "Identity verification failed",
            },
        });
        expect(await protocolError(retrieve(failed.service))).toEqual({
            error: "credential_request_denied",
            error_description: "Identity verification failed",
        });
        expect(failed.transactions.markRetrieved).not.toHaveBeenCalled();

        const withForbiddenCharacters = setup({
            stored: {
                ...transaction,
                status: DeferredTransactionStatus.Failed,
                credential: undefined,
                errorMessage: 'Check "address"\n\tfailed \u2013 see C:\\log',
            },
        });
        expect(
            await protocolError(retrieve(withForbiddenCharacters.service)),
        ).toEqual({
            error: "credential_request_denied",
            error_description: "Check address failed see C: log",
        });

        const withoutAllowedCharacters = setup({
            stored: {
                ...transaction,
                status: DeferredTransactionStatus.Failed,
                credential: undefined,
                errorMessage: "\u5ba1\u6838",
            },
        });
        expect(
            await protocolError(retrieve(withoutAllowedCharacters.service)),
        ).toEqual({ error: "credential_request_denied" });

        const withoutMessage = setup({
            stored: {
                ...transaction,
                status: DeferredTransactionStatus.Failed,
                credential: undefined,
            },
        });
        expect(await protocolError(retrieve(withoutMessage.service))).toEqual({
            error: "credential_request_denied",
            error_description: "The credential issuance has failed",
        });
    });

    it("keeps invalid_transaction_id for retrieved, expired and unavailable transactions", async () => {
        for (const status of [
            DeferredTransactionStatus.Retrieved,
            DeferredTransactionStatus.Expired,
            // Ready without a stored credential.
            DeferredTransactionStatus.Ready,
        ]) {
            const { service } = setup({
                stored: { ...transaction, status, credential: undefined },
            });
            expect(await protocolError(retrieve(service))).toMatchObject({
                error: "invalid_transaction_id",
            });
        }
    });

    it("rejects a concurrent second retrieval", async () => {
        const { service } = setup({ markRetrieved: false });
        expect(await protocolError(retrieve(service))).toEqual({
            error: "invalid_transaction_id",
            error_description: "The credential has already been retrieved",
        });
    });

    it("marks expired transactions and reports unknown ones", async () => {
        const expired = setup({
            stored: { ...transaction, expiresAt: new Date(0) },
        });
        expect(await protocolError(retrieve(expired.service))).toMatchObject({
            error: "invalid_transaction_id",
            error_description: "The transaction has expired",
        });
        expect(expired.transactions.markExpired).toHaveBeenCalledWith(
            "tenant",
            "tx",
        );

        const unknown = setup({ stored: null });
        expect(await protocolError(retrieve(unknown.service))).toMatchObject({
            error: "invalid_transaction_id",
        });
    });

    it("enforces the token's authorization_details", async () => {
        const { service, transactions } = setup({
            authorizationDetails: [
                {
                    type: "openid_credential",
                    credential_configuration_id: "other",
                },
            ],
        });
        expect(await protocolError(retrieve(service))).toEqual({
            error: "invalid_credential_request",
            error_description:
                "Access token is not authorized for credential_configuration_id 'pid'",
        });
        expect(transactions.markRetrieved).not.toHaveBeenCalled();
    });
});
