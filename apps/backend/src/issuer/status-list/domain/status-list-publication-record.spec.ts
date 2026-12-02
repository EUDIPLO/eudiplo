import { describe, expect, test } from "vitest";
import {
    issuedAtOf,
    isIncludedChange,
    MAX_LISTED_CHANGE_EVENTS,
    PublishedChangesCollector,
    type StatusChangeEventRef,
} from "./status-list-publication-record.js";

const change = (
    sequence: number,
    listVersion?: number,
): StatusChangeEventRef => ({
    eventId: `event-${sequence}`,
    sequence,
    details: listVersion === undefined ? {} : { listVersion },
});

describe("isIncludedChange", () => {
    test("includes changes after the previous publication up to the signed version", () => {
        expect(isIncludedChange(change(1, 3), 2, 5)).toBe(true);
        expect(isIncludedChange(change(1, 5), 2, 5)).toBe(true);
        expect(isIncludedChange(change(1, 2), 2, 5)).toBe(false);
        expect(isIncludedChange(change(1, 6), 2, 5)).toBe(false);
    });

    test("includes every earlier change in a list's first publication", () => {
        expect(isIncludedChange(change(1, 1), null, 5)).toBe(true);
    });

    test("attributes no change recorded without a list version", () => {
        expect(isIncludedChange(change(1), null, 5)).toBe(false);
        expect(isIncludedChange({ details: null }, null, 5)).toBe(false);
    });
});

describe("issuedAtOf", () => {
    const jwt = (payload: unknown) =>
        `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

    test("reads iat from a stored JWT", () => {
        expect(issuedAtOf(jwt({ iat: 1_700_000_000 }))).toBe(1_700_000_000);
    });

    test("has none for a missing or unreadable token", () => {
        expect(issuedAtOf(null)).toBeUndefined();
        expect(issuedAtOf("not-a-jwt")).toBeUndefined();
        expect(issuedAtOf("e30.%%%.sig")).toBeUndefined();
        expect(issuedAtOf(jwt({ iat: "soon" }))).toBeUndefined();
    });
});

describe("PublishedChangesCollector", () => {
    test("counts the included changes with their range and IDs", () => {
        const collector = new PublishedChangesCollector(2, 6);
        collector.add([change(10, 2), change(11, 3), change(12, 7)]);
        collector.add([change(14, 6)]);

        expect(collector.result()).toEqual({
            count: 2,
            firstSequence: 11,
            lastSequence: 14,
            eventIds: ["event-11", "event-14"],
        });
    });

    test("reports none when nothing changed", () => {
        expect(new PublishedChangesCollector(4, 5).result()).toEqual({
            count: 0,
            firstSequence: null,
            lastSequence: null,
            eventIds: [],
        });
    });

    test("lists no IDs beyond the limit, only the number and the range", () => {
        const collector = new PublishedChangesCollector(null, 1000);
        const events = Array.from(
            { length: MAX_LISTED_CHANGE_EVENTS + 1 },
            (_, i) => change(i + 1, i + 1),
        );
        collector.add(events);

        expect(collector.result()).toEqual({
            count: MAX_LISTED_CHANGE_EVENTS + 1,
            firstSequence: 1,
            lastSequence: MAX_LISTED_CHANGE_EVENTS + 1,
        });
    });

    test("lists the IDs at exactly the limit", () => {
        const collector = new PublishedChangesCollector(null, 1000);
        collector.add(
            Array.from({ length: MAX_LISTED_CHANGE_EVENTS }, (_, i) =>
                change(i + 1, i + 1),
            ),
        );
        expect(collector.result().eventIds).toHaveLength(
            MAX_LISTED_CHANGE_EVENTS,
        );
    });
});
