import { In, type Repository } from "typeorm";
import type { SessionClaimsHolder } from "../../../session/ports/session-claims-holder.js";
import type { AuthenticSourceAuthorizationEntity } from "../entities/authentic-source-authorization.entity.js";

/**
 * Authorizations at authentic sources hold tokens and the person's claims,
 * so retention removes them together with the claims of their session.
 */
export class TypeOrmAuthenticSourceRetention implements SessionClaimsHolder {
    constructor(
        private readonly rows: Repository<AuthenticSourceAuthorizationEntity>,
    ) {}

    async heldSessionIds(
        tenantId: string,
        createdBefore: Date,
        page: { after?: string; limit: number },
    ): Promise<string[]> {
        const query = this.rows
            .createQueryBuilder("a")
            .innerJoin("a.session", "s")
            .select("DISTINCT a.sessionId", "sessionId")
            .where("a.tenantId = :tenantId", { tenantId })
            .andWhere("s.createdAt < :createdBefore", { createdBefore });
        if (page.after !== undefined)
            query.andWhere("a.sessionId > :after", { after: page.after });
        const rows = await query
            .orderBy("a.sessionId", "ASC")
            .limit(page.limit)
            .getRawMany<{ sessionId: string }>();
        return rows.map((row) => row.sessionId);
    }

    async removeForSessions(
        tenantId: string,
        sessionIds: readonly string[],
    ): Promise<number> {
        if (sessionIds.length === 0) return 0;
        const result = await this.rows.delete({
            tenantId,
            sessionId: In([...sessionIds]),
        });
        return result.affected ?? 0;
    }
}
