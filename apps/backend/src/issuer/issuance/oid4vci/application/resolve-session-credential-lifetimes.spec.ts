import { describe, expect, it, vi } from "vitest";
import { CredentialLifetimeTooLong } from "../domain/credential-offer-errors.js";
import { ResolveSessionCredentialLifetimes } from "./resolve-session-credential-lifetimes.js";

const ONE_YEAR = 365 * 24 * 60 * 60;

function resolver(
    configurations: Record<
        string,
        { lifeTime?: number; format: string; policyId?: string }
    >,
    policyMaximum?: number,
) {
    const findForTenant = vi.fn(async (_tenantId: string, id: string) => {
        const entry = configurations[id];
        return entry
            ? ({
                  id,
                  lifeTime: entry.lifeTime,
                  policyId: entry.policyId,
                  config: { format: entry.format },
              } as any)
            : null;
    });
    const current = vi.fn(async (_tenantId: string, id: string) => ({
        id,
        version: 1,
        oid: "1.2.3",
        maxCredentialLifetimeSeconds: policyMaximum,
    }));
    return new ResolveSessionCredentialLifetimes(
        { findForTenant },
        { current },
    );
}

describe("ResolveSessionCredentialLifetimes", () => {
    it("returns undefined when the offer sets no lifetime", async () => {
        const r = resolver({});
        await expect(r.execute("t", undefined)).resolves.toBeUndefined();
        await expect(r.execute("t", {})).resolves.toBeUndefined();
    });

    it.each([
        ["shorter", 3599],
        ["equal", 3600],
    ])("accepts a %s lifetime than lifeTime", async (_label, seconds) => {
        const r = resolver({ pid: { lifeTime: 3600, format: "dc+sd-jwt" } });
        await expect(r.execute("t", { pid: seconds })).resolves.toEqual({
            pid: seconds,
        });
    });

    it("refuses a longer lifetime than lifeTime, naming the field", async () => {
        const r = resolver({ pid: { lifeTime: 3600, format: "dc+sd-jwt" } });
        const error = await r.execute("t", { pid: 3601 }).catch((e) => e);
        expect(error).toBeInstanceOf(CredentialLifetimeTooLong);
        expect(error.message).toContain("credentialLifetimeSeconds.pid");
        expect(error.longestSeconds).toBe(3600);
    });

    it("limits an mDOC without lifeTime to the one-year default", async () => {
        const r = resolver({ mdl: { format: "mso_mdoc" } });
        await expect(r.execute("t", { mdl: ONE_YEAR })).resolves.toEqual({
            mdl: ONE_YEAR,
        });
        await expect(
            r.execute("t", { mdl: ONE_YEAR + 1 }),
        ).rejects.toBeInstanceOf(CredentialLifetimeTooLong);
    });

    it("accepts any lifetime for an SD-JWT VC without lifeTime", async () => {
        const r = resolver({ pid: { format: "dc+sd-jwt" } });
        await expect(r.execute("t", { pid: 10 * ONE_YEAR })).resolves.toEqual({
            pid: 10 * ONE_YEAR,
        });
    });

    it("refuses a lifetime longer than the policy maximum", async () => {
        const r = resolver(
            { pid: { format: "dc+sd-jwt", policyId: "qeaa" } },
            600,
        );
        await expect(r.execute("t", { pid: 601 })).rejects.toBeInstanceOf(
            CredentialLifetimeTooLong,
        );
        await expect(r.execute("t", { pid: 600 })).resolves.toEqual({
            pid: 600,
        });
    });

    it("leaves an unknown configuration to the offer check", async () => {
        const r = resolver({});
        await expect(r.execute("t", { missing: 60 })).resolves.toEqual({
            missing: 60,
        });
    });
});
