import { describe, expect, it } from "vitest";
import { MAX_CREDENTIAL_TIME_GRANULARITY_SECONDS } from "../../../issuer/configuration/credentials/domain/credential-lifetime.js";
import { ROTATION_TAIL_MARGIN_MS, rotationDue } from "./rotation-due.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60;
const now = new Date("2026-11-27T00:00:00Z");
const days = (n: number) => new Date(now.getTime() + n * DAY_MS);

describe("rotationDue", () => {
    it("leaves a margin for one daily check and the coarsest rounding of an expiry", () => {
        expect(ROTATION_TAIL_MARGIN_MS).toBeGreaterThanOrEqual(
            DAY_MS + MAX_CREDENTIAL_TIME_GRANULARITY_SECONDS * 1000,
        );
    });

    it("is due once the interval has passed", () => {
        expect(
            rotationDue({
                now,
                lastRotation: days(-90),
                intervalDays: 90,
                activeCertificateEnd: days(275),
                newCertificateEnd: days(365),
            }),
        ).toEqual({ due: true, reason: "interval", uncoveredTail: false });
    });

    it("is not due within the interval while the certificate covers the longest lifetime", () => {
        expect(
            rotationDue({
                now,
                lastRotation: days(-10),
                intervalDays: 90,
                activeCertificateEnd: days(355),
                newCertificateEnd: days(365),
                longestSignedLifetimeSeconds: 30 * DAY,
            }),
        ).toEqual({ due: false, uncoveredTail: false });
    });

    it("is due before the interval when the certificate has less validity left than the longest lifetime", () => {
        // Certificate valid 365 days, rotation every 400 days, credentials
        // valid 30 days: the key may sign for 335 days only.
        expect(
            rotationDue({
                now,
                lastRotation: days(-336),
                intervalDays: 400,
                activeCertificateEnd: days(29),
                newCertificateEnd: days(365),
                longestSignedLifetimeSeconds: 30 * DAY,
            }),
        ).toEqual({ due: true, reason: "tail", uncoveredTail: false });
    });

    it("keeps a margin of one daily check and the expiry rounding", () => {
        const input = {
            now,
            lastRotation: days(-10),
            intervalDays: 90,
            newCertificateEnd: days(365),
            longestSignedLifetimeSeconds: 30 * DAY,
        };
        const justCovered = new Date(
            days(30).getTime() + ROTATION_TAIL_MARGIN_MS,
        );
        expect(
            rotationDue({ ...input, activeCertificateEnd: justCovered }).due,
        ).toBe(false);
        expect(
            rotationDue({
                ...input,
                activeCertificateEnd: new Date(justCovered.getTime() - 1),
            }).due,
        ).toBe(true);
    });

    it("does not rotate early when a new certificate could not cover the lifetime either", () => {
        expect(
            rotationDue({
                now,
                lastRotation: days(-10),
                intervalDays: 90,
                activeCertificateEnd: days(20),
                newCertificateEnd: days(30),
                longestSignedLifetimeSeconds: 365 * DAY,
            }),
        ).toEqual({ due: false, uncoveredTail: true });
    });

    it("still rotates on the interval when the lifetime cannot be covered", () => {
        expect(
            rotationDue({
                now,
                lastRotation: days(-90),
                intervalDays: 90,
                activeCertificateEnd: days(20),
                newCertificateEnd: days(30),
                longestSignedLifetimeSeconds: 365 * DAY,
            }),
        ).toEqual({ due: true, reason: "interval", uncoveredTail: true });
    });

    it("is never due without an interval and without a lifetime to cover", () => {
        expect(
            rotationDue({
                now,
                lastRotation: days(-1000),
                intervalDays: null,
                activeCertificateEnd: days(1),
                newCertificateEnd: days(365),
            }),
        ).toEqual({ due: false, uncoveredTail: false });
    });
});
