import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionStatus } from "./domain/session-state.js";
import {
    SESSION_EVENTS_ACCESS_CHECK_INTERVAL_MS,
    SESSION_EVENTS_POLL_INTERVAL_MS,
    SessionEventsService,
} from "./session-events.service.js";

describe("SessionEventsService", () => {
    const updatedAt = new Date("2026-10-01T10:00:00.000Z");
    let findStatus: ReturnType<typeof vi.fn>;
    let isAllowed: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
    let service: SessionEventsService;

    /** Subscribes and records the statuses and the completion. */
    function subscribe(
        sessionId = "session-1",
        expiresAt = Date.now() + 3_600_000,
    ) {
        const statuses: string[] = [];
        const messages: unknown[] = [];
        let completed = false;
        const subscription = service
            .getSessionEvents("tenant-1", sessionId, { expiresAt, isAllowed })
            .subscribe({
                next: (message) => {
                    const data = JSON.parse(message.data);
                    messages.push(data);
                    statuses.push(data.status);
                },
                complete: () => {
                    completed = true;
                },
            });
        return {
            statuses,
            messages,
            subscription,
            isCompleted: () => completed,
        };
    }

    function stored(status: SessionStatus) {
        findStatus.mockResolvedValue({ status, updatedAt });
    }

    function live(
        status: SessionStatus,
        sessionId = "session-1",
        tenantId = "tenant-1",
    ) {
        service.handleSessionStatusChanged({
            sessionId,
            tenantId,
            status,
            updatedAt,
        });
    }

    beforeEach(() => {
        vi.useFakeTimers();
        findStatus = vi.fn();
        isAllowed = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
        service = new SessionEventsService({ findStatus } as never);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("starts with the stored status, read for the subscriber's tenant", async () => {
        stored(SessionStatus.Active);

        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(0);

        expect(findStatus).toHaveBeenCalledWith("tenant-1", "session-1");
        expect(stream.messages).toEqual([
            {
                id: "session-1",
                status: "active",
                updatedAt: "2026-10-01T10:00:00.000Z",
            },
        ]);
        expect(stream.isCompleted()).toBe(false);
        stream.subscription.unsubscribe();
    });

    it("emits in-process events once and completes after a terminal status", async () => {
        stored(SessionStatus.Active);
        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(0);

        live(SessionStatus.Fetched);
        live(SessionStatus.Fetched, "other-session");
        stored(SessionStatus.Fetched);
        await vi.advanceTimersByTimeAsync(SESSION_EVENTS_POLL_INTERVAL_MS);
        live(SessionStatus.Completed);

        expect(stream.statuses).toEqual(["active", "fetched", "completed"]);
        expect(stream.isCompleted()).toBe(true);
    });

    it("ignores an in-process event of another tenant's session with the same ID", async () => {
        stored(SessionStatus.Active);
        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(0);

        live(SessionStatus.Completed, "session-1", "tenant-2");

        expect(stream.statuses).toEqual(["active"]);
        expect(stream.isCompleted()).toBe(false);
        stream.subscription.unsubscribe();
    });

    it.each([
        SessionStatus.Completed,
        SessionStatus.Failed,
        SessionStatus.Expired,
        SessionStatus.Cancelled,
    ])(
        "delivers a %s status written by another replica via the database",
        async (status) => {
            stored(SessionStatus.Active);
            const stream = subscribe();
            await vi.advanceTimersByTimeAsync(0);

            stored(status);
            await vi.advanceTimersByTimeAsync(SESSION_EVENTS_POLL_INTERVAL_MS);

            expect(stream.statuses).toEqual(["active", status]);
            expect(stream.isCompleted()).toBe(true);
        },
    );

    it("completes at once for a session that already ended", async () => {
        stored(SessionStatus.Failed);

        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(0);

        expect(stream.statuses).toEqual(["failed"]);
        expect(stream.isCompleted()).toBe(true);
    });

    it("drops a stale read that resolves after a newer live event", async () => {
        let resolveRead: (value: unknown) => void = () => undefined;
        findStatus.mockReturnValue(
            new Promise((resolve) => {
                resolveRead = resolve;
            }),
        );
        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(0);

        live(SessionStatus.Fetched);
        resolveRead({ status: SessionStatus.Active, updatedAt });
        await vi.advanceTimersByTimeAsync(0);

        expect(stream.statuses).toEqual(["fetched"]);
        stream.subscription.unsubscribe();
    });

    it("stops reading the database after unsubscribe", async () => {
        stored(SessionStatus.Active);
        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(SESSION_EVENTS_POLL_INTERVAL_MS);
        const reads = findStatus.mock.calls.length;

        stream.subscription.unsubscribe();
        await vi.advanceTimersByTimeAsync(SESSION_EVENTS_POLL_INTERVAL_MS * 5);

        expect(findStatus).toHaveBeenCalledTimes(reads);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("stops reading the database after completion", async () => {
        stored(SessionStatus.Active);
        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(0);

        live(SessionStatus.Completed);
        const reads = findStatus.mock.calls.length;
        await vi.advanceTimersByTimeAsync(SESSION_EVENTS_POLL_INTERVAL_MS * 5);

        expect(stream.isCompleted()).toBe(true);
        expect(findStatus).toHaveBeenCalledTimes(reads);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("ends the stream when the session no longer exists", async () => {
        findStatus.mockResolvedValue(null);

        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(0);

        expect(stream.statuses).toEqual([]);
        expect(stream.isCompleted()).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("skips a failed read and keeps polling", async () => {
        findStatus.mockRejectedValueOnce(new Error("database unavailable"));
        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(0);
        expect(stream.statuses).toEqual([]);

        stored(SessionStatus.Active);
        await vi.advanceTimersByTimeAsync(SESSION_EVENTS_POLL_INTERVAL_MS);

        expect(stream.statuses).toEqual(["active"]);
        expect(stream.isCompleted()).toBe(false);
        stream.subscription.unsubscribe();
    });

    it("ends the stream when the access token expires", async () => {
        stored(SessionStatus.Active);
        const stream = subscribe("session-1", Date.now() + 10_000);

        await vi.advanceTimersByTimeAsync(9_999);
        expect(stream.isCompleted()).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        expect(stream.isCompleted()).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("keeps the stream of a token that expires later than a timer can wait", async () => {
        stored(SessionStatus.Active);
        const stream = subscribe("session-1", Date.now() + 365 * 86_400_000);

        await vi.advanceTimersByTimeAsync(SESSION_EVENTS_POLL_INTERVAL_MS);

        expect(stream.isCompleted()).toBe(false);
        stream.subscription.unsubscribe();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("ends the stream once the token no longer allows access", async () => {
        stored(SessionStatus.Active);
        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(
            SESSION_EVENTS_ACCESS_CHECK_INTERVAL_MS,
        );
        expect(isAllowed).toHaveBeenCalledOnce();
        expect(stream.isCompleted()).toBe(false);

        isAllowed.mockResolvedValue(false);
        await vi.advanceTimersByTimeAsync(
            SESSION_EVENTS_ACCESS_CHECK_INTERVAL_MS,
        );

        expect(stream.isCompleted()).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("checks the access again after a check that failed", async () => {
        stored(SessionStatus.Active);
        isAllowed.mockRejectedValueOnce(new Error("database unavailable"));
        const stream = subscribe();
        await vi.advanceTimersByTimeAsync(
            SESSION_EVENTS_ACCESS_CHECK_INTERVAL_MS,
        );
        expect(stream.isCompleted()).toBe(false);

        isAllowed.mockResolvedValue(false);
        await vi.advanceTimersByTimeAsync(
            SESSION_EVENTS_ACCESS_CHECK_INTERVAL_MS,
        );

        expect(stream.isCompleted()).toBe(true);
    });
});
