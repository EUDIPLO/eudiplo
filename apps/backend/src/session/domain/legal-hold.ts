import { NotFoundError } from "../../shared/domain/not-found-error.js";

/** Who set a legal hold, as the audit log names actors. */
export interface LegalHoldActor {
    type: "user" | "client" | "system";
    id?: string;
}

/** A hold names exactly one of a session or a reference. */
export type LegalHoldTarget =
    | { sessionId: string; reference?: undefined }
    | { reference: string; sessionId?: undefined };

export interface LegalHoldData {
    id: string;
    tenantId: string;
    sessionId?: string | null;
    reference?: string | null;
    reason: string;
    createdAt: Date;
    createdBy: LegalHoldActor;
}

export type NewLegalHold = Omit<LegalHoldData, "createdAt">;

export class LegalHoldNotFound extends NotFoundError {
    constructor(id: string) {
        super(`Legal hold '${id}' not found`);
        this.name = "LegalHoldNotFound";
    }
}
