import type { Repository, SelectQueryBuilder } from "typeorm";
import { Session } from "../../../../../session/entities/session.entity.js";
import type { SessionClaimsHolder } from "../../../../../session/ports/session-claims-holder.js";
import type { ChainedAsSessionEntity } from "../shared/entities/chained-as-session.entity.js";

/** Rows changed at once, to keep each statement small. */
const BATCH_SIZE = 500;

/**
 * The issuance session a chained session names. `issuerState` is a varchar
 * and may hold a value that is no UUID; PostgreSQL compares it with the
 * `uuid` session ID only as text, so the cast is on the session's side.
 * The join runs once per tenant and retention run, on rows the tenant and
 * creation time already narrow.
 */
const NAMED_SESSION =
    "CAST(s.id AS varchar) = c.issuerState AND s.tenantId = c.tenantId";

/** Unaliased, for the UPDATE statement. */
const HOLDS_CLAIMS =
    "(upstreamIdTokenClaims IS NOT NULL OR upstreamAccessTokenClaims IS NOT NULL)";

/**
 * The chained authorization server keeps the person's claims from the
 * upstream provider (`upstreamIdTokenClaims`, `upstreamAccessTokenClaims`)
 * beside its session, which outlives the issuance session's claims as long
 * as its refresh token is valid. Retention clears them with the claims of
 * the issuance session the chained session names (`issuerState`), and those
 * of a chained session without one once it is past the claim retention
 * itself. The session row, its refresh token and a sealed grant stay: a
 * sealed refresh token carries its claims, and an opaque one is refused
 * once the claims are removed.
 */
export class TypeOrmChainedAsUpstreamClaimsRetention
    implements SessionClaimsHolder
{
    constructor(
        private readonly rows: Repository<ChainedAsSessionEntity>,
        private readonly batchSize = BATCH_SIZE,
    ) {}

    async heldSessionIds(
        tenantId: string,
        createdBefore: Date,
        page: { after?: string; limit: number },
    ): Promise<string[]> {
        const query = this.holding(tenantId)
            .innerJoin(Session, "s", NAMED_SESSION)
            .select("DISTINCT c.issuerState", "sessionId")
            .andWhere("s.createdAt < :createdBefore", { createdBefore });
        if (page.after !== undefined)
            query.andWhere("c.issuerState > :after", { after: page.after });
        const rows = await query
            .orderBy("c.issuerState", "ASC")
            .limit(page.limit)
            .getRawMany<{ sessionId: string }>();
        return rows.map((row) => row.sessionId);
    }

    removeForSessions(
        tenantId: string,
        sessionIds: readonly string[],
    ): Promise<number> {
        return this.clear(tenantId, "issuerState", sessionIds);
    }

    async removeWithoutSession(
        tenantId: string,
        createdBefore: Date,
    ): Promise<number> {
        let removed = 0;
        for (;;) {
            const rows = await this.holding(tenantId)
                .leftJoin(Session, "s", NAMED_SESSION)
                .select("c.id", "id")
                .andWhere("c.createdAt < :createdBefore", { createdBefore })
                .andWhere("s.id IS NULL")
                .limit(this.batchSize)
                .getRawMany<{ id: string }>();
            const ids = rows.map((row) => row.id);
            removed += await this.clear(tenantId, "id", ids);
            if (ids.length < this.batchSize) break;
        }
        return removed;
    }

    /** The tenant's chained sessions that still hold upstream claims. */
    private holding(
        tenantId: string,
    ): SelectQueryBuilder<ChainedAsSessionEntity> {
        return this.rows
            .createQueryBuilder("c")
            .where("c.tenantId = :tenantId", { tenantId })
            .andWhere(
                "(c.upstreamIdTokenClaims IS NOT NULL OR c.upstreamAccessTokenClaims IS NOT NULL)",
            );
    }

    /**
     * Clears the upstream claims of the tenant's chained sessions whose
     * `column` is one of `values`; counts only rows that still held claims.
     */
    private async clear(
        tenantId: string,
        column: "id" | "issuerState",
        values: readonly string[],
    ): Promise<number> {
        if (values.length === 0) return 0;
        // Raw NULL, so the encrypting transformer does not see the value.
        const result = await this.rows
            .createQueryBuilder()
            .update()
            .set({
                upstreamIdTokenClaims: () => "NULL",
                upstreamAccessTokenClaims: () => "NULL",
            })
            .where("tenantId = :tenantId", { tenantId })
            .andWhere(`${column} IN (:...values)`, { values: [...values] })
            .andWhere(HOLDS_CLAIMS)
            .execute();
        return result.affected ?? 0;
    }
}
