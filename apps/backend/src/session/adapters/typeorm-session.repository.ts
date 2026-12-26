import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
    Brackets,
    type FindOptionsWhere,
    In,
    IsNull,
    LessThan,
    MoreThan,
    Not,
    Repository,
    type SelectQueryBuilder,
} from "typeorm";
import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import { isConfigAllowListLimited } from "../../auth/client/domain/config-allow-list.js";
import { hashAuthorizationCode } from "../../issuer/issuance/oid4vci/authorization/domain/token-grant-rules.js";
import { StatusMapping } from "../../issuer/status-list/entities/status-mapping.entity.js";
import { uuidTextExpression } from "../../shared/utils/uuid-text.js";
import type {
    ExternalAuthorization,
    NewSession,
    SessionData,
    SessionResultUpdate,
    SessionUpdate,
} from "../domain/session-data.js";
import {
    type SessionListQuery,
    type SessionSummary,
    type SessionType,
    typeOfSession,
} from "../domain/session-list.js";
import {
    SessionDeletionProtection,
    type SessionRetentionProtection,
} from "../domain/session-retention.js";
import {
    parseSessionSearch,
    type SessionSearch,
    uuidPrefixRange,
} from "../domain/session-search.js";
import {
    OPEN_SESSION_STATUSES,
    type SessionLifecycleContext,
    type SessionStateUpdate,
    SessionStatus,
} from "../domain/session-state.js";
import {
    MAX_FAILURE_CODE_LENGTH,
    type SessionCountFilter,
    type SessionFailureCodeCount,
    type SessionTypeStatusCount,
} from "../domain/session-stats.js";
import { LegalHold } from "../entities/legal-hold.entity.js";
import { Session } from "../entities/session.entity.js";
import { SessionLogEntry } from "../entities/session-log-entry.entity.js";
import type {
    SessionCount,
    SessionCredentialOffer,
    SessionProtectionSubject,
    SessionRepository,
} from "../ports/session.repository.js";

/**
 * A legal hold names the session `s` or its reference. Identifiers are quoted
 * for PostgreSQL; `id` is a uuid there, the hold's `sessionId` a varchar.
 */
function notHeld(postgres: boolean): string {
    const holdId = uuidTextExpression('"h"."sessionId"', postgres);
    // Separate anti-joins let PostgreSQL hash normalized IDs once per hold.
    return `NOT EXISTS (SELECT 1 FROM "legal_hold" "h" WHERE "h"."tenantId" = s.tenantId AND ${holdId} = CAST(s.id AS varchar)) AND NOT EXISTS (SELECT 1 FROM "legal_hold" "h" WHERE "h"."tenantId" = s.tenantId AND "h"."reference" = s.reference)`;
}

/** The session `s` is an issuance session with status entries. */
const IS_ISSUANCE_RECORD = `s.requestId IS NULL AND EXISTS (SELECT 1 FROM "status_mapping" "m" WHERE "m"."tenantId" = s.tenantId AND "m"."sessionId" = CAST(s.id AS varchar))`;

/**
 * Claims, offers, authorization requests, keys, the subject at an external
 * authorization server and the refresh token: cleared after the TTL, so a
 * kept issuance record holds no personal data and no usable token.
 */
const CLAIM_COLUMNS = [
    "credentialPayload",
    "externalSubject",
    "refresh_token",
    "auth_queries",
    "offer",
    "requestObject",
    "responseEncryptionPrivateJwk",
    // Digests of personal claims, guessable for short values.
    "subjectBindings",
] as const satisfies readonly (keyof Session)[];

/** Presented credentials and their verification results. */
const EVIDENCE_COLUMNS = [
    "credentials",
] as const satisfies readonly (keyof Session)[];

/** Issuance sessions have no `requestId`, as in {@link typeWhere}. */
const ISSUANCE_CASE = "CASE WHEN s.requestId IS NULL THEN 1 ELSE 0 END";

interface TypeStatusCountRow {
    issuance: number | string | boolean;
    status: SessionStatus;
    count: number | string;
}

/** Replace the selection with counts per session type and status. */
function countByTypeAndStatus(
    query: SelectQueryBuilder<Session>,
): SelectQueryBuilder<Session> {
    return query
        .select(ISSUANCE_CASE, "issuance")
        .addSelect("s.status", "status")
        .addSelect("COUNT(*)", "count")
        .groupBy(ISSUANCE_CASE)
        .addGroupBy("s.status");
}

/** Reads the {@link ISSUANCE_CASE} column of a raw row. */
function sessionTypeOf(issuance: number | string | boolean): SessionType {
    return Number(issuance) === 1 ? "issuance" : "presentation";
}

function toTypeStatusCount(row: TypeStatusCountRow): SessionTypeStatusCount {
    return {
        type: sessionTypeOf(row.issuance),
        status: row.status,
        count: Number(row.count),
    };
}

/** Where clause selecting one session type; any type when omitted. */
function typeWhere(type?: SessionType): FindOptionsWhere<Session> {
    if (type === "issuance") return { requestId: IsNull() };
    if (type === "presentation") return { requestId: Not(IsNull()) };
    return {};
}

@Injectable()
export class TypeOrmSessionRepository implements SessionRepository {
    private readonly logger = new Logger(TypeOrmSessionRepository.name);

    private get postgres(): boolean {
        return this.sessions.manager.connection.options.type === "postgres";
    }

    constructor(
        @InjectRepository(Session)
        private readonly sessions: Repository<Session>,
    ) {}

    async create(session: NewSession): Promise<SessionData> {
        return this.toData(await this.sessions.save(session));
    }

    async updateForTenant(
        tenantId: string,
        id: string,
        update: SessionUpdate,
    ): Promise<number> {
        const result = await this.sessions.update(
            { tenantId, id },
            update as QueryDeepPartialEntity<Session>,
        );
        return result.affected ?? 0;
    }

    async updateUnconsumedForTenant(
        tenantId: string,
        id: string,
        update: SessionUpdate,
    ): Promise<boolean> {
        // One atomic statement: a session that is already finished or past
        // its expiry keeps its final state.
        const base = {
            tenantId,
            id,
            consumed: false,
            status: In([...OPEN_SESSION_STATUSES]),
        };
        const result = await this.sessions.update(
            [
                { ...base, expiresAt: IsNull() },
                { ...base, expiresAt: MoreThan(new Date()) },
            ],
            update as QueryDeepPartialEntity<Session>,
        );
        return (result.affected ?? 0) > 0;
    }

    async consumeRequestUri(
        tenantId: string,
        id: string,
        expiresAt: Date,
        now: Date,
    ): Promise<boolean> {
        if (expiresAt.getTime() <= now.getTime()) return false;
        // Compare-and-set on the expiry read by the caller: the first update
        // replaces it with `now`, so every later update matches no row.
        const result = await this.sessions.update(
            { tenantId, id, request_uri_expires_at: expiresAt },
            { request_uri_expires_at: now },
        );
        return (result.affected ?? 0) > 0;
    }

    findForTenant(tenantId: string, id: string, type?: SessionType) {
        return this.findSession({ tenantId, id, ...typeWhere(type) });
    }

    findByIdForInternalFlow(id: string) {
        return this.findSession({ id });
    }
    findForWalletRequest(walletNonce: string) {
        // Never by session ID: the management API lists it. Never an issuance
        // session (its wallet nonce is the offer's issuer_state) and never an
        // ISO 18013-7 session, which only its own endpoint answers.
        return this.findSession({
            walletNonce,
            dcApiProtocol: IsNull(),
            ...typeWhere("presentation"),
        });
    }
    findIssuanceForWalletReference(tenantId: string, reference: string) {
        return this.findSession({
            tenantId,
            walletNonce: reference,
            ...typeWhere("issuance"),
        });
    }
    async findIssuanceIdsByReference(
        tenantId: string,
        reference: string,
        limit: number,
    ): Promise<string[]> {
        // TypeORM reads `take: 0` as no limit.
        if (limit <= 0) return [];
        const sessions = await this.sessions.find({
            select: { id: true },
            where: { tenantId, reference, ...typeWhere("issuance") },
            order: { id: "ASC" },
            take: limit,
        });
        return sessions.map((session) => session.id);
    }
    findIso18013Session(walletNonce: string) {
        return this.findSession({ walletNonce, dcApiProtocol: "iso-18013-7" });
    }
    findByAuthorizationCode(tenantId: string, codeHash: string) {
        return this.findSession({ tenantId, authorization_code: codeHash });
    }
    findByRefreshToken(tenantId: string, refreshTokenHash: string) {
        return this.findSession({ tenantId, refresh_token: refreshTokenHash });
    }
    findByRequestUri(tenantId: string, request_uri: string) {
        return this.findSession({ tenantId, request_uri });
    }

    async bindExternalAuthorization(
        tenantId: string,
        sessionId: string,
        authorization: ExternalAuthorization,
    ): Promise<boolean> {
        const now = new Date();
        const unbound = {
            tenantId,
            id: sessionId,
            ...typeWhere("issuance"),
            authorizationServerId: authorization.authorizationServerId,
            status: SessionStatus.Active,
            consumed: false,
            externalIssuer: IsNull(),
            externalSubject: IsNull(),
        };
        const result = await this.sessions.update(
            [
                { ...unbound, expiresAt: IsNull() },
                { ...unbound, expiresAt: MoreThan(now) },
            ],
            {
                externalIssuer: authorization.externalIssuer,
                externalSubject: authorization.externalSubject,
                consumed: true,
                consumedAt: now,
            },
        );
        return (result.affected ?? 0) > 0;
    }

    private async findSession(
        where: FindOptionsWhere<Session>,
    ): Promise<SessionData | null> {
        // One statement. `findOneBy` runs two for an entity with an eager
        // relation: one for the ID of the first match, one for its row. The
        // tenant is a to-one join, so a plain LIMIT picks one session too.
        const session = await this.sessions
            .createQueryBuilder("Session")
            .setFindOptions({ where, order: { id: "ASC" } })
            .limit(1)
            .getOne();
        return session ? this.toData(session) : null;
    }

    private toData(session: Session): SessionData {
        const { tenant, ...data } = session;
        return {
            ...data,
            ...(tenant === undefined
                ? {}
                : {
                      tenant:
                          tenant === null
                              ? tenant
                              : {
                                    id: tenant.id,
                                    name: tenant.name,
                                    description: tenant.description,
                                    status: tenant.status,
                                    sessionConfig: tenant.sessionConfig,
                                    statusListConfig: tenant.statusListConfig,
                                    defaultKeyChains: tenant.defaultKeyChains,
                                },
                  }),
        };
    }

    async reserveTxCodeAttempt(
        tenantId: string,
        sessionId: string,
        maxAttempts: number,
    ): Promise<number | null> {
        const where = { id: sessionId, tenantId };
        // The limit is part of the statement: a count read beforehand would
        // let every concurrent request pass.
        const result = await this.sessions.increment(
            { ...where, txCodeFailedAttempts: LessThan(maxAttempts) },
            "txCodeFailedAttempts",
            1,
        );
        if (!result.affected) return null;
        const session = await this.sessions.findOne({
            where,
            select: { id: true, txCodeFailedAttempts: true },
            loadEagerRelations: false,
        });
        return session ? session.txCodeFailedAttempts : null;
    }

    async releaseTxCodeAttempt(
        tenantId: string,
        sessionId: string,
    ): Promise<void> {
        await this.sessions.decrement(
            { id: sessionId, tenantId, txCodeFailedAttempts: MoreThan(0) },
            "txCodeFailedAttempts",
            1,
        );
    }

    async listForTenant(
        tenantId: string,
        query: SessionListQuery,
    ): Promise<{ items: SessionSummary[]; total: number }> {
        const { page, pageSize, sortBy, sortOrder } = query;
        const filtered = this.filteredSessions(tenantId, query);
        // Count separately from the paged, projected query.
        const total = await filtered.clone().getCount();
        const direction = sortOrder === "asc" ? "ASC" : "DESC";
        const sessions = await filtered
            .select([
                "s.id",
                "s.status",
                "s.createdAt",
                "s.updatedAt",
                "s.expiresAt",
                "s.requestId",
                "s.failureCode",
                "s.reference",
            ])
            .orderBy(`s.${sortBy ?? "updatedAt"}`, direction)
            // Tie-breaker so pages neither repeat nor skip equal sort values.
            .addOrderBy("s.id", direction)
            .offset((page - 1) * pageSize)
            .limit(pageSize)
            .getMany();
        return {
            items: sessions.map((session) => ({
                id: session.id,
                status: session.status,
                createdAt: session.createdAt,
                updatedAt: session.updatedAt,
                expiresAt: session.expiresAt ?? null,
                requestId: session.requestId ?? null,
                failureCode: session.failureCode ?? null,
                reference: session.reference ?? null,
            })),
            total,
        };
    }

    async countForTenant(
        tenantId: string,
        filter: SessionCountFilter,
    ): Promise<SessionTypeStatusCount[]> {
        const rows: TypeStatusCountRow[] = await countByTypeAndStatus(
            this.filteredSessions(tenantId, filter),
        ).getRawMany();
        return rows.map(toTypeStatusCount);
    }

    async topFailureCodesForTenant(
        tenantId: string,
        filter: SessionCountFilter & { type: SessionType },
        limit: number,
    ): Promise<SessionFailureCodeCount[]> {
        // Wallets choose the codes of their errors; keep the result small in SQL.
        const code = `SUBSTR(s.failureCode, 1, ${MAX_FAILURE_CODE_LENGTH})`;
        const rows: { code: string; count: number | string }[] =
            await this.filteredSessions(tenantId, {
                ...filter,
                status: [SessionStatus.Failed],
            })
                .andWhere("s.failureCode IS NOT NULL")
                .select(code, "code")
                .addSelect("COUNT(*)", "count")
                .groupBy(code)
                .orderBy("COUNT(*)", "DESC")
                .addOrderBy(code, "ASC")
                .limit(limit)
                .getRawMany();
        return rows.map((row) => ({
            code: row.code,
            count: Number(row.count),
        }));
    }

    async lastUpdatedForTenant(
        tenantId: string,
        {
            status,
            ...filter
        }: SessionCountFilter & { type: SessionType; status: SessionStatus },
    ): Promise<Date | null> {
        // Read through the entity, so both databases return a Date.
        const session = await this.filteredSessions(tenantId, {
            ...filter,
            status: [status],
        })
            .select(["s.id", "s.updatedAt"])
            .orderBy("s.updatedAt", "DESC")
            .limit(1)
            .getOne();
        return session?.updatedAt ?? null;
    }

    /** The tenant's sessions matching every filter of the query. */
    private filteredSessions(
        tenantId: string,
        query: Omit<SessionListQuery, "page" | "pageSize">,
    ): SelectQueryBuilder<Session> {
        const qb = this.sessions
            .createQueryBuilder("s")
            .where("s.tenantId = :tenantId", { tenantId });
        if (query.status?.length)
            qb.andWhere("s.status IN (:...statuses)", {
                statuses: query.status,
            });
        if (query.type === "issuance") qb.andWhere("s.requestId IS NULL");
        else if (query.type === "presentation")
            qb.andWhere("s.requestId IS NOT NULL");
        if (query.createdFrom)
            qb.andWhere("s.createdAt >= :createdFrom", {
                createdFrom: query.createdFrom,
            });
        if (query.createdTo)
            qb.andWhere("s.createdAt <= :createdTo", {
                createdTo: query.createdTo,
            });
        if (query.updatedFrom)
            qb.andWhere("s.updatedAt >= :updatedFrom", {
                updatedFrom: query.updatedFrom,
            });
        if (query.updatedTo)
            qb.andWhere("s.updatedAt <= :updatedTo", {
                updatedTo: query.updatedTo,
            });
        if (query.requestId)
            qb.andWhere("s.requestId = :requestId", {
                requestId: query.requestId,
            });
        if (query.failureCode)
            qb.andWhere("s.failureCode = :failureCode", {
                failureCode: query.failureCode,
            });
        if (query.credentialConfigurationId)
            qb.andWhere(
                ...this.namesCredentialConfiguration(
                    query.credentialConfigurationId,
                ),
            );
        if (query.id) {
            const [idFrom, idTo] = uuidPrefixRange(query.id);
            qb.andWhere("s.id BETWEEN :idFrom AND :idTo", { idFrom, idTo });
        }
        if (query.q)
            qb.andWhere(this.matchesSearch(parseSessionSearch(query.q)));
        for (const type of query.hideOpen ?? []) {
            // `NOT s.consumed` instead of a boolean parameter, which
            // better-sqlite3 cannot bind.
            qb.andWhere(
                `NOT (s.requestId IS ${type === "issuance" ? "" : "NOT "}NULL AND NOT s.consumed AND s.status IN (:...openStatuses))`,
                { openStatuses: [...OPEN_SESSION_STATUSES] },
            );
        }
        // An empty allow-list leaves out every session of its type; `IN ()`
        // is no valid SQL, so it gets a condition of its own.
        const { presentation, issuance } = query.configLimits ?? {};
        if (isConfigAllowListLimited(presentation)) {
            if (presentation.length === 0) {
                qb.andWhere("s.requestId IS NULL");
            } else {
                qb.andWhere(
                    "(s.requestId IS NULL OR s.requestId IN (:...allowedRequestIds))",
                    { allowedRequestIds: presentation },
                );
            }
        }
        if (isConfigAllowListLimited(issuance)) {
            if (issuance.length === 0) {
                qb.andWhere("s.requestId IS NOT NULL");
            } else {
                const [offersOnlyAllowed, parameters] =
                    this.offersOnlyCredentialConfigurations(issuance);
                qb.andWhere(
                    `(s.requestId IS NOT NULL OR (${offersOnlyAllowed}))`,
                    parameters,
                );
            }
        }
        return qb;
    }

    /**
     * Every offered credential configuration is one of `allowed`, a non-empty
     * list (the caller handles an empty one). Never true for a session
     * without stored ids or with an empty list of them.
     */
    private offersOnlyCredentialConfigurations(
        allowed: readonly string[],
    ): [string, { allowedCredentialConfigurationIds: unknown }] {
        const stored =
            "s.credentialConfigurationIds IS NOT NULL AND json_array_length(s.credentialConfigurationIds) > 0";
        return this.sessions.manager.connection.options.type === "postgres"
            ? [
                  `${stored} AND CAST(s.credentialConfigurationIds AS jsonb) <@ CAST(:allowedCredentialConfigurationIds AS jsonb)`,
                  {
                      allowedCredentialConfigurationIds:
                          JSON.stringify(allowed),
                  },
              ]
            : [
                  `${stored} AND NOT EXISTS (SELECT 1 FROM json_each(s.credentialConfigurationIds) WHERE json_each.value NOT IN (:...allowedCredentialConfigurationIds))`,
                  { allowedCredentialConfigurationIds: allowed },
              ];
    }

    /**
     * The session offers the configuration, or the wallet requested it
     * without an offer.
     *
     * JSON array membership; neither dialect can index it, the tenant scope
     * bounds it.
     */
    private namesCredentialConfiguration(
        id: string,
    ): [string, { credentialConfigurationId: string }] {
        return this.sessions.manager.connection.options.type === "postgres"
            ? [
                  "(CAST(s.credentialConfigurationIds AS jsonb) @> CAST(:credentialConfigurationId AS jsonb) OR CAST(s.requestedConfigurationIds AS jsonb) @> CAST(:credentialConfigurationId AS jsonb))",
                  { credentialConfigurationId: JSON.stringify([id]) },
              ]
            : [
                  "(EXISTS (SELECT 1 FROM json_each(s.credentialConfigurationIds) WHERE json_each.value = :credentialConfigurationId) OR EXISTS (SELECT 1 FROM json_each(s.requestedConfigurationIds) WHERE json_each.value = :credentialConfigurationId))",
                  { credentialConfigurationId: id },
              ];
    }

    /** Any identifier of the search matches; a search without identifiers matches nothing. */
    private matchesSearch(search: SessionSearch): Brackets {
        return new Brackets((qb) => {
            qb.where("1 = 0");
            if (search.idPrefix) {
                const [searchIdFrom, searchIdTo] = uuidPrefixRange(
                    search.idPrefix,
                );
                qb.orWhere("s.id BETWEEN :searchIdFrom AND :searchIdTo", {
                    searchIdFrom,
                    searchIdTo,
                });
            }
            if (search.walletNonce)
                qb.orWhere("s.walletNonce = :searchWalletNonce", {
                    searchWalletNonce: search.walletNonce,
                });
            if (search.authorizationCode)
                qb.orWhere("s.authorization_code = :searchAuthorizationCode", {
                    // Only the hash of the code is stored.
                    searchAuthorizationCode: hashAuthorizationCode(
                        search.authorizationCode,
                    ),
                });
            if (search.reference)
                qb.orWhere("s.reference = :searchReference", {
                    searchReference: search.reference,
                });
        });
    }

    async deleteForTenant(
        tenantId: string,
        sessionId: string,
        type: SessionType | undefined,
        protection: SessionRetentionProtection,
    ): Promise<boolean> {
        // One statement, so a hold set or a status entry allocated meanwhile
        // is never deleted around.
        const session = this.sessions
            .createQueryBuilder("s")
            .select("s.id")
            .where("s.tenantId = :tenantId", { tenantId })
            .andWhere("s.id = :sessionId", { sessionId })
            .andWhere(notHeld(this.postgres));
        if (type === "issuance") session.andWhere("s.requestId IS NULL");
        else if (type === "presentation")
            session.andWhere("s.requestId IS NOT NULL");
        if (protection.keepIssuanceRecords)
            session.andWhere(`NOT (${IS_ISSUANCE_RECORD})`);
        const result = await this.sessions
            .createQueryBuilder()
            .delete()
            .where(`id IN (${session.getQuery()})`)
            .setParameters(session.getParameters())
            .execute();
        return (result.affected ?? 0) > 0;
    }

    async findExpiredSessionsForMaintenance(
        before: Date,
    ): Promise<SessionLifecycleContext[]> {
        const sessions = await this.sessions.find({
            where: [
                {
                    expiresAt: LessThan(before),
                    requestId: Not(IsNull()),
                    status: In([...OPEN_SESSION_STATUSES]),
                },
                // Issuance offers expire only while not redeemed: a wallet
                // holding tokens keeps using the session after `expiresAt`.
                {
                    expiresAt: LessThan(before),
                    requestId: IsNull(),
                    status: SessionStatus.Active,
                    consumed: false,
                },
            ],
            select: {
                id: true,
                tenantId: true,
                requestId: true,
                credentialConfigurationIds: true,
                createdAt: true,
            },
            loadEagerRelations: false,
        });
        return sessions.map(
            ({
                id,
                tenantId,
                requestId,
                credentialConfigurationIds,
                createdAt,
            }) => ({
                id,
                tenantId,
                requestId,
                credentialConfigurationIds,
                createdAt,
            }),
        );
    }

    async countSessionsByStatus(): Promise<SessionCount[]> {
        const rows: (TypeStatusCountRow & { tenantId: string })[] =
            await countByTypeAndStatus(this.sessions.createQueryBuilder("s"))
                .addSelect("s.tenantId", "tenantId")
                .addGroupBy("s.tenantId")
                .getRawMany();
        return rows.map((row) => {
            const { type, status, count } = toTypeStatusCount(row);
            return {
                tenantId: row.tenantId,
                kind: type === "issuance" ? "issuance" : "verification",
                status,
                count,
            };
        });
    }

    async deleteSessionsCreatedBefore(
        tenantId: string,
        cutoff: Date,
        protection: SessionRetentionProtection,
    ): Promise<number> {
        const candidates = this.retentionCandidates(tenantId, cutoff);
        if (protection.keepIssuanceRecords)
            candidates.andWhere(`NOT (${IS_ISSUANCE_RECORD})`);
        const result = await this.sessions
            .createQueryBuilder()
            .delete()
            .where(`id IN (${candidates.getQuery()})`)
            .setParameters(candidates.getParameters())
            .execute();
        const affected = result.affected ?? 0;
        if (affected > 0)
            this.logger.log(
                `Deleted ${affected} sessions for tenant ${tenantId}`,
            );
        return affected;
    }

    removeClaimsOfSessionsCreatedBefore(
        tenantId: string,
        cutoff: Date,
    ): Promise<number> {
        return this.clearColumns(tenantId, cutoff, CLAIM_COLUMNS, "claims");
    }

    async removeClaimsExpiredBefore(now: Date): Promise<number> {
        const due = this.sessions
            .createQueryBuilder("s")
            .select("s.id")
            .where("s.claimsExpireAt < :now", { now })
            .andWhere(notHeld(this.postgres));
        // The end is cleared too, so a session is selected only once.
        const affected = await this.clearColumnsOf(due, [
            ...CLAIM_COLUMNS,
            "claimsExpireAt",
        ]);
        // Runs every minute: logged at debug level.
        if (affected > 0)
            this.logger.debug(
                `Removed claims of ${affected} sessions whose claims expired`,
            );
        return affected;
    }

    async sessionsWithClaimsDue(
        tenantId: string,
        cutoff: Date,
        sessionIds: readonly string[],
    ): Promise<string[]> {
        if (sessionIds.length === 0) return [];
        const rows = await this.retentionCandidates(tenantId, cutoff)
            .andWhere("s.id IN (:...sessionIds)", { sessionIds })
            .getMany();
        return rows.map((row) => row.id);
    }

    removeEvidenceOfSessionsCreatedBefore(
        tenantId: string,
        cutoff: Date,
    ): Promise<number> {
        return this.clearColumns(
            tenantId,
            cutoff,
            EVIDENCE_COLUMNS,
            "evidence",
        );
    }

    async deleteSessionLogsBefore(
        tenantId: string,
        cutoff: Date,
    ): Promise<number> {
        // Log entries of held sessions stay, whatever their age.
        const sessions = this.sessions
            .createQueryBuilder("s")
            .select("s.id")
            .where("s.tenantId = :tenantId", { tenantId })
            .andWhere(notHeld(this.postgres));
        const result = await this.sessions.manager
            .getRepository(SessionLogEntry)
            .createQueryBuilder()
            .delete()
            .where("timestamp < :logCutoff", { logCutoff: cutoff })
            .andWhere(`sessionId IN (${sessions.getQuery()})`)
            .setParameters({ ...sessions.getParameters(), logCutoff: cutoff })
            .execute();
        const affected = result.affected ?? 0;
        if (affected > 0)
            this.logger.log(
                `Deleted ${affected} session log entries for tenant ${tenantId}`,
            );
        return affected;
    }

    async deletionProtectionFor(
        tenantId: string,
        sessions: readonly SessionProtectionSubject[],
        protection: SessionRetentionProtection,
    ): Promise<Map<string, SessionDeletionProtection[]>> {
        const result = new Map<string, SessionDeletionProtection[]>();
        if (sessions.length === 0) return result;
        const ids = sessions.map((session) => session.id);
        const references = [
            ...new Set(
                sessions
                    .map((session) => session.reference)
                    .filter((reference): reference is string => !!reference),
            ),
        ];
        const holdId = uuidTextExpression("h.sessionId", this.postgres);
        const held = this.sessions.manager
            .getRepository(LegalHold)
            .createQueryBuilder("h")
            .select(holdId, "sessionId")
            .addSelect("h.reference", "reference")
            .where("h.tenantId = :tenantId", { tenantId })
            .andWhere(
                new Brackets((qb) => {
                    qb.where(`${holdId} IN (:...ids)`, { ids });
                    if (references.length > 0)
                        qb.orWhere("h.reference IN (:...references)", {
                            references,
                        });
                }),
            );
        const holds = await held.getRawMany<{
            sessionId: string | null;
            reference: string | null;
        }>();
        const heldIds = new Set(holds.map((hold) => hold.sessionId));
        const heldReferences = new Set(holds.map((hold) => hold.reference));
        const issuanceIds = sessions
            .filter((session) => typeOfSession(session) === "issuance")
            .map((session) => session.id);
        const records =
            protection.keepIssuanceRecords && issuanceIds.length > 0
                ? new Set(
                      (
                          await this.sessions.manager
                              .getRepository(StatusMapping)
                              .createQueryBuilder("m")
                              .select("DISTINCT m.sessionId", "sessionId")
                              .where("m.tenantId = :tenantId", { tenantId })
                              .andWhere("m.sessionId IN (:...issuanceIds)", {
                                  issuanceIds,
                              })
                              .getRawMany<{ sessionId: string }>()
                      ).map((row) => row.sessionId),
                  )
                : new Set<string>();
        for (const session of sessions) {
            const reasons: SessionDeletionProtection[] = [];
            if (
                heldIds.has(session.id) ||
                (session.reference && heldReferences.has(session.reference))
            )
                reasons.push(SessionDeletionProtection.LegalHold);
            if (records.has(session.id))
                reasons.push(SessionDeletionProtection.IssuanceRecord);
            result.set(session.id, reasons);
        }
        return result;
    }

    /**
     * The tenant's sessions created before `cutoff` that no legal hold
     * names, as a subquery selecting their ids.
     */
    private retentionCandidates(
        tenantId: string,
        cutoff: Date,
    ): SelectQueryBuilder<Session> {
        return this.sessions
            .createQueryBuilder("s")
            .select("s.id")
            .where("s.tenantId = :tenantId", { tenantId })
            .andWhere("s.createdAt < :cutoff", { cutoff })
            .andWhere(notHeld(this.postgres));
    }

    /** Set the columns to NULL on the retention candidates that still have a value in one. */
    private async clearColumns(
        tenantId: string,
        cutoff: Date,
        columns: readonly (keyof Session)[],
        category: string,
    ): Promise<number> {
        const affected = await this.clearColumnsOf(
            this.retentionCandidates(tenantId, cutoff),
            columns,
        );
        if (affected > 0)
            this.logger.log(
                `Removed ${category} of ${affected} sessions for tenant ${tenantId}`,
            );
        return affected;
    }

    /** Set the columns to NULL on the candidates `s` that still have a value in one. */
    private async clearColumnsOf(
        selection: SelectQueryBuilder<Session>,
        columns: readonly (keyof Session)[],
    ): Promise<number> {
        const anyValue = columns
            .map((column) => "s." + column + " IS NOT NULL")
            .join(" OR ");
        const candidates = selection.andWhere(`(${anyValue})`);
        const query = this.sessions.createQueryBuilder().update();
        const result = await query
            .set({
                ...Object.fromEntries(
                    columns.map((column) => [column, () => "NULL"]),
                ),
                // Otherwise TypeORM sets it to now; anonymizing keeps the timestamps.
                updatedAt: () => query.escape("updatedAt"),
            })
            .where(`id IN (${candidates.getQuery()})`)
            .setParameters(candidates.getParameters())
            .execute();
        return result.affected ?? 0;
    }

    async deleteOrphanedSessionsCreatedBefore(
        knownTenantIds: string[],
        cutoff: Date,
    ): Promise<number> {
        if (knownTenantIds.length === 0) return 0;
        const result = await this.sessions
            .createQueryBuilder()
            .delete()
            .where("tenantId NOT IN (:...tenantIds)", {
                tenantIds: knownTenantIds,
            })
            .andWhere("createdAt < :cutoff", { cutoff })
            .execute();
        const affected = result.affected ?? 0;
        if (affected > 0)
            this.logger.log(`Deleted ${affected} orphaned sessions`);
        return affected;
    }

    async changeState(
        tenantId: string,
        sessionId: string,
        update: SessionStateUpdate,
    ): Promise<void> {
        await this.sessions.update({ id: sessionId, tenantId }, update);
    }

    async changeStateFrom(
        tenantId: string,
        sessionId: string,
        from: readonly SessionStatus[],
        update: SessionStateUpdate & SessionResultUpdate,
    ): Promise<boolean> {
        if (from.length === 0) return false;
        const result = await this.sessions.update(
            { id: sessionId, tenantId, status: In([...from]) },
            update as QueryDeepPartialEntity<Session>,
        );
        return (result.affected ?? 0) > 0;
    }

    async findCredentialOffer(
        tenantId: string,
        walletReference: string,
    ): Promise<SessionCredentialOffer | null> {
        const session = await this.sessions.findOne({
            where: {
                walletNonce: walletReference,
                tenantId,
                ...typeWhere("issuance"),
            },
            select: { id: true, offer: true, status: true, expiresAt: true },
            loadEagerRelations: false,
        });
        return session
            ? {
                  id: session.id,
                  offer: session.offer ?? null,
                  status: session.status,
                  ...(session.expiresAt
                      ? { expiresAt: session.expiresAt }
                      : {}),
              }
            : null;
    }

    async consumeCredentialOffer(
        tenantId: string,
        sessionId: string,
    ): Promise<boolean> {
        const result = await this.sessions.update(
            { id: sessionId, tenantId, offer: Not(IsNull()) },
            {
                offer: null,
                consumedAt: () => `COALESCE("consumedAt", CURRENT_TIMESTAMP)`,
            },
        );
        return (result.affected ?? 0) > 0;
    }
}
