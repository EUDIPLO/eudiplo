/** What checkpoints need to read from the event register. */
export interface CheckpointRegister {
    /** Every tenant ID with events, also of tenants that were deleted. */
    tenantIds(): Promise<string[]>;
    /** The tenant's last event, or `undefined` for an empty register. */
    head(
        tenantId: string,
    ): Promise<{ sequence: number; hash: string } | undefined>;
    /** The hash of the tenant's event at `sequence`, if it is stored. */
    hashAt(tenantId: string, sequence: number): Promise<string | undefined>;
}
