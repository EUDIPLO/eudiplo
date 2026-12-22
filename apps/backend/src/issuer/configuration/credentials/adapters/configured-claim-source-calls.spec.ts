import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { claimPathKey } from "../domain/claim-source-values.js";
import { ConfiguredClaimSourceCalls } from "./configured-claim-source-calls.js";

const NOW = new Date("2026-12-12T12:00:00Z");
const session = { id: "session-1", tenantId: "tenant-1" } as SessionData;
const provider = {
    id: "cases",
    tenantId: "tenant-1",
    name: "Cases",
    url: "https://cases.example/claims",
    auth: { type: "none" as const },
};

function setup(fetchClaims = vi.fn()) {
    const findForTenant = vi.fn().mockResolvedValue(provider);
    const calls = new ConfiguredClaimSourceCalls(
        { findForTenant },
        { fetchClaims },
        undefined,
        () => NOW,
    );
    return { calls, findForTenant, fetchClaims };
}

const query = {
    session,
    credentialConfigurationId: "residence",
    paths: [["address"], ["name", "family"]],
};

describe("ConfiguredClaimSourceCalls", () => {
    it("asks the attribute provider with the unchanged contract and picks the permitted claims", async () => {
        const { calls, findForTenant, fetchClaims } = setup(
            vi.fn().mockResolvedValue({
                deferred: false,
                session: "session-1",
                claims: {
                    address: "Main St 1",
                    name: { family: "Lovelace" },
                    secret: "not asked",
                },
                raw: { residence: {} },
                retrievedAt: new Date("2026-12-12T11:00:00Z"),
                validUntil: new Date("2027-01-01T00:00:00Z"),
            }),
        );
        const answer = await calls.query(
            { type: "attributeProvider", id: "cases" },
            query,
        );
        expect(findForTenant).toHaveBeenCalledWith("tenant-1", "cases");
        expect(fetchClaims).toHaveBeenCalledWith(
            expect.objectContaining({
                session: "session-1",
                credentialConfigurationId: "residence",
                webhook: expect.objectContaining({
                    url: "https://cases.example/claims",
                }),
            }),
        );
        expect(answer).toMatchObject({
            status: "answered",
            session: "session-1",
            retrievedAt: new Date("2026-12-12T11:00:00Z"),
            validUntil: new Date("2027-01-01T00:00:00Z"),
        });
        if (answer.status !== "answered") throw new Error("not answered");
        expect([...answer.values]).toEqual([
            [claimPathKey(["address"]), "Main St 1"],
            [claimPathKey(["name", "family"]), "Lovelace"],
        ]);
    });

    it("takes the time of the answer without retrieved_at, and the epoch for an invalid one", async () => {
        const fetchClaims = vi
            .fn()
            .mockResolvedValueOnce({ deferred: false, claims: {} })
            .mockResolvedValueOnce({
                deferred: false,
                claims: {},
                invalidRetrievedAt: true,
            });
        const { calls } = setup(fetchClaims);
        const source = { type: "attributeProvider" as const, id: "cases" };
        await expect(calls.query(source, query)).resolves.toMatchObject({
            retrievedAt: NOW,
        });
        await expect(calls.query(source, query)).resolves.toMatchObject({
            retrievedAt: new Date(0),
        });
    });

    it("refuses an answer for another session", async () => {
        const { calls } = setup(
            vi.fn().mockResolvedValue({
                deferred: false,
                session: "other",
                claims: {},
            }),
        );
        await expect(
            calls.query({ type: "attributeProvider", id: "cases" }, query),
        ).rejects.toMatchObject({ name: "SubjectBindingSessionMismatch" });
    });

    it("reports a deferred answer and unknown sources", async () => {
        const { calls, findForTenant } = setup(
            vi.fn().mockResolvedValue({ deferred: true, raw: {} }),
        );
        await expect(
            calls.query({ type: "attributeProvider", id: "cases" }, query),
        ).resolves.toEqual({ status: "deferred", raw: {} });
        findForTenant.mockResolvedValue(null);
        await expect(
            calls.query({ type: "attributeProvider", id: "gone" }, query),
        ).rejects.toThrow("Attribute provider 'gone' not found");
        await expect(
            calls.query({ type: "etsi-119478", id: "register" }, query),
        ).rejects.toThrow("Authentic source 'register' is not configured");
    });
});
