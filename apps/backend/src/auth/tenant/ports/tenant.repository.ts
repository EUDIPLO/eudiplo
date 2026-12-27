import type { TenantData, TenantUpdate } from "../domain/tenant-data.js";
export const TENANT_REPOSITORY = Symbol("TENANT_REPOSITORY");
export interface TenantRepository {
    count(): Promise<number>;
    list(): Promise<TenantData[]>;
    findActive(id: string): Promise<TenantData | null>;
    findById(id: string): Promise<TenantData | null>;
    getWithClients(id: string): Promise<TenantData>;
    /** The tenant a token names, with its clients. */
    getForToken(
        id: string,
    ): Promise<{ tenant: TenantData; tokensValidAfter: Date | null }>;
    save(tenant: TenantUpdate & { id: string }): Promise<TenantData>;
    update(id: string, data: TenantUpdate): Promise<void>;
    /**
     * Sets `tokensValidAfter` if it still is `expected`, in one step.
     * @returns Whether it was
     */
    replaceTokensValidAfter(
        id: string,
        expected: Date | null,
        next: Date | null,
    ): Promise<boolean>;
    delete(id: string): Promise<void>;
    /**
     * Deletes the tenant if its `tokensValidAfter` still is `claim`.
     * @returns Whether it was
     */
    deleteClaimed(id: string, claim: Date): Promise<boolean>;
}
