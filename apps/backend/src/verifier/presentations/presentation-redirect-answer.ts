import type { PinoLogger } from "nestjs-pino";
import { noteForSession } from "../../platform/observability/log-context.js";
import type { SessionData } from "../../session/domain/session-data.js";
import { presentationRedirect } from "./domain/presentation-redirect.js";

/**
 * The answer to the wallet that sends the user to `redirectUri` with
 * `params`. Empty, with a warning, when the URI cannot be used: it may come
 * from a webhook or from a configuration stored before it was checked, and
 * must not fail a presentation that is already decided.
 */
export function presentationRedirectAnswer(
    logger: Pick<PinoLogger, "warn">,
    session: Pick<SessionData, "id" | "tenantId">,
    redirectUri: unknown,
    params: Record<string, string>,
): { redirect_uri?: string } {
    const redirect = presentationRedirect(redirectUri, session.id, params);
    if ("uri" in redirect) return { redirect_uri: redirect.uri };
    const message = `The redirect is left out: redirectUri ${redirect.problem}`;
    logger.warn({ sessionId: session.id, tenantId: session.tenantId }, message);
    noteForSession(message);
    return {};
}
