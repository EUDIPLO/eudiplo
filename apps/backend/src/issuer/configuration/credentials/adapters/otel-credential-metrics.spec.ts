import type { MetricService } from "nestjs-otel";
import { describe, expect, it, vi } from "vitest";
import type { RecordEventInput } from "../../../../event-register/ports/event-recorder.js";
import { OtelCredentialMetrics } from "./otel-credential-metrics.js";

function setup() {
    const add = vi.fn();
    const getCounter = vi.fn(() => ({ add }));
    const metrics = new OtelCredentialMetrics({
        getCounter,
    } as unknown as MetricService);
    return { metrics, add, getCounter };
}

const signed: RecordEventInput = {
    tenantId: "tenant-a",
    type: "credential.signed",
    sessionId: "session-1",
    reference: "case-42",
    details: {
        credentialConfigurationId: "pid",
        format: "dc+sd-jwt",
        keyChainId: "key-1",
        credentialDigest: "sha-256:abc",
    },
};

describe("OtelCredentialMetrics", () => {
    it("counts a signed credential by configuration and format only", () => {
        const { metrics, add, getCounter } = setup();
        metrics.onRecorded(signed);
        expect(getCounter).toHaveBeenCalledWith(
            "eudiplo_credentials_issued",
            expect.anything(),
        );
        expect(add).toHaveBeenCalledExactlyOnceWith(1, {
            tenant_id: "tenant-a",
            credential_configuration_id: "pid",
            format: "dc+sd-jwt",
        });
    });

    it.each([
        ["a failed signature", { outcome: "failure" as const }],
        ["another event", { type: "credential.delivered" as const }],
    ])("does not count %s", (_case, changes) => {
        const { metrics, add } = setup();
        metrics.onRecorded({ ...signed, ...changes });
        expect(add).not.toHaveBeenCalled();
    });
});
