import { describe, expect, it, vi } from "vitest";
import { RevocationCheckMode } from "../../../../trust/types.js";
import { InvalidCredentialProof } from "../domain/credential-proof-errors.js";
import type { CredentialProofVerifier } from "../ports/credential-proof-verifier.js";
import { IssueCredentialsFromProofs } from "./issue-credentials-from-proofs.js";

describe("IssueCredentialsFromProofs", () => {
    const session = { id: "session-1", tenantId: "tenant-1" } as any;

    it("prepares verification once and issues/audits each JWT credential in order", async () => {
        const verify = vi
            .fn()
            .mockResolvedValue({ holderKeys: [{ kid: "holder" }] });
        const prepare = vi.fn().mockResolvedValue({ verify });
        const issue = vi.fn().mockResolvedValue(["credential-jwt"]);
        const onIssued = vi.fn();
        const useCase = new IssueCredentialsFromProofs(
            { prepare } as unknown as CredentialProofVerifier,
            { execute: issue } as any,
        );

        await expect(
            useCase.execute({
                proofs: { values: ["proof-1", "proof-2"], proofType: "jwt" },
                session,
                credentialConfigurationId: "config-1",
                claims: { name: "Ada" },
                issuanceSetId: "set-1",
                trustLists: [],
                keyAttestationStatusCheckMode: RevocationCheckMode.BestEffort,
                onIssued,
            }),
        ).resolves.toEqual([
            { credential: "credential-jwt" },
            { credential: "credential-jwt" },
        ]);

        expect(prepare).toHaveBeenCalledOnce();
        expect(verify).toHaveBeenNthCalledWith(1, "proof-1", "jwt");
        expect(issue).toHaveBeenNthCalledWith(1, {
            credentialConfigurationId: "config-1",
            holderKeys: [{ kid: "holder" }],
            session,
            claims: { name: "Ada" },
            issuanceSetId: "set-1",
            issuedStatusEntries: undefined,
        });
        expect(onIssued).toHaveBeenCalledTimes(2);
        expect(onIssued).toHaveBeenCalledWith("credential-jwt".length);
    });

    it("enforces the attested-key batch limit before issuing", async () => {
        const issue = vi.fn();
        const useCase = new IssueCredentialsFromProofs(
            {
                prepare: vi.fn().mockResolvedValue({
                    verify: vi.fn().mockResolvedValue({
                        holderKeys: [{ kid: "one" }, { kid: "two" }],
                    }),
                }),
            } as unknown as CredentialProofVerifier,
            { execute: issue } as any,
        );

        await expect(
            useCase.execute({
                proofs: { values: ["attestation"], proofType: "attestation" },
                session,
                credentialConfigurationId: "config-1",
                issuanceSetId: "set-1",
                batchSize: 1,
                trustLists: [],
                onIssued: vi.fn(),
            }),
        ).rejects.toBeInstanceOf(InvalidCredentialProof);
        expect(issue).not.toHaveBeenCalled();
    });

    it("preserves sequential issue failure and does not report an unissued credential", async () => {
        const onIssued = vi.fn();
        const useCase = new IssueCredentialsFromProofs(
            {
                prepare: vi.fn().mockResolvedValue({
                    verify: vi
                        .fn()
                        .mockResolvedValue({ holderKeys: [{ kid: "holder" }] }),
                }),
            } as unknown as CredentialProofVerifier,
            {
                execute: vi.fn().mockRejectedValue(new Error("issuer failed")),
            } as any,
        );

        await expect(
            useCase.execute({
                proofs: { values: ["proof"], proofType: "jwt" },
                session,
                credentialConfigurationId: "config-1",
                issuanceSetId: "set-1",
                trustLists: [],
                keyAttestationStatusCheckMode: RevocationCheckMode.BestEffort,
                onIssued,
            }),
        ).rejects.toThrow("issuer failed");
        expect(onIssued).not.toHaveBeenCalled();
    });

    it("leaves the status entries of a batch's signed credentials to the caller when a later one fails, and reports none", async () => {
        const onIssued = vi.fn();
        const first = { uri: "https://issuer/status/1", idx: 7 };
        const execute = vi
            .fn()
            .mockImplementationOnce(
                async (input: { issuedStatusEntries: unknown[] }) => {
                    input.issuedStatusEntries.push(first);
                    return ["credential-1"];
                },
            )
            .mockRejectedValueOnce(new Error("signing failed"));
        const useCase = new IssueCredentialsFromProofs(
            {
                prepare: vi.fn().mockResolvedValue({
                    verify: vi
                        .fn()
                        .mockResolvedValue({ holderKeys: [{ kid: "holder" }] }),
                }),
            } as unknown as CredentialProofVerifier,
            { execute } as any,
        );
        const issuedStatusEntries: unknown[] = [];

        await expect(
            useCase.execute({
                proofs: { values: ["proof-1", "proof-2"], proofType: "jwt" },
                session,
                credentialConfigurationId: "config-1",
                issuanceSetId: "set-1",
                trustLists: [],
                keyAttestationStatusCheckMode: RevocationCheckMode.BestEffort,
                issuedStatusEntries: issuedStatusEntries as never,
                onIssued,
            }),
        ).rejects.toThrow("signing failed");
        expect(issuedStatusEntries).toEqual([first]);
        expect(onIssued).not.toHaveBeenCalled();
    });

    describe("key attestation requirements", () => {
        const holderKey = { kty: "EC", crv: "P-256", x: "x1", y: "y1" };
        const otherKey = { kty: "EC", crv: "P-256", x: "x2", y: "y2" };

        function run(
            verified: unknown[],
            keyAttestationsRequired?: Record<string, string[]>,
        ) {
            const verify = vi.fn();
            for (const result of verified) verify.mockResolvedValueOnce(result);
            const issue = vi.fn().mockResolvedValue(["credential"]);
            const events = {
                record: vi.fn(async () => undefined),
                recordQuietly: vi.fn(async () => undefined),
                keyedDigest: vi.fn(async () => ""),
            };
            const useCase = new IssueCredentialsFromProofs(
                {
                    prepare: vi.fn().mockResolvedValue({ verify }),
                } as unknown as CredentialProofVerifier,
                { execute: issue } as any,
                events,
            );
            const result = useCase.execute({
                proofs: {
                    values: verified.map((_, index) => `proof-${index}`),
                    proofType: "jwt",
                },
                session,
                credentialConfigurationId: "config-1",
                issuanceSetId: "set-1",
                trustLists: [],
                keyAttestationsRequired,
                onIssued: vi.fn(),
            });
            return { result, issue, events };
        }

        it("keeps accepting proofs without a key attestation when none is required", async () => {
            const { result, events } = run([{ holderKeys: [holderKey] }]);
            await expect(result).resolves.toHaveLength(1);
            // Nothing was checked, so nothing is recorded.
            expect(events.record).not.toHaveBeenCalled();
            expect(events.recordQuietly).not.toHaveBeenCalled();
        });

        it("rejects every batch member before issuing when one proof has no key attestation", async () => {
            const { result, issue } = run(
                [
                    {
                        holderKeys: [holderKey],
                        keyAttestation: { attestedKeys: [holderKey] },
                    },
                    { holderKeys: [otherKey] },
                ],
                {},
            );
            await expect(result).rejects.toBeInstanceOf(InvalidCredentialProof);
            expect(issue).not.toHaveBeenCalled();
        });

        it("rejects attestations below the accepted key storage level", async () => {
            const { result } = run(
                [
                    {
                        holderKeys: [holderKey],
                        keyAttestation: {
                            attestedKeys: [holderKey],
                            keyStorage: ["iso_18045_moderate"],
                            userAuthentication: ["iso_18045_high"],
                        },
                    },
                ],
                {
                    key_storage: ["iso_18045_high"],
                    user_authentication: ["iso_18045_high"],
                },
            );
            await expect(result).rejects.toThrow(/key_storage/);
        });

        it("records an attestation that misses the requirements and rethrows", async () => {
            const { result, events } = run([{ holderKeys: [holderKey] }], {});
            await expect(result).rejects.toBeInstanceOf(InvalidCredentialProof);
            expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    type: "key_attestation.checked",
                    outcome: "failure",
                    details: expect.objectContaining({
                        credentialConfigurationId: "config-1",
                        present: false,
                    }),
                }),
            );
        });

        it("names the accepted values in the reason, not the attested ones", async () => {
            const { result, events } = run(
                [
                    {
                        holderKeys: [holderKey],
                        keyAttestation: {
                            attestedKeys: [holderKey],
                            keyStorage: ["marker"],
                        },
                    },
                ],
                { key_storage: ["iso_18045_high"] },
            );
            await expect(result).rejects.toBeInstanceOf(InvalidCredentialProof);
            const [[{ reason }]] = events.recordQuietly.mock
                .calls as unknown as [[{ reason: string }]];
            expect(reason).toContain("iso_18045_high");
            expect(reason).not.toContain("marker");
        });

        it("issues when the attestation meets the requirements", async () => {
            const { result, issue, events } = run(
                [
                    {
                        holderKeys: [holderKey],
                        keyAttestation: {
                            attestedKeys: [holderKey, otherKey],
                            keyStorage: ["iso_18045_high"],
                            userAuthentication: ["iso_18045_moderate"],
                        },
                    },
                ],
                {
                    key_storage: ["iso_18045_high"],
                    user_authentication: [
                        "iso_18045_high",
                        "iso_18045_moderate",
                    ],
                },
            );
            await expect(result).resolves.toHaveLength(1);
            expect(issue).toHaveBeenCalledWith(
                expect.objectContaining({ holderKeys: [holderKey] }),
            );
            expect(events.record).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    type: "key_attestation.checked",
                    details: expect.objectContaining({
                        present: true,
                        keyStorage: ["iso_18045_high"],
                        attestedKeys: 2,
                    }),
                }),
            );
        });
    });

    it("checks key attestations in the given mode and issues each proof's keys with its wallet unit", async () => {
        const walletUnit = {
            statusUri: "https://wp.example/wua-status",
            statusIdx: 7,
            certificates: ["leaf"],
        };
        const verify = vi
            .fn()
            .mockResolvedValueOnce({
                holderKeys: [{ kid: "one" }],
                keyAttestation: { attestedKeys: [{ kid: "one" }], walletUnit },
            })
            .mockResolvedValueOnce({ holderKeys: [{ kid: "two" }] });
        const prepare = vi.fn().mockResolvedValue({ verify });
        const issue = vi.fn().mockResolvedValue(["credential"]);
        const useCase = new IssueCredentialsFromProofs(
            { prepare } as unknown as CredentialProofVerifier,
            { execute: issue } as any,
        );

        await useCase.execute({
            proofs: { values: ["proof-1", "proof-2"], proofType: "jwt" },
            session,
            credentialConfigurationId: "config-1",
            issuanceSetId: "set-1",
            trustLists: [{ id: "providers" } as any],
            keyAttestationStatusCheckMode: RevocationCheckMode.Strict,
            onIssued: vi.fn(),
        });

        expect(prepare).toHaveBeenCalledWith(
            "tenant-1",
            [{ id: "providers" }],
            RevocationCheckMode.Strict,
        );
        expect(issue.mock.calls.map(([command]) => command.walletUnit)).toEqual(
            [walletUnit, undefined],
        );
    });

    it("issues one credential bound to no key, verifying nothing, without proofs", async () => {
        const prepare = vi.fn();
        const issue = vi.fn().mockResolvedValue(["unbound"]);
        const onIssued = vi.fn();
        const useCase = new IssueCredentialsFromProofs(
            { prepare } as unknown as CredentialProofVerifier,
            { execute: issue } as any,
        );

        await expect(
            useCase.execute({
                session,
                credentialConfigurationId: "config-1",
                claims: { name: "Ada" },
                issuanceSetId: "set-1",
                batchSize: 5,
                trustLists: [],
                keyAttestationStatusCheckMode: RevocationCheckMode.Strict,
                onIssued,
            }),
        ).resolves.toEqual([{ credential: "unbound" }]);

        expect(prepare).not.toHaveBeenCalled();
        expect(issue).toHaveBeenCalledOnce();
        expect(issue).toHaveBeenCalledWith({
            credentialConfigurationId: "config-1",
            holderKeys: undefined,
            session,
            claims: { name: "Ada" },
            issuanceSetId: "set-1",
            issuedStatusEntries: undefined,
            walletUnit: undefined,
        });
        expect(onIssued).toHaveBeenCalledOnce();
    });

    describe("status maintenance period", () => {
        const now = () => Math.floor(Date.now() / 1000);
        function run(options: {
            revokeWithWalletUnit: boolean;
            keyMaintainedUntil?: number;
            walletMaintainedUntil?: number;
        }) {
            const walletUnit = {
                statusUri: "https://wp.example/wua-status",
                statusIdx: 7,
                certificates: ["leaf"],
                maintainedUntil: options.keyMaintainedUntil,
            };
            const verify = vi.fn().mockResolvedValue({
                holderKeys: [{ kid: "one" }],
                keyAttestation: { attestedKeys: [{ kid: "one" }], walletUnit },
            });
            const issue = vi.fn().mockResolvedValue(["credential"]);
            const useCase = new IssueCredentialsFromProofs(
                {
                    prepare: vi.fn().mockResolvedValue({ verify }),
                } as unknown as CredentialProofVerifier,
                { execute: issue } as any,
            );
            const result = useCase.execute({
                proofs: { values: ["proof-1", "proof-2"], proofType: "jwt" },
                session: {
                    ...session,
                    walletInstanceStatus: {
                        statusUri: "https://wp.example/wia",
                        statusIdx: 1,
                        certificates: ["leaf"],
                        maintainedUntil: options.walletMaintainedUntil,
                    },
                } as any,
                credentialConfigurationId: "config-1",
                issuanceSetId: "set-1",
                trustLists: [],
                keyAttestationStatusCheckMode: RevocationCheckMode.Strict,
                revokeWithWalletUnit: options.revokeWithWalletUnit,
                onIssued: vi.fn(),
            });
            return { result, issue };
        }

        it.each([
            ["key", { keyMaintainedUntil: now() - 1 }],
            ["wallet", { walletMaintainedUntil: now() }],
        ] as const)(
            "refuses the whole batch before issuing when the %s attestation's period has ended",
            async (attestation, periods) => {
                const { result, issue } = run({
                    revokeWithWalletUnit: true,
                    ...periods,
                });

                await expect(result).rejects.toMatchObject({
                    name: "CredentialLifetimeExhausted",
                    bound: attestation,
                });
                expect(issue).not.toHaveBeenCalled();
            },
        );

        it("issues when the period has not ended", async () => {
            const { result } = run({
                revokeWithWalletUnit: true,
                keyMaintainedUntil: now() + 86_400,
                walletMaintainedUntil: now() + 3600,
            });

            await expect(result).resolves.toHaveLength(2);
        });

        it("ignores the period for a configuration that does not follow the wallet unit", async () => {
            const { result } = run({
                revokeWithWalletUnit: false,
                keyMaintainedUntil: now() - 1,
            });

            await expect(result).resolves.toHaveLength(2);
        });
    });

    describe("credentials that rely on the wallet attestation", () => {
        const HOLDER_KEY = { kty: "EC", crv: "P-256", x: "x", y: "y" };
        const wallet = {
            statusUri: "https://wp.example/wia",
            statusIdx: 1,
            certificates: ["leaf"],
        };
        function run(options: {
            proofs: boolean;
            revokeWithWalletUnit?: boolean;
            keyAttestationsRequired?: object;
            walletInstanceStatus?: object;
            walletUnit?: object;
        }) {
            const issue = vi.fn().mockResolvedValue(["credential"]);
            const verify = vi.fn().mockResolvedValue({
                holderKeys: [HOLDER_KEY],
                keyAttestation:
                    options.walletUnit || options.keyAttestationsRequired
                        ? {
                              attestedKeys: [HOLDER_KEY],
                              walletUnit: options.walletUnit,
                          }
                        : undefined,
            });
            const result = new IssueCredentialsFromProofs(
                {
                    prepare: vi.fn().mockResolvedValue({ verify }),
                } as unknown as CredentialProofVerifier,
                { execute: issue } as any,
            ).execute({
                proofs: options.proofs
                    ? { values: ["proof-1"], proofType: "jwt" }
                    : undefined,
                session: {
                    ...session,
                    walletInstanceStatus: options.walletInstanceStatus,
                } as any,
                credentialConfigurationId: "config-1",
                issuanceSetId: "set-1",
                trustLists: [],
                keyAttestationStatusCheckMode: RevocationCheckMode.BestEffort,
                revokeWithWalletUnit: options.revokeWithWalletUnit ?? true,
                keyAttestationsRequired: options.keyAttestationsRequired,
                onIssued: vi.fn(),
            });
            return { result, issue };
        }

        it.each([{ proofs: true }, { proofs: false }])(
            "refuses to issue when nothing names the wallet unit (%o)",
            async (options) => {
                const { result, issue } = run(options);

                await expect(result).rejects.toMatchObject({
                    name: "WalletUnitUnknown",
                });
                expect(issue).not.toHaveBeenCalled();
            },
        );

        it.each([
            [
                "a wallet attestation",
                { proofs: false, walletInstanceStatus: wallet },
            ],
            [
                "an optional key attestation",
                { proofs: true, walletUnit: wallet },
            ],
            [
                "a required key attestation without status, as its status check mode decides",
                { proofs: true, keyAttestationsRequired: {} },
            ],
            [
                "a configuration that does not follow the wallet unit",
                { proofs: true, revokeWithWalletUnit: false },
            ],
        ])("issues with %s", async (_case, options) => {
            await expect(run(options).result).resolves.toHaveLength(1);
        });
    });
});
