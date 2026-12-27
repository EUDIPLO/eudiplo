import { describe, expect, it, vi } from "vitest";
import { LegalHoldNotFound } from "../domain/legal-hold.js";
import type { LegalHoldRepository } from "../ports/legal-hold.repository.js";
import { LegalHolds } from "./legal-holds.js";
import { SessionNotFound } from "./session-errors.js";

const actor = { type: "client" as const, id: "admin", display: "admin" };

function setup() {
    const holds = {
        listForTenant: vi.fn<LegalHoldRepository["listForTenant"]>(),
        findForTenant: vi.fn<LegalHoldRepository["findForTenant"]>(),
        create: vi.fn<LegalHoldRepository["create"]>(async (hold) => ({
            ...hold,
            createdAt: new Date("2026-12-01T00:00:00Z"),
        })),
        deleteForTenant: vi
            .fn<LegalHoldRepository["deleteForTenant"]>()
            .mockResolvedValue(true),
    };
    const sessions = { getForTenant: vi.fn().mockResolvedValue({ id: "s" }) };
    const record = vi.fn().mockResolvedValue(undefined);
    return {
        holds,
        sessions,
        record,
        legalHolds: new LegalHolds(holds, sessions, record),
    };
}

describe("LegalHolds", () => {
    it("holds a stored session and records who set it in the audit log", async () => {
        const { legalHolds, holds, sessions, record } = setup();
        const hold = await legalHolds.set({
            tenantId: "t",
            target: { sessionId: "s" },
            reason: "case 1",
            actor,
            requestMeta: { requestId: "r" },
        });
        expect(sessions.getForTenant).toHaveBeenCalledWith("t", "s");
        expect(hold).toMatchObject({
            tenantId: "t",
            sessionId: "s",
            reference: null,
            reason: "case 1",
            createdBy: { type: "client", id: "admin" },
        });
        expect(holds.create).toHaveBeenCalledOnce();
        expect(record).toHaveBeenCalledWith({
            action: "set",
            hold,
            actor,
            requestMeta: { requestId: "r" },
        });
    });

    it("stores the ID of the session found, not the caller's spelling of it", async () => {
        const { legalHolds, sessions, record } = setup();
        const id = "0f8b1c2e-5a6d-4e7f-8a9b-0c1d2e3f4a5b";
        sessions.getForTenant.mockResolvedValue({ id });
        const hold = await legalHolds.set({
            tenantId: "t",
            target: { sessionId: id.toUpperCase() },
            reason: "case 1",
            actor,
        });
        expect(hold.sessionId).toBe(id);
        expect(record).toHaveBeenCalledWith(
            expect.objectContaining({
                hold: expect.objectContaining({ sessionId: id }),
            }),
        );
    });

    it("holds a reference without a stored session", async () => {
        const { legalHolds, sessions } = setup();
        await expect(
            legalHolds.set({
                tenantId: "t",
                target: { reference: "order-1" },
                reason: "case 1",
                actor,
            }),
        ).resolves.toMatchObject({ sessionId: null, reference: "order-1" });
        expect(sessions.getForTenant).not.toHaveBeenCalled();
    });

    it("sets no hold on a session the tenant does not have", async () => {
        const { legalHolds, sessions, holds, record } = setup();
        sessions.getForTenant.mockRejectedValue(new SessionNotFound());
        await expect(
            legalHolds.set({
                tenantId: "t",
                target: { sessionId: "other" },
                reason: "case 1",
                actor,
            }),
        ).rejects.toBeInstanceOf(SessionNotFound);
        expect(holds.create).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it("lifts a hold of the tenant and records it, a missing one is not found", async () => {
        const { legalHolds, holds, record } = setup();
        const stored = {
            id: "h",
            tenantId: "t",
            sessionId: "s",
            reason: "case 1",
            createdAt: new Date(),
            createdBy: { type: "client" as const, id: "admin" },
        };
        holds.findForTenant.mockResolvedValueOnce(stored);
        await legalHolds.lift({ tenantId: "t", id: "h", actor });
        expect(holds.deleteForTenant).toHaveBeenCalledWith("t", "h");
        expect(record).toHaveBeenCalledWith(
            expect.objectContaining({ action: "lifted", hold: stored }),
        );

        holds.findForTenant.mockResolvedValueOnce(null);
        await expect(
            legalHolds.lift({ tenantId: "t", id: "x", actor }),
        ).rejects.toBeInstanceOf(LegalHoldNotFound);
        expect(record).toHaveBeenCalledOnce();
    });

    it("records no second lift when another request lifted the hold first", async () => {
        const { legalHolds, holds, record } = setup();
        holds.findForTenant.mockResolvedValue({
            id: "h",
            tenantId: "t",
            reference: "r",
            reason: "case 1",
            createdAt: new Date(),
            createdBy: { type: "client", id: "admin" },
        });
        holds.deleteForTenant.mockResolvedValue(false);
        await expect(
            legalHolds.lift({ tenantId: "t", id: "h", actor }),
        ).rejects.toBeInstanceOf(LegalHoldNotFound);
        expect(record).not.toHaveBeenCalled();
    });
});
