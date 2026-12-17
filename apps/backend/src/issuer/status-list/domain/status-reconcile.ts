import {
    STATUS_REVOKED,
    STATUS_SUSPENDED,
    STATUS_VALID,
    statusValueFits,
} from "./status-value.js";

/**
 * Where a status change comes from: the stored register, or an export of
 * it taken before a restore that rolled the register back as well.
 */
export type ReconcileSource = "register" | "export";

/** The latest `credential.status_changed` event of one entry. */
export interface RegisterEntryStatus {
    status: number;
    /** Sequence number of the event in the register it comes from. */
    sequence: number;
    /** Defaults to `register`. */
    source?: ReconcileSource;
}

/** A status the register holds and the list does not, re-applied. */
export interface ReapplyEntry {
    index: number;
    /** The value the list holds. */
    listStatus: number;
    /** The value of the latest event in the register. */
    status: number;
    /** Sequence number of that event. */
    sequence: number;
    source: ReconcileSource;
}

/** A difference between list and register that is left as it is. */
export interface KeptDifference {
    index: number;
    listStatus: number;
    registerStatus: number;
    sequence: number;
    source: ReconcileSource;
}

/** What reconciling one status list with the register changes. */
export interface ListReconcilePlan {
    /** Entries set to the status of their latest register event. */
    reapply: ReapplyEntry[];
    /**
     * Differences that are not re-applied because they would move an entry
     * away from a final state, for example reinstate a suspended entry, or
     * because the list's bits per entry cannot hold the status.
     */
    kept: KeptDifference[];
    /**
     * Free indexes the register names (an issued credential or a status
     * change), taken off the list's free indexes so they are not handed out
     * again.
     */
    reserve: number[];
    /** Indexes the register names that the list does not have. */
    outOfRange: number[];
}

/**
 * Whether reconciling may set an entry from `current` to `target`. Only
 * changes toward a final state are re-applied: a revocation always (it is
 * final), a suspension only of a valid entry. Never a reinstatement, never
 * a change of a revoked entry, and never other values, whose meaning the
 * list defines.
 */
export function reconcileTransitionAllowed(
    current: number,
    target: number,
): boolean {
    if (current === target || current === STATUS_REVOKED) return false;
    if (target === STATUS_REVOKED) return true;
    return target === STATUS_SUSPENDED && current === STATUS_VALID;
}

/**
 * Compare one status list with the register: the latest status change per
 * entry and the indexes of issued credentials (`credential.prepared`).
 */
export function planListReconcile(
    list: {
        elements: readonly number[];
        /** The indexes no credential was given yet. */
        free: readonly number[];
        bits: number;
    },
    latest: ReadonlyMap<number, RegisterEntryStatus>,
    issuedIndexes: ReadonlySet<number>,
): ListReconcilePlan {
    const plan: ListReconcilePlan = {
        reapply: [],
        kept: [],
        reserve: [],
        outOfRange: [],
    };
    const named = new Set<number>([...issuedIndexes, ...latest.keys()]);
    const inList = (index: number) =>
        Number.isInteger(index) && index >= 0 && index < list.elements.length;
    plan.outOfRange.push(
        ...[...named].filter(
            (index) => Number.isInteger(index) && index >= 0 && !inList(index),
        ),
    );
    for (const [index, event] of latest) {
        if (inList(index)) planEntry(plan, list, index, event);
    }
    const free = new Set(list.free);
    for (const index of named) {
        if (free.has(index)) plan.reserve.push(index);
    }
    plan.reapply.sort((a, b) => a.index - b.index);
    plan.kept.sort((a, b) => a.index - b.index);
    plan.reserve.sort((a, b) => a - b);
    plan.outOfRange.sort((a, b) => a - b);
    return plan;
}

/** Put one entry whose register status differs from the list into the plan. */
function planEntry(
    plan: ListReconcilePlan,
    list: { elements: readonly number[]; bits: number },
    index: number,
    event: RegisterEntryStatus,
): void {
    const listStatus = list.elements[index] ?? STATUS_VALID;
    if (listStatus === event.status) return;
    const source = event.source ?? "register";
    if (
        statusValueFits(event.status, list.bits) &&
        reconcileTransitionAllowed(listStatus, event.status)
    ) {
        plan.reapply.push({
            index,
            listStatus,
            status: event.status,
            sequence: event.sequence,
            source,
        });
    } else {
        plan.kept.push({
            index,
            listStatus,
            registerStatus: event.status,
            sequence: event.sequence,
            source,
        });
    }
}

/** Whether a plan changes the stored list. */
export function planChangesList(plan: ListReconcilePlan): boolean {
    return plan.reapply.length > 0 || plan.reserve.length > 0;
}
