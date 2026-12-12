import { MoreThan, type Repository } from "typeorm";
import type { InteractiveAuthSessionEntity } from "../../issuance/oid4vci/entities/interactive-auth-session.entity.js";
import type {
    AuthenticSourceStep,
    AuthenticSourceSteps,
    WalletReturn,
} from "../ports/authentic-source-steps.js";

const ACTION_TYPE = "authentic_source_authorization";

/** The authentic source step of the current IAE action, or undefined. */
function currentAuthenticSourceId(
    session: Pick<
        InteractiveAuthSessionEntity,
        "iaeActions" | "currentStepIndex"
    >,
): string | undefined {
    if (!session.iaeActions) return undefined;
    let actions: unknown;
    try {
        actions = JSON.parse(session.iaeActions);
    } catch {
        return undefined;
    }
    if (!Array.isArray(actions)) return undefined;
    const action = actions[session.currentStepIndex] as
        | { type?: unknown; authenticSourceId?: unknown }
        | undefined;
    return action?.type === ACTION_TYPE &&
        typeof action.authenticSourceId === "string"
        ? action.authenticSourceId
        : undefined;
}

function returnOf(
    session: Pick<
        InteractiveAuthSessionEntity,
        "redirectUri" | "state" | "authSession"
    >,
): WalletReturn {
    return {
        redirectUri: session.redirectUri ?? undefined,
        state: session.state ?? undefined,
        authSession: session.authSession,
    };
}

/** The interactive authorization sessions, stored with TypeORM. */
export class TypeOrmAuthenticSourceSteps implements AuthenticSourceSteps {
    constructor(
        private readonly sessions: Repository<InteractiveAuthSessionEntity>,
    ) {}

    async take(
        tenantId: string,
        requestUri: string,
        clientId: string | undefined,
        now: Date,
    ): Promise<AuthenticSourceStep | undefined> {
        const session = await this.sessions.findOne({
            where: {
                tenantId,
                requestUri,
                parExpiresAt: MoreThan(now),
                expiresAt: MoreThan(now),
            },
        });
        if (!session) return undefined;
        if ((session.clientId ?? undefined) !== clientId) return undefined;
        const sourceId = currentAuthenticSourceId(session);
        if (!sourceId) return undefined;
        // Used once: a second request with the same request_uri finds
        // nothing, so the authorization runs in one browser only.
        const taken = await this.sessions.update(
            { id: session.id, requestUri },
            { requestUri: null as never, parExpiresAt: null as never },
        );
        if ((taken.affected ?? 0) === 0) return undefined;
        return {
            authSession: session.authSession,
            tenantId,
            sessionId: session.issuerState ?? undefined,
            sourceId,
        };
    }

    async complete(
        tenantId: string,
        authSession: string,
        now: Date,
    ): Promise<WalletReturn | undefined> {
        const session = await this.sessions.findOne({
            where: { tenantId, authSession, expiresAt: MoreThan(now) },
        });
        if (!session || !currentAuthenticSourceId(session)) return undefined;
        const updated = await this.sessions.update(
            {
                id: session.id,
                currentStepIndex: session.currentStepIndex,
            },
            { status: "web_auth_completed" },
        );
        if ((updated.affected ?? 0) === 0) return undefined;
        return returnOf(session);
    }

    async walletReturn(
        tenantId: string,
        authSession: string,
    ): Promise<WalletReturn | undefined> {
        const session = await this.sessions.findOne({
            where: { tenantId, authSession },
        });
        return session ? returnOf(session) : undefined;
    }
}
