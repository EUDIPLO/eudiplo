import { describe, expect, test } from "vitest";
import {
    planChangesList,
    planListReconcile,
    reconcileTransitionAllowed,
} from "./status-reconcile.js";

const latest = (entries: [number, number, number][]) =>
    new Map(
        entries.map(([index, status, sequence]) => [
            index,
            { status, sequence },
        ]),
    );

describe("reconcileTransitionAllowed", () => {
    test.each([
        [0, 1, true],
        [2, 1, true],
        [0, 2, true],
        [3, 1, true],
        [1, 0, false],
        [1, 2, false],
        [2, 0, false],
        [0, 0, false],
        [1, 1, false],
        [0, 3, false],
        [3, 2, false],
    ])("from %i to %i: %s", (current, target, allowed) => {
        expect(reconcileTransitionAllowed(current, target)).toBe(allowed);
    });
});

describe("planListReconcile", () => {
    test("re-applies a revocation the list lost and keeps a reinstatement", () => {
        const plan = planListReconcile(
            { elements: [0, 2, 1, 0], stack: [], bits: 2 },
            latest([
                [0, 1, 7],
                [1, 0, 8],
                [2, 0, 9],
                [3, 0, 10],
            ]),
            new Set(),
        );
        expect(plan.reapply).toEqual([
            {
                index: 0,
                listStatus: 0,
                status: 1,
                sequence: 7,
                source: "register",
            },
        ]);
        expect(plan.kept).toEqual([
            {
                index: 1,
                listStatus: 2,
                registerStatus: 0,
                sequence: 8,
                source: "register",
            },
            {
                index: 2,
                listStatus: 1,
                registerStatus: 0,
                sequence: 9,
                source: "register",
            },
        ]);
        expect(planChangesList(plan)).toBe(true);
    });

    test("re-applies a suspension of a valid entry", () => {
        const plan = planListReconcile(
            { elements: [0, 0], stack: [], bits: 2 },
            latest([[1, 2, 3]]),
            new Set(),
        );
        expect(plan.reapply).toEqual([
            {
                index: 1,
                listStatus: 0,
                status: 2,
                sequence: 3,
                source: "register",
            },
        ]);
    });

    test("takes free indexes the register names off the stack", () => {
        const plan = planListReconcile(
            { elements: [0, 0, 0, 0], stack: [3, 2, 1], bits: 1 },
            latest([[1, 1, 4]]),
            new Set([2, 0]),
        );
        expect(plan.reserve).toEqual([1, 2]);
        expect(plan.reapply.map((entry) => entry.index)).toEqual([1]);
    });

    test("keeps a status the list's bits cannot hold", () => {
        const plan = planListReconcile(
            { elements: [0, 0], stack: [], bits: 1 },
            latest([[1, 2, 3]]),
            new Set(),
        );
        expect(plan.reapply).toEqual([]);
        expect(plan.kept).toEqual([
            {
                index: 1,
                listStatus: 0,
                registerStatus: 2,
                sequence: 3,
                source: "register",
            },
        ]);
    });

    test("reports indexes the list does not have", () => {
        const plan = planListReconcile(
            { elements: [0, 0], stack: [], bits: 1 },
            latest([[5, 1, 2]]),
            new Set([7]),
        );
        expect(plan.outOfRange).toEqual([5, 7]);
        expect(plan.reapply).toEqual([]);
        expect(planChangesList(plan)).toBe(false);
    });

    test("changes nothing when list and register agree", () => {
        const plan = planListReconcile(
            { elements: [1, 0], stack: [], bits: 1 },
            latest([[0, 1, 2]]),
            new Set([1]),
        );
        expect(plan).toEqual({
            reapply: [],
            kept: [],
            reserve: [],
            outOfRange: [],
        });
    });
});
