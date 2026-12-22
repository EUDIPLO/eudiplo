import { describe, expect, it, vi } from "vitest";
import { IssueCredentialsForKeys } from "./issue-credentials-for-keys.js";

describe("IssueCredentialsForKeys", () => {
    it("issues one credential per holder key in order", async () => {
        const issuer = {
            issue: vi
                .fn()
                .mockResolvedValueOnce("credential-1")
                .mockResolvedValueOnce("credential-2"),
        };
        const session = { id: "session-1", tenantId: "tenant-1" } as any;
        const useCase = new IssueCredentialsForKeys(issuer);
        const validUntil = new Date("2027-01-01T00:00:00Z");
        const issuedStatusEntries: { uri: string; idx: number }[] = [];

        await expect(
            useCase.execute({
                credentialConfigurationId: "credential-config",
                holderKeys: [{ kid: "one" } as any, { kid: "two" } as any],
                session,
                claims: { given_name: "Ada" },
                validUntil,
                issuanceSetId: "set-1",
                issuedStatusEntries,
            }),
        ).resolves.toEqual(["credential-1", "credential-2"]);

        expect(issuer.issue.mock.calls).toEqual([
            [
                "credential-config",
                { kid: "one" },
                session,
                { given_name: "Ada" },
                "set-1",
                undefined,
                issuedStatusEntries,
                validUntil,
            ],
            [
                "credential-config",
                { kid: "two" },
                session,
                { given_name: "Ada" },
                "set-1",
                undefined,
                issuedStatusEntries,
                validUntil,
            ],
        ]);
    });

    it("issues one credential bound to no key without holder keys", async () => {
        const issuer = { issue: vi.fn().mockResolvedValue("unbound") };
        const session = { id: "session-1", tenantId: "tenant-1" } as any;

        await expect(
            new IssueCredentialsForKeys(issuer).execute({
                credentialConfigurationId: "credential-config",
                session,
                issuanceSetId: "set-1",
            }),
        ).resolves.toEqual(["unbound"]);
        expect(issuer.issue.mock.calls).toEqual([
            [
                "credential-config",
                undefined,
                session,
                undefined,
                "set-1",
                undefined,
                undefined,
                undefined,
            ],
        ]);
    });

    it("preserves sequential failure behavior", async () => {
        const issuer = {
            issue: vi.fn().mockRejectedValue(new Error("issue failed")),
        };

        await expect(
            new IssueCredentialsForKeys(issuer).execute({
                credentialConfigurationId: "credential-config",
                holderKeys: [{ kid: "one" } as any],
                session: { id: "session-1", tenantId: "tenant-1" } as any,
                issuanceSetId: "set-1",
            }),
        ).rejects.toThrow("issue failed");
    });
});
