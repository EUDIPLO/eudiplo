import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { SessionStoreCredentialConfigVersionRecorder } from "./session-store-credential-config-version-recorder.js";

function session(
    credentialConfigVersions?: SessionData["credentialConfigVersions"],
) {
    return {
        id: "s",
        tenantId: "t",
        credentialConfigVersions,
    } as SessionData;
}

describe("SessionStoreCredentialConfigVersionRecorder", () => {
    it("replaces the offer-time version with the version issued under", async () => {
        const updateForTenant = vi.fn();
        const recorder = new SessionStoreCredentialConfigVersionRecorder({
            updateForTenant,
        });
        const s = session([
            { credentialConfigurationId: "pid", version: 1 },
            { credentialConfigurationId: "mdl", version: 4 },
        ]);
        await recorder.record(s, "pid", 2);
        expect(updateForTenant).toHaveBeenCalledWith("t", "s", {
            credentialConfigVersions: [
                { credentialConfigurationId: "pid", version: 2 },
                { credentialConfigurationId: "mdl", version: 4 },
            ],
        });
        expect(s.credentialConfigVersions?.[0].version).toBe(2);
    });

    it("writes nothing when the recorded version already applies, so a batch writes once", async () => {
        const updateForTenant = vi.fn();
        const recorder = new SessionStoreCredentialConfigVersionRecorder({
            updateForTenant,
        });
        const s = session();
        await recorder.record(s, "pid", 1);
        await recorder.record(s, "pid", 1);
        expect(updateForTenant).toHaveBeenCalledOnce();
        expect(s.credentialConfigVersions).toEqual([
            { credentialConfigurationId: "pid", version: 1 },
        ]);
    });

    it("logs a failed write instead of failing the signed credential", async () => {
        const recorder = new SessionStoreCredentialConfigVersionRecorder({
            updateForTenant: vi.fn().mockRejectedValue(new Error("db down")),
        });
        await expect(recorder.record(session(), "pid", 1)).resolves.toBe(
            undefined,
        );
    });
});
