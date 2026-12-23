import {
    acceptsBoundUser,
    isBoundToExternalUser,
    mayBindExternalUser,
} from "../domain/external-authorization.js";
import type { SessionData } from "../domain/session-data.js";
import type { SessionRepository } from "../ports/session.repository.js";
import {
    NO_SESSION_CONTEXT,
    type SessionContext,
} from "../ports/session-context.js";

/**
 * The token names no session it may use. The message is for the log: the
 * wallet gets a generic one.
 */
export class ExternalSessionBindingError extends Error {}

export interface ExternalTokenSession {
    tenantId: string;
    externalIssuer: string;
    externalSubject: string;
    authorizationServerId: string;
    /** The value of the token's binding claim: the offer's `issuer_state`. */
    walletReference: string;
}

/**
 * The issuance session of an external authorization server's access token.
 * The first token redeems the offer and binds its user to the session; later
 * ones must carry the same user.
 */
export class ResolveExternalAuthorizationSession {
    constructor(
        private readonly sessions: Pick<
            SessionRepository,
            "findIssuanceForWalletReference" | "bindExternalAuthorization"
        >,
        private readonly context: SessionContext = NO_SESSION_CONTEXT,
    ) {}

    /**
     * @param authorize Told the session before the user is bound to it. When
     * it throws, the request binds nobody.
     * @throws ExternalSessionBindingError when the token names no session it
     * may redeem, or one of another user
     */
    async execute(
        { tenantId, walletReference, ...authorization }: ExternalTokenSession,
        authorize: (session: SessionData) => void,
    ): Promise<SessionData> {
        if (
            !authorization.externalIssuer ||
            !authorization.externalSubject ||
            !authorization.authorizationServerId ||
            !walletReference
        ) {
            throw new ExternalSessionBindingError(
                "The external token has no issuer, subject, authorization server or session-binding value",
            );
        }
        const session = await this.find(tenantId, walletReference);
        if (isBoundToExternalUser(session, authorization)) {
            assertAcceptsBoundUser(session);
            this.context.bind(session);
            authorize(session);
            return session;
        }
        if (!mayBindExternalUser(session, authorization, new Date()))
            throw new ExternalSessionBindingError(
                `The offer of session ${session.id} (status ${session.status}) belongs to another user or server, was redeemed, has expired or is not for external tokens`,
            );
        this.context.bind(session);
        authorize(session);
        await this.sessions.bindExternalAuthorization(
            tenantId,
            session.id,
            authorization,
        );
        // Read again: with the user bound, whether by this request or by a
        // concurrent one of the same user.
        const bound = await this.find(tenantId, walletReference);
        if (!isBoundToExternalUser(bound, authorization))
            throw new ExternalSessionBindingError(
                `The offer of session ${bound.id} (status ${bound.status}) was redeemed by another user or closed at the same time`,
            );
        assertAcceptsBoundUser(bound);
        return bound;
    }

    private async find(
        tenantId: string,
        walletReference: string,
    ): Promise<SessionData> {
        const session = await this.sessions.findIssuanceForWalletReference(
            tenantId,
            walletReference,
        );
        if (!session)
            throw new ExternalSessionBindingError(
                "No issuance session has the token's session-binding value",
            );
        return session;
    }
}

function assertAcceptsBoundUser(session: SessionData): void {
    if (!acceptsBoundUser(session))
        throw new ExternalSessionBindingError(
            `Session ${session.id} is ${session.status} or of a pre-authorized offer`,
        );
}
