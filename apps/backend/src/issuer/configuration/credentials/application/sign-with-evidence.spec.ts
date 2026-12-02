import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../session/domain/session-data.js";
import {
    type CredentialSigningEvidence,
    signWithEvidence,
} from "./sign-with-evidence.js";

const evidence: CredentialSigningEvidence = {
    session: { id: "s1", tenantId: "t1", reference: "case-1" } as SessionData,
    credentialConfigurationId: "pid",
    format: "dc+sd-jwt",
    configuration: { id: "pid" },
    payload: { given_name: "Ada" },
    statusList: { uri: "https://issuer.example/status/1", index: 4 },
    keyChainId: "kc-1",
    kmsProvider: "db",
    algorithm: "ES256",
};

function recorder() {
    return {
        record: vi.fn(async () => undefined),
        recordQuietly: vi.fn(async () => undefined),
        keyedDigest: vi.fn(async () => "hmac-sha-256:abc"),
    };
}

describe("signWithEvidence", () => {
    it("records the keyed payload digest before signing and the outcome after", async () => {
        const events = recorder();
        const sign = vi.fn(async () => "signed-credential");
        await expect(signWithEvidence(events, evidence, sign)).resolves.toBe(
            "signed-credential",
        );
        expect(events.keyedDigest).toHaveBeenCalledWith("t1", {
            given_name: "Ada",
        });
        expect(events.record).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "credential.prepared",
                sessionId: "s1",
                reference: "case-1",
                details: expect.objectContaining({
                    payloadDigest: "hmac-sha-256:abc",
                    configurationDigest: expect.stringMatching(/^sha-256:/),
                    statusList: { uri: evidence.statusList!.uri, index: 4 },
                }),
            }),
        );
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "credential.signed",
                details: expect.objectContaining({
                    keyChainId: "kc-1",
                    kmsProvider: "db",
                    algorithm: "ES256",
                    credentialDigest: expect.stringMatching(/^sha-256:/),
                }),
            }),
        );
        // The claim value is not recorded.
        expect(JSON.stringify(events.record.mock.calls)).not.toContain("Ada");
    });

    it("records the version of the credential configuration as applied", async () => {
        const events = recorder();
        await signWithEvidence(
            events,
            { ...evidence, configurationVersion: 3 },
            async () => "signed",
        );
        expect(events.record).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "credential.prepared",
                details: expect.objectContaining({ configurationVersion: 3 }),
            }),
        );
    });

    it("records the issuance policy the credential is signed under", async () => {
        const events = recorder();
        await signWithEvidence(
            events,
            {
                ...evidence,
                issuancePolicy: { id: "qeaa", version: 2, oid: "1.2.3" },
            },
            async () => "signed-credential",
        );
        expect(events.record).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "credential.prepared",
                details: expect.objectContaining({
                    issuancePolicy: { id: "qeaa", version: 2, oid: "1.2.3" },
                }),
            }),
        );

        const without = recorder();
        await signWithEvidence(without, evidence, async () => "signed");
        expect(
            (
                without.record.mock.calls[0] as unknown as [{ details: object }]
            )[0].details,
        ).not.toHaveProperty("issuancePolicy");
    });

    it("records the credential lifetime and where it comes from", async () => {
        const events = recorder();
        await signWithEvidence(
            events,
            { ...evidence, lifetime: { seconds: 3600, source: "offer" } },
            async () => "signed-credential",
        );
        expect(events.record).toHaveBeenCalledWith(
            expect.objectContaining({
                details: expect.objectContaining({
                    lifetimeSeconds: 3600,
                    lifetimeSource: "offer",
                }),
            }),
        );

        const without = recorder();
        await signWithEvidence(
            without,
            { ...evidence, lifetime: {} },
            async () => "signed",
        );
        expect(without.record).toHaveBeenCalledWith(
            expect.objectContaining({
                details: expect.objectContaining({
                    lifetimeSeconds: null,
                    lifetimeSource: null,
                }),
            }),
        );
    });

    it("does not sign when the evidence before signing cannot be recorded", async () => {
        const events = recorder();
        events.record.mockRejectedValue(new Error("register down"));
        const sign = vi.fn(async () => "signed-credential");
        await expect(signWithEvidence(events, evidence, sign)).rejects.toThrow(
            "register down",
        );
        expect(sign).not.toHaveBeenCalled();
    });

    it("records a failed signature and rethrows its error", async () => {
        const events = recorder();
        const failure = new Error("KMS unavailable");
        await expect(
            signWithEvidence(events, evidence, async () => {
                throw failure;
            }),
        ).rejects.toBe(failure);
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "credential.signed",
                outcome: "failure",
            }),
        );
    });
});
