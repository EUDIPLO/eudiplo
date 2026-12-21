import type {
    Repository,
    SelectQueryBuilder,
    UpdateQueryBuilder,
} from "typeorm";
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

/** Unaliased, for the UPDATE statements. */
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
        const query = this.withClaims(
            this.rows
                .createQueryBuilder("c")
                .innerJoin(Session, "s", NAMED_SESSION)
                .select("DISTINCT c.issuerState", "sessionId")
                .where("c.tenantId = :tenantId", { tenantId })
                .andWhere("s.createdAt < :createdBefore", { createdBefore }),
        );
        if (page.after !== undefined)
            query.andWhere("c.issuerState > :after", { after: page.after });
        const rows = await query
            .orderBy("c.issuerState", "ASC")
            .limit(page.limit)
            .getRawMany<{ sessionId: string }>();
        return rows.map((row) => row.sessionId);
    }

    async removeForSessions(
        tenantId: string,
        sessionIds: readonly string[],
    ): Promise<number> {
        if (sessionIds.length === 0) return 0;
        return this.clear(
            this.rows
                .createQueryBuilder()
                .update()
                .where("tenantId = :tenantId", { tenantId })
                .andWhere("issuerState IN (:...sessionIds)", {
                    sessionIds: [...sessionIds],
                })
                // Counts only the rows that still held claims.
                .andWhere(HOLDS_CLAIMS),
        );
    }

    async removeWithoutSession(
        tenantId: string,
        createdBefore: Date,
    ): Promise<number> {
        let removed = 0;
        for (;;) {
            const ids = await this.withClaims(
                this.rows
                    .createQueryBuilder("c")
                    .leftJoin(Session, "s", NAMED_SESSION)
                    .select("c.id", "id")
                    .where("c.tenantId = :tenantId", { tenantId })
                    .andWhere("c.createdAt < :createdBefore", {
                        createdBefore,
                    })
                    .andWhere("s.id IS NULL"),
            )
                .limit(this.batchSize)
                .getRawMany<{ id: string }>();
            if (ids.length === 0) break;
            removed += await this.clear(
                this.rows
                    .createQueryBuilder()
                    .update()
                    .where("tenantId = :tenantId", { tenantId })
                    .andWhere("id IN (:...ids)", {
                        ids: ids.map((row) => row.id),
                    }),
            );
            if (ids.length < this.batchSize) break;
        }
        return removed;
    }

    /** Only chained sessions that still hold upstream claims. */
    private withClaims(
        query: SelectQueryBuilder<ChainedAsSessionEntity>,
    ): SelectQueryBuilder<ChainedAsSessionEntity> {
        return query.andWhere(
            "(c.upstreamIdTokenClaims IS NOT NULL OR c.upstreamAccessTokenClaims IS NOT NULL)",
        );
    }

    private async clear(
        query: UpdateQueryBuilder<ChainedAsSessionEntity>,
    ): Promise<number> {
        // Raw NULL, so the encrypting transformer does not see the value.
        const result = await query
            .set({
                upstreamIdTokenClaims: () => "NULL",
                upstreamAccessTokenClaims: () => "NULL",
            })
            .execute();
        return result.affected ?? 0;
    }
}
