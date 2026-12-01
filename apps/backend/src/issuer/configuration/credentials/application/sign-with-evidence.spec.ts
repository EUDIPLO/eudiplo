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
