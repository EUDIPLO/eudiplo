import type { LegalHoldData, NewLegalHold } from "../domain/legal-hold.js";

export const LEGAL_HOLD_REPOSITORY = Symbol("LEGAL_HOLD_REPOSITORY");

/** Legal holds of one tenant; every method is scoped to `tenantId`. */
export interface LegalHoldRepository {
    /** Newest first. */
    listForTenant(tenantId: string): Promise<LegalHoldData[]>;
    findForTenant(tenantId: string, id: string): Promise<LegalHoldData | null>;
    create(hold: NewLegalHold): Promise<LegalHoldData>;
    /** Whether a hold was deleted. */
    deleteForTenant(tenantId: string, id: string): Promise<boolean>;
}
