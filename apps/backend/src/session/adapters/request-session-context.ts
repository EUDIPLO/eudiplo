import { Injectable } from "@nestjs/common";
import { bindSessionToLogContext } from "../../platform/observability/log-context.js";
import { SessionLoggerService } from "../logging/session-logger.service.js";
import type { SessionContext } from "../ports/session-context.js";

/**
 * Binds the session to the request's log context and trace, and the notes of
 * the request (`noteForSession`) to the session's log.
 */
@Injectable()
export class RequestSessionContext implements SessionContext {
    constructor(private readonly sessionLog: SessionLoggerService) {}

    bind(session: { id: string; tenantId: string }): void {
        bindSessionToLogContext(session, (note) =>
            this.sessionLog.logNote(
                { sessionId: session.id, tenantId: session.tenantId },
                note,
            ),
        );
    }
}
