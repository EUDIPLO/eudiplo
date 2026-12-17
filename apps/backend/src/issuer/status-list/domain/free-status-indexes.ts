/**
 * The indexes of a status list that no credential was given yet.
 *
 * `allocationOrder` holds the list's indexes in the order they are handed
 * out, last one first; only the first `freeCount` of them are still free. A
 * list written by a release before that has no count and keeps exactly its
 * free indexes in `stack`.
 */
export function freeStatusIndexes(list: {
    stack: readonly number[];
    allocationOrder: readonly number[] | null;
    freeCount: number | null;
}): number[] {
    if (list.freeCount === null || list.allocationOrder === null)
        return [...list.stack];
    return list.allocationOrder.slice(0, list.freeCount);
}
