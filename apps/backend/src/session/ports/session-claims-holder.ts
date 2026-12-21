/**
 * Data another module keeps beside a session's claims, such as tokens and
 * claims from an authentic source. Retention removes it together with the
 * claims of its session.
 */
export interface SessionClaimsHolder {
    /**
     * Up to `limit` of the tenant's sessions created before `createdBefore`
     * that this holder keeps data for, in ascending ID order and after
     * `after`, so the caller can read them page by page.
     */
    heldSessionIds(
        tenantId: string,
        createdBefore: Date,
        page: { after?: string; limit: number },
    ): Promise<string[]>;
    /** Remove the data kept for these sessions of the tenant. */
    removeForSessions(
        tenantId: string,
        sessionIds: readonly string[],
    ): Promise<number>;
    /**
     * Remove the data the holder keeps for no existing session of the tenant
     * (a session already deleted, or one never created), once the data
     * itself is older than `createdBefore`. No legal hold can name it.
     * Optional: data deleted with its session needs no such step.
     */
    removeWithoutSession?(
        tenantId: string,
        createdBefore: Date,
    ): Promise<number>;
}
