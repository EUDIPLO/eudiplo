import { describe, expect, it, vi } from "vitest";
import { TxCodeAttempts } from "./tx-code-attempts.js";

describe("TxCodeAttempts", () => {
    const repository = (reserved: number | null) => ({
        reserveTxCodeAttempt: vi.fn().mockResolvedValue(reserved),
        releaseTxCodeAttempt: vi.fn().mockResolvedValue(undefined),
    });

    it.each([
        [1, 5, false],
        [4, 5, false],
        [5, 5, true],
        [6, 5, true],
        [2, 2, true],
    ])("takes attempt %i of %i", async (attempts, limit, last) => {
        const sessions = repository(attempts);
        expect(
            await new TxCodeAttempts(sessions).reserve(
                "tenant-a",
                "session-a",
                limit,
            ),
        ).toEqual({ attempts, last });
        expect(sessions.reserveTxCodeAttempt).toHaveBeenCalledExactlyOnceWith(
            "tenant-a",
            "session-a",
            limit,
        );
    });

    it("takes none when the limit is reached or the session is gone", async () => {
        expect(
            await new TxCodeAttempts(repository(null)).reserve(
                "tenant-a",
                "session-a",
                5,
            ),
        ).toBeUndefined();
    });

    it("gives an attempt back within the tenant", async () => {
        const sessions = repository(1);
        await new TxCodeAttempts(sessions).release("tenant-a", "session-a");
        expect(sessions.releaseTxCodeAttempt).toHaveBeenCalledExactlyOnceWith(
            "tenant-a",
            "session-a",
        );
    });

    it("propagates repository failures", async () => {
        const error = new Error("database unavailable");
        const sessions = {
            reserveTxCodeAttempt: vi.fn().mockRejectedValue(error),
            releaseTxCodeAttempt: vi.fn(),
        };
        await expect(
            new TxCodeAttempts(sessions).reserve("tenant-a", "session-a", 5),
        ).rejects.toBe(error);
    });
});
