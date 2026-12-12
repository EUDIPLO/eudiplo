import { describe, expect, it, vi } from "vitest";
import type { NewSession, SessionData } from "../domain/session-data.js";
import { CreateSession } from "./create-session.js";

const NO_EVENTS = { publishCreated: () => undefined };

describe("CreateSession", () => {
    it("returns the persisted session", async () => {
        const created = {
            id: "session-1",
            tenantId: "tenant-1",
        } as SessionData;
        const create = vi.fn().mockResolvedValue(created);
        const useCase = new CreateSession({ create }, NO_EVENTS);
        const input = { id: "session-1", tenantId: "tenant-1" } as NewSession;

        await expect(useCase.execute(input)).resolves.toBe(created);
        expect(create).toHaveBeenCalledExactlyOnceWith(input);
    });

    it("binds the created session to the request context", async () => {
        const created = {
            id: "session-1",
            tenantId: "tenant-1",
        } as SessionData;
        const context = { bind: vi.fn() };
        const useCase = new CreateSession(
            { create: vi.fn().mockResolvedValue(created) },
            NO_EVENTS,
            context,
        );

        await useCase.execute({ id: "session-1", tenantId: "tenant-1" });

        expect(context.bind).toHaveBeenCalledExactlyOnceWith(created);
    });

    it("propagates persistence failures", async () => {
        const failure = new Error("database unavailable");
        const events = { publishCreated: vi.fn() };
        const useCase = new CreateSession(
            { create: vi.fn().mockRejectedValue(failure) },
            events,
        );

        await expect(
            useCase.execute({
                id: "session-1",
                tenantId: "tenant-1",
            } as NewSession),
        ).rejects.toBe(failure);
        expect(events.publishCreated).not.toHaveBeenCalled();
    });

    it.each([
        [
            { requestId: "pid-presentation" },
            { sessionType: "verification", configId: "pid-presentation" },
        ],
        [
            { credentialConfigurationIds: ["pid"] },
            { sessionType: "issuance", configId: "pid" },
        ],
        [
            { credentialConfigurationIds: ["pid", "mdl"] },
            { sessionType: "issuance", configId: "multiple" },
        ],
    ])("announces the created session %o", async (fields, labels) => {
        const created = {
            id: "session-1",
            tenantId: "tenant-1",
            ...fields,
        } as SessionData;
        const events = { publishCreated: vi.fn() };
        await new CreateSession(
            { create: vi.fn().mockResolvedValue(created) },
            events,
        ).execute({ id: "session-1", tenantId: "tenant-1" });
        expect(events.publishCreated).toHaveBeenCalledExactlyOnceWith({
            sessionId: "session-1",
            tenantId: "tenant-1",
            ...labels,
        });
    });
});
