import { ConflictError } from "../../shared/domain/conflict-error.js";
import { NotFoundError } from "../../shared/domain/not-found-error.js";
import { SessionDeletionProtection } from "../domain/session-retention.js";

export class SessionNotFound extends NotFoundError {
    constructor() {
        super("Session not found");
        this.name = "SessionNotFound";
    }
}

/** The session may not be deleted: a legal hold or a kept issuance record (HTTP 409). */
export class SessionDeletionRefused extends ConflictError {
    constructor(readonly reasons: readonly SessionDeletionProtection[]) {
        super(
            reasons.includes(SessionDeletionProtection.LegalHold)
                ? "The session is under legal hold and cannot be deleted"
                : "The session issued credentials that carry a status; its issuance record is kept and cannot be deleted",
        );
        this.name = "SessionDeletionRefused";
    }
}
