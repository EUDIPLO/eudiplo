import { describe, expect, it } from "vitest";
import {
    latestAttemptWhileWaiting,
    nextAttemptAt,
} from "./webhook-retry-policy.js";

const t = new Date("2026-12-01T10:00:00.000Z");
const delay = (failed: number, random: number) =>
    nextAttemptAt(t, failed, () => random).getTime() - t.getTime();

describe("nextAttemptAt", () => {
    it("starts with 10 seconds and doubles per failed attempt", () => {
        expect([0, 1, 2, 3, 4].map((n) => delay(n, 0.5))).toEqual([
            10_000, 10_000, 20_000, 40_000, 80_000,
        ]);
    });

    it("waits at most one hour, also after many attempts", () => {
        expect(delay(20, 0.5)).toBe(3_600_000);
        expect(delay(1000, 0.5)).toBe(3_600_000);
    });

    it("spreads attempts by ±20%", () => {
        expect(delay(1, 0)).toBe(8_000);
        expect(delay(1, 0.999_999)).toBeLessThanOrEqual(12_000);
        expect(delay(1, 0.999_999)).toBeGreaterThan(11_990);
    });
});

describe("latestAttemptWhileWaiting", () => {
    const wait = (random: number) =>
        latestAttemptWhileWaiting(t, () => random).getTime() - t.getTime();

    it("is one minute after the last attempt", () => {
        expect(wait(0.5)).toBe(60_000);
    });

    it("spreads attempts by ±20%", () => {
        expect(wait(0)).toBe(48_000);
        expect(wait(0.999_999)).toBeLessThanOrEqual(72_000);
        expect(wait(0.999_999)).toBeGreaterThan(71_990);
    });
});
