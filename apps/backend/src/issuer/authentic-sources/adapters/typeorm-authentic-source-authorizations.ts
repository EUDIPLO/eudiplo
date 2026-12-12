import { LessThan, MoreThan, Not, type Repository } from "typeorm";
import type {
    AuthenticSourceAuthorization,
    AuthenticSourceToken,
} from "../domain/authentic-source-authorization.js";
import type { AuthenticSourceAuthorizationEntity } from "../entities/authentic-source-authorization.entity.js";
import type {
    AuthenticSourceAuthorizations,
    PendingAuthenticSourceAuthorization,
} from "../ports/authentic-source-authorizations.js";

/** Authorizations at authentic sources, stored with TypeORM. */
export class TypeOrmAuthenticSourceAuthorizations
    implements AuthenticSourceAuthorizations
{
    constructor(
        private readonly rows: Repository<AuthenticSourceAuthorizationEntity>,
    ) {}

    async createPending(
        pending: Omit<PendingAuthenticSourceAuthorization, "id"> & {
            stateHash: string;
            browserHash: string;
            expiresAt: Date;
        },
    ): Promise<void> {
        await this.rows.save(
            this.rows.create({ ...pending, status: "pending", token: null }),
        );
    }

    async consumePending(
        tenantId: string,
        stateHash: string,
        browserHash: string,
        now: Date,
    ): Promise<PendingAuthenticSourceAuthorization | undefined> {
        const row = await this.rows.findOne({
            where: {
                tenantId,
                stateHash,
                browserHash,
                status: "pending",
                expiresAt: MoreThan(now),
            },
        });
        if (!row) return undefined;
        // Conditional, so that of two parallel callbacks only one proceeds.
        const used = await this.rows.update(
            { id: row.id, status: "pending" },
            { status: "used" },
        );
        if ((used.affected ?? 0) === 0) return undefined;
        return {
            id: row.id,
            tenantId: row.tenantId,
            sessionId: row.sessionId,
            sourceId: row.sourceId,
            authSession: row.authSession,
            request: row.request,
        };
    }

    async saveToken(
        id: string,
        token: AuthenticSourceToken,
        expiresAt: Date,
    ): Promise<void> {
        const row = await this.rows.findOneByOrFail({ id });
        await this.rows.update(id, {
            status: "authorized",
            token: token as never,
            expiresAt,
        });
        // One authorization per session and source: an earlier one goes.
        await this.rows.delete({
            tenantId: row.tenantId,
            sessionId: row.sessionId,
            sourceId: row.sourceId,
            id: Not(id),
        });
    }

    async findAuthorized(
        tenantId: string,
        sessionId: string,
        sourceId: string,
        now: Date,
    ): Promise<AuthenticSourceAuthorization | undefined> {
        await this.rows.delete({
            tenantId,
            sessionId,
            sourceId,
            expiresAt: LessThan(now),
        });
        const row = await this.rows.findOne({
            where: { tenantId, sessionId, sourceId, status: "authorized" },
        });
        if (!row?.token) return undefined;
        return {
            id: row.id,
            tenantId: row.tenantId,
            sessionId: row.sessionId,
            sourceId: row.sourceId,
            token: row.token,
            expiresAt: row.expiresAt,
        };
    }

    async updateToken(id: string, token: AuthenticSourceToken): Promise<void> {
        await this.rows.update(id, { token: token as never });
    }
}
