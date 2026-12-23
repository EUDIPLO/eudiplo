import { describe, expect, it, vi } from "vitest";
import type { RecordEventInput } from "../../event-register/ports/event-recorder.js";
import { RegisterEventSessionLog } from "./register-event-session-log.js";
import type { SessionLoggerService } from "./session-logger.service.js";

function logged(event: Partial<RecordEventInput>) {
    const logStep = vi.fn();
    new RegisterEventSessionLog({
        logStep,
    } as unknown as SessionLoggerService).onRecorded({
        tenantId: "tenant-1",
        sessionId: "session-1",
        type: "wallet_attestation.checked",
        ...event,
    });
    return logStep.mock.calls;
}

const context = { sessionId: "session-1", tenantId: "tenant-1" };

describe("RegisterEventSessionLog", () => {
    it("logs an accepted wallet attestation with its details", () => {
        const details = { endpoint: "token", walletProvider: "https://wp" };

        expect(logged({ details })).toEqual([
            [
                context,
                "info",
                "wallet_attestation",
                "Wallet attestation accepted",
                details,
            ],
        ]);
    });

    it("logs a refusal as an error with the diagnosis instead of the wallet's reason", () => {
        const [[, level, , message]] = logged({
            outcome: "failure",
            reason: "Wallet attestation verification failed",
            diagnosis:
                "Wallet attestation verification failed: https://list did not load",
        });

        expect(level).toBe("error");
        expect(message).toBe(
            "Wallet attestation refused: Wallet attestation verification failed: https://list did not load",
        );
    });

    it("logs a failed claim source as a warning", () => {
        const [[, level, , message]] = logged({
            type: "claim_source.called",
            outcome: "failure",
            reason: "HTTP 503",
        });

        expect(level).toBe("warn");
        expect(message).toBe("Claim source failed: HTTP 503");
    });

    it("logs refused token requests, but not what the credential endpoint logs itself", () => {
        const rejected = (endpoint: string) =>
            logged({
                type: "issuance.rejected",
                outcome: "failure",
                reason: "PKCE verification failed",
                details: { endpoint },
            });

        expect(rejected("token")).toHaveLength(1);
        expect(rejected("credential")).toHaveLength(0);
    });

    it.each([
        ["evidence", { type: "credential.signed" as const }],
        ["events without a session", { sessionId: null }],
    ])("skips %s", (_name, event) => {
        expect(logged(event)).toHaveLength(0);
    });
});
