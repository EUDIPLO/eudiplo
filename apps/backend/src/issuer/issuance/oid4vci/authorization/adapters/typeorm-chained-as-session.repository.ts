import { IsNull, LessThan, Not, type Repository } from "typeorm";
import { validate as isUuid } from "uuid";
import {
    type ChainedAsSession,
    ChainedAsSessionStatus,
} from "../domain/chained-as-session.js";
import { DEFAULT_REFRESH_TOKEN_LIFETIME_SECONDS } from "../domain/token-grant-rules.js";
import type {
    ChainedAsSessionRepository,
    NewChainedAsSession,
} from "../ports/chained-as-session.repository.js";
import type { ChainedAsSessionEntity } from "../shared/entities/chained-as-session.entity.js";

export class TypeOrmChainedAsSessionRepository
    implements ChainedAsSessionRepository
{
    constructor(
        private readonly sessions: Repository<ChainedAsSessionEntity>,
    ) {}

    create(session: NewChainedAsSession): ChainedAsSession {
        return this.sessions.create(session);
    }

    save(session: ChainedAsSession): Promise<ChainedAsSession> {
        return this.sessions.save(session as ChainedAsSessionEntity);
    }

    findForTenant(
        tenantId: string,
        id: string,
        status: ChainedAsSessionStatus,
    ) {
        // The ID comes from the wallet's request_uri or a callback path and
        // is stored in a `uuid` column. PostgreSQL refuses to compare a value
        // that is not a UUID with that column, so such an ID is unknown.
        if (!isUuid(id)) return Promise.resolve(null);
        return this.sessions.findOne({ where: { id, tenantId, status } });
    }

    async expireIfStatus(
        tenantId: string,
        id: string,
        status: ChainedAsSessionStatus,
    ): Promise<boolean> {
        const result = await this.sessions.update(
            { id, tenantId, status },
            { status: ChainedAsSessionStatus.EXPIRED },
        );
        return (result.affected ?? 0) > 0;
    }

    findByUpstreamState(
        tenantId: string,
        upstreamState: string,
        status: ChainedAsSessionStatus,
    ) {
        return this.sessions.findOne({
            where: { tenantId, upstreamState, status },
        });
    }

    findAuthorizedByCode(tenantId: string, authorizationCodeHash: string) {
        return this.sessions.findOne({
            where: {
                tenantId,
                authorizationCode: authorizationCodeHash,
                status: ChainedAsSessionStatus.AUTHORIZED,
            },
        });
    }

    findByRefreshToken(tenantId: string, refreshTokenHash: string) {
        return this.sessions.findOne({
            where: { tenantId, refreshToken: refreshTokenHash },
        });
    }

    findTokenIssued(tenantId: string, issuerState: string) {
        return this.sessions.find({
            where: {
                tenantId,
                issuerState,
                status: ChainedAsSessionStatus.TOKEN_ISSUED,
            },
        });
    }

    async revokeRefreshToken(tenantId: string, id: string): Promise<boolean> {
        // PostgreSQL refuses to compare a value that is not a UUID with a
        // `uuid` column.
        if (!isUuid(id)) return false;
        const result = await this.sessions.update(
            { id, tenantId, refreshToken: Not(IsNull()) },
            // Expired sessions without a refresh token are deleted.
            { refreshToken: () => "NULL", refreshTokenExpiresAt: () => "NULL" },
        );
        return (result.affected ?? 0) > 0;
    }

    async rotateRefreshToken(
        session: ChainedAsSession,
        redeemedRefreshTokenHash: string,
    ): Promise<boolean> {
        // One conditional UPDATE, so that a revocation or another refresh
        // between the lookup and this write is never overwritten.
        const result = await this.sessions.update(
            {
                id: session.id,
                tenantId: session.tenantId,
                refreshToken: redeemedRefreshTokenHash,
            },
            {
                status: session.status,
                issuerState: session.issuerState,
                accessTokenJti: session.accessTokenJti,
                dpopJkt: session.dpopJkt,
                refreshToken: session.refreshToken,
                refreshTokenExpiresAt: session.refreshTokenExpiresAt,
                expiresAt: session.expiresAt,
                // Claims are only ever dropped at a refresh.
                ...(session.upstreamIdTokenClaims === null && {
                    upstreamIdTokenClaims: null,
                }),
                ...(session.upstreamAccessTokenClaims === null && {
                    upstreamAccessTokenClaims: null,
                }),
            },
        );
        return (result.affected ?? 0) > 0;
    }

    async deleteExpired(now: Date): Promise<number> {
        const expired = LessThan(now);
        // Refresh tokens stored without an expiry (issued before EUDIPLO 9.0)
        // are kept for the default refresh token lifetime.
        const legacyRefreshCutoff = new Date(
            now.getTime() - DEFAULT_REFRESH_TOKEN_LIFETIME_SECONDS * 1000,
        );
        const result = await this.sessions.delete([
            { expiresAt: expired, refreshToken: IsNull() },
            { expiresAt: expired, refreshTokenExpiresAt: expired },
            {
                expiresAt: expired,
                refreshTokenExpiresAt: IsNull(),
                createdAt: LessThan(legacyRefreshCutoff),
            },
        ]);
        return result.affected || 0;
    }
}
