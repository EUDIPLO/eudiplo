import { randomUUID } from "node:crypto";
import type { CredentialOfferObject } from "@openid4vc/openid4vci";
import { DataSource } from "typeorm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClientEntity } from "../../src/auth/client/entities/client.entity.js";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { TypeOrmAuthenticSourceRetention } from "../../src/issuer/authentic-sources/adapters/typeorm-authentic-source-retention.js";
import { AuthenticSourceAuthorizationEntity } from "../../src/issuer/authentic-sources/entities/authentic-source-authorization.entity.js";
import { TypeOrmChainedAsUpstreamClaimsRetention } from "../../src/issuer/issuance/oid4vci/authorization/adapters/typeorm-chained-as-upstream-claims-retention.js";
import { ChainedAsSessionStatus } from "../../src/issuer/issuance/oid4vci/authorization/domain/chained-as-session.js";
import { hashAuthorizationCode } from "../../src/issuer/issuance/oid4vci/authorization/domain/token-grant-rules.js";
import { ChainedAsSessionEntity } from "../../src/issuer/issuance/oid4vci/authorization/shared/entities/chained-as-session.entity.js";
import { StatusListEntity } from "../../src/issuer/status-list/entities/status-list.entity.js";
import { StatusMapping } from "../../src/issuer/status-list/entities/status-mapping.entity.js";
import { TypeOrmLegalHoldRepository } from "../../src/session/adapters/typeorm-legal-hold.repository.js";
import { TypeOrmSessionRepository } from "../../src/session/adapters/typeorm-session.repository.js";
import { TypeOrmSessionRetentionPolicies } from "../../src/session/adapters/typeorm-session-retention-policies.js";
import { LegalHolds } from "../../src/session/application/legal-holds.js";
import { SessionStore } from "../../src/session/application/session-store.js";
import type { SessionUpdate } from "../../src/session/domain/session-data.js";
import type { SessionListQuery } from "../../src/session/domain/session-list.js";
import { SessionCleanupMode } from "../../src/session/domain/session-retention.js";
import {
    SessionStatus,
    stateUpdate,
} from "../../src/session/domain/session-state.js";
import { MAX_FAILURE_CODE_LENGTH } from "../../src/session/domain/session-stats.js";
import { LegalHold } from "../../src/session/entities/legal-hold.entity.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { SessionLogEntry } from "../../src/session/entities/session-log-entry.entity.js";

export const sessionEntities = [
    Session,
    TenantEntity,
    ClientEntity,
    SessionLogEntry,
    LegalHold,
    StatusMapping,
    StatusListEntity,
    AuthenticSourceAuthorizationEntity,
    ChainedAsSessionEntity,
];
const offer: CredentialOfferObject = {
    credential_issuer: "https://issuer.example/tenant-a",
    credential_configuration_ids: ["pid"],
};

export { initializeTestEncryption } from "../persistence/test-encryption.js";

/** Neither kept issuance records nor anything but legal holds protect sessions. */
const KEEP_NONE = { keepIssuanceRecords: false };
const KEEP_RECORDS = { keepIssuanceRecords: true };

/** The same observable contract runs against real SQLite and PostgreSQL adapters. */
export function sessionRepositoryContract(getDataSource: () => DataSource) {
    describe("session repository contract", () => {
        let adapter: TypeOrmSessionRepository;
        let sessionId: string;
        /** Wallet reference of the issuance session `sessionId`. */
        const walletNonce = "wallet-nonce-a";
        beforeEach(async () => {
            const db = getDataSource();
            // Child tables first: PostgreSQL cannot truncate a referenced table.
            for (const entity of [
                ChainedAsSessionEntity,
                SessionLogEntry,
                LegalHold,
                StatusMapping,
                StatusListEntity,
                Session,
            ])
                await db
                    .getRepository(entity)
                    .createQueryBuilder()
                    .delete()
                    .execute();
            await db
                .getRepository(TenantEntity)
                .save({ id: "tenant-a", sessionConfig: null });
            await db
                .getRepository(TenantEntity)
                .save({ id: "tenant-b", sessionConfig: null });
            sessionId = randomUUID();
            await db.getRepository(Session).save({
                id: sessionId,
                tenantId: "tenant-a",
                offer,
                walletNonce,
            });
            adapter = new TypeOrmSessionRepository(db.getRepository(Session));
        });

        it("creates plain session data with persisted defaults and encrypted values", async () => {
            const id = randomUUID();
            const created = await adapter.create({
                id,
                tenantId: "tenant-a",
                offer,
                requestId: "presentation",
            });
            expect(created).not.toBeInstanceOf(Session);
            expect(created).toMatchObject({
                id,
                tenantId: "tenant-a",
                status: SessionStatus.Active,
                txCodeFailedAttempts: 0,
                consumed: false,
                notifications: [],
                offer,
            });
            expect(created.createdAt).toBeInstanceOf(Date);
            expect(created.updatedAt).toBeInstanceOf(Date);
            const loaded = await adapter.findForTenant("tenant-a", id);
            const entity = await getDataSource()
                .getRepository(Session)
                .findOneByOrFail({ id });
            expect(JSON.parse(JSON.stringify(loaded))).toEqual(
                JSON.parse(JSON.stringify(entity)),
            );
            expect(loaded).not.toBeInstanceOf(Session);
            expect(loaded?.tenant).not.toBeInstanceOf(TenantEntity);
            const raw = await getDataSource()
                .getRepository(Session)
                .createQueryBuilder("session")
                .select("session.offer", "offer")
                .where("session.id = :id", { id })
                .getRawOne();
            expect(raw.offer).not.toContain("credential_issuer");
        });

        it("preserves save semantics when creation targets an existing session", async () => {
            await adapter.create({
                id: sessionId,
                tenantId: "tenant-a",
                requestId: "updated",
            });
            expect(
                await adapter.findForTenant("tenant-a", sessionId),
            ).toMatchObject({
                offer,
                requestId: "updated",
            });
        });

        it("updates only the tenant target, preserving omitted values and clearing explicit nulls", async () => {
            expect(
                await adapter.updateForTenant("tenant-b", sessionId, {
                    offer: null,
                }),
            ).toBe(0);
            expect(
                await adapter.updateForTenant("tenant-a", randomUUID(), {
                    offer: null,
                }),
            ).toBe(0);
            expect(
                await adapter.updateForTenant("tenant-a", sessionId, {
                    requestObject: "signed",
                    offer: undefined,
                }),
            ).toBe(1);
            expect(
                await adapter.findForTenant("tenant-a", sessionId),
            ).toMatchObject({
                requestObject: "signed",
                offer,
            });
            const changed = {
                ...offer,
                credential_configuration_ids: ["replacement"],
            };
            await adapter.updateForTenant("tenant-a", sessionId, {
                offer: changed,
                responseEncryptionPrivateJwk: { kty: "oct", k: "secret" },
            });
            expect(
                await adapter.findForTenant("tenant-a", sessionId),
            ).toMatchObject({
                offer: changed,
                responseEncryptionPrivateJwk: { kty: "oct", k: "secret" },
            });
            await adapter.updateForTenant("tenant-a", sessionId, {
                offer: null,
                responseEncryptionPrivateJwk: null,
            });
            expect(
                await adapter.findForTenant("tenant-a", sessionId),
            ).toMatchObject({
                offer: null,
                responseEncryptionPrivateJwk: null,
                requestObject: "signed",
            });
        });

        it("applies an unconsumed update once, only within the tenant scope", async () => {
            const completion = {
                status: SessionStatus.Completed,
                consumed: true,
                responseCode: "first",
            };
            await expect(
                adapter.updateUnconsumedForTenant(
                    "tenant-b",
                    sessionId,
                    completion,
                ),
            ).resolves.toBe(false);

            const results = await Promise.all(
                Array.from({ length: 8 }, (_, index) =>
                    adapter.updateUnconsumedForTenant("tenant-a", sessionId, {
                        ...completion,
                        responseCode: `response-${index}`,
                    }),
                ),
            );
            expect(results.filter(Boolean)).toHaveLength(1);
            const winner = results.indexOf(true);

            await expect(
                adapter.updateUnconsumedForTenant(
                    "tenant-a",
                    sessionId,
                    completion,
                ),
            ).resolves.toBe(false);
            const stored = await getDataSource()
                .getRepository(Session)
                .findOneByOrFail({ id: sessionId });
            expect(stored).toMatchObject({
                consumed: true,
                status: SessionStatus.Completed,
                responseCode: `response-${winner}`,
            });
        });

        it("stores expiresAt with its time of day", async () => {
            const expiresAt = new Date("2030-05-06T07:08:09.123Z");
            await adapter.updateForTenant("tenant-a", sessionId, {
                expiresAt,
            });
            expect(
                (await adapter.findForTenant("tenant-a", sessionId))?.expiresAt,
            ).toEqual(expiresAt);
        });

        it.each([
            SessionStatus.Completed,
            SessionStatus.Failed,
            SessionStatus.Expired,
        ])(
            "does not apply an unconsumed update to a %s session",
            async (status) => {
                await adapter.updateForTenant("tenant-a", sessionId, {
                    status,
                });
                await expect(
                    adapter.updateUnconsumedForTenant("tenant-a", sessionId, {
                        status: SessionStatus.Completed,
                        consumed: true,
                        responseCode: "late",
                    }),
                ).resolves.toBe(false);
                expect(
                    await adapter.findForTenant("tenant-a", sessionId),
                ).toMatchObject({ status, consumed: false });
            },
        );

        it("applies an unconsumed update only before the session expires", async () => {
            await adapter.updateForTenant("tenant-a", sessionId, {
                status: SessionStatus.Fetched,
                expiresAt: new Date(Date.now() - 1_000),
            });
            await expect(
                adapter.updateUnconsumedForTenant("tenant-a", sessionId, {
                    status: SessionStatus.Completed,
                    consumed: true,
                }),
            ).resolves.toBe(false);
            expect(
                await adapter.findForTenant("tenant-a", sessionId),
            ).toMatchObject({
                status: SessionStatus.Fetched,
                consumed: false,
            });

            await adapter.updateForTenant("tenant-a", sessionId, {
                expiresAt: new Date(Date.now() + 60_000),
            });
            await expect(
                adapter.updateUnconsumedForTenant("tenant-a", sessionId, {
                    status: SessionStatus.Completed,
                    consumed: true,
                }),
            ).resolves.toBe(true);
        });

        it("finds a session and its tenant with one statement", async () => {
            const db = getDataSource();
            const statements: string[] = [];
            const spy = vi
                .spyOn(db.logger, "logQuery")
                .mockImplementation((query: string) => {
                    statements.push(query);
                });
            let found: Awaited<ReturnType<typeof adapter.findForTenant>>;
            try {
                found = await adapter.findForTenant("tenant-a", sessionId);
            } finally {
                spy.mockRestore();
            }

            expect(found).toMatchObject({
                id: sessionId,
                tenant: { id: "tenant-a" },
            });
            expect(statements).toHaveLength(1);
            expect(statements[0]).not.toMatch(/DISTINCT/i);
            expect(statements[0]).toMatch(/LIMIT 1\b/);
        });

        it("returns the session with the lowest ID when a lookup matches several", async () => {
            const db = getDataSource();
            // Highest ID first, so the first row stored is never the answer.
            const ids = [randomUUID(), randomUUID(), randomUUID()]
                .sort()
                .reverse();
            for (const id of ids)
                await db.getRepository(Session).save({
                    id,
                    tenantId: "tenant-a",
                    authorization_code: "shared-code",
                });

            const found = await adapter.findByAuthorizationCode(
                "tenant-a",
                "shared-code",
            );

            expect(found?.id).toBe([...ids].sort()[0]);
        });

        it("keeps token and PAR lookups tenant scoped and matches only the requested identifier", async () => {
            await adapter.updateForTenant("tenant-a", sessionId, {
                authorization_code: "code",
                refresh_token: "refresh",
                request_uri: "uri",
            });
            for (const [method, value] of [
                ["findByAuthorizationCode", "code"],
                ["findByRefreshToken", "refresh"],
                ["findByRequestUri", "uri"],
                ["findForTenant", sessionId],
            ] as const) {
                expect(await adapter[method]("tenant-a", value)).toMatchObject({
                    id: sessionId,
                });
                expect(await adapter[method]("tenant-b", value)).toBeNull();
                expect(
                    await adapter[method]("tenant-a", randomUUID()),
                ).toBeNull();
            }
            expect(
                await adapter.findByIdForInternalFlow(sessionId),
            ).toMatchObject({
                id: sessionId,
            });
            expect(
                await adapter.findByIdForInternalFlow(randomUUID()),
            ).toBeNull();
        });

        it("consumes a request_uri once, only within the tenant scope and before it expires", async () => {
            const now = new Date();
            await adapter.updateForTenant("tenant-a", sessionId, {
                request_uri: "uri",
                request_uri_expires_at: new Date(now.getTime() + 60_000),
            });
            // Use the expiry as read back, like the authorization endpoint.
            const { request_uri_expires_at: expiresAt } =
                (await adapter.findByRequestUri("tenant-a", "uri"))!;

            await expect(
                adapter.consumeRequestUri(
                    "tenant-b",
                    sessionId,
                    expiresAt!,
                    now,
                ),
            ).resolves.toBe(false);
            await expect(
                adapter.consumeRequestUri(
                    "tenant-a",
                    sessionId,
                    expiresAt!,
                    new Date(expiresAt!.getTime() + 1),
                ),
            ).resolves.toBe(false);
            await expect(
                adapter.consumeRequestUri(
                    "tenant-a",
                    sessionId,
                    new Date(expiresAt!.getTime() + 1_000),
                    now,
                ),
            ).resolves.toBe(false);

            // Concurrent callers with differing clocks: exactly one wins.
            const results = await Promise.all(
                Array.from({ length: 8 }, (_, index) =>
                    adapter.consumeRequestUri(
                        "tenant-a",
                        sessionId,
                        expiresAt!,
                        new Date(now.getTime() + index * 1_000),
                    ),
                ),
            );
            expect(results.filter(Boolean)).toHaveLength(1);
            const winner = results.indexOf(true);
            const stored = await adapter.findByRequestUri("tenant-a", "uri");
            expect(stored?.request_uri_expires_at?.getTime()).toBe(
                now.getTime() + winner * 1_000,
            );
            await expect(
                adapter.consumeRequestUri(
                    "tenant-a",
                    sessionId,
                    expiresAt!,
                    now,
                ),
            ).resolves.toBe(false);
        });

        it("finds wallet requests only by wallet nonce, never an ISO 18013-7 session", async () => {
            const nonceMatch = randomUUID();
            await adapter.create({
                id: nonceMatch,
                tenantId: "tenant-b",
                requestId: "age-check",
                walletNonce: sessionId,
            });
            expect(await adapter.findForWalletRequest(sessionId)).toMatchObject(
                {
                    id: nonceMatch,
                },
            );
            // ISO 18013-7 sessions are answered only at their own endpoint.
            await adapter.updateForTenant("tenant-b", nonceMatch, {
                dcApiProtocol: "iso-18013-7",
            });
            expect(await adapter.findForWalletRequest(sessionId)).toBeNull();
            await adapter.deleteForTenant(
                "tenant-b",
                nonceMatch,
                undefined,
                KEEP_NONE,
            );
            // The session ID finds nothing, whatever the session's type.
            expect(await adapter.findForWalletRequest(sessionId)).toBeNull();
            await adapter.updateForTenant("tenant-a", sessionId, {
                requestId: "age-check",
            });
            expect(await adapter.findForWalletRequest(sessionId)).toBeNull();
            expect(await adapter.findForWalletRequest(randomUUID())).toBeNull();
        });

        it("finds ISO 18013-7 sessions only by wallet nonce", async () => {
            const isoSession = randomUUID();
            await adapter.create({
                id: isoSession,
                tenantId: "tenant-b",
                requestId: "age-check",
                walletNonce: "iso-nonce",
            });
            // Not an ISO 18013-7 session yet.
            expect(await adapter.findIso18013Session("iso-nonce")).toBeNull();
            await adapter.updateForTenant("tenant-b", isoSession, {
                dcApiProtocol: "iso-18013-7",
            });
            expect(
                await adapter.findIso18013Session("iso-nonce"),
            ).toMatchObject({
                id: isoSession,
            });
            // The management API lists the session ID; it finds nothing.
            expect(await adapter.findIso18013Session(isoSession)).toBeNull();
        });

        it("never finds an issuance session for a wallet request", async () => {
            // An offer's issuer_state is its wallet nonce; OID4VP endpoints
            // must not reach the issuance session with it.
            expect(await adapter.findForWalletRequest(walletNonce)).toBeNull();
        });

        it("finds issuance sessions only by wallet reference, within the tenant", async () => {
            expect(
                await adapter.findIssuanceForWalletReference(
                    "tenant-a",
                    walletNonce,
                ),
            ).toMatchObject({ id: sessionId });
            expect(
                await adapter.findIssuanceForWalletReference(
                    "tenant-a",
                    sessionId,
                ),
            ).toBeNull();
            expect(
                await adapter.findIssuanceForWalletReference(
                    "tenant-b",
                    walletNonce,
                ),
            ).toBeNull();
            await adapter.updateForTenant("tenant-a", sessionId, {
                requestId: "age-check",
            });
            expect(
                await adapter.findIssuanceForWalletReference(
                    "tenant-a",
                    walletNonce,
                ),
            ).toBeNull();
        });

        describe("binding the user of an external authorization server", () => {
            const user = {
                authorizationServerId: "external",
                externalIssuer: "https://external.example",
                externalSubject: "user",
            };
            const bind = (authorization = user, tenantId = "tenant-a") =>
                adapter.bindExternalAuthorization(
                    tenantId,
                    sessionId,
                    authorization,
                );
            const stored = () => adapter.findForTenant("tenant-a", sessionId);
            const update = (values: SessionUpdate) =>
                adapter.updateForTenant("tenant-a", sessionId, values);

            beforeEach(() => update({ authorizationServerId: "external" }));

            it("redeems the offer for the first user only", async () => {
                expect(await bind()).toBe(true);
                expect(await stored()).toMatchObject({
                    ...user,
                    consumed: true,
                    consumedAt: expect.any(Date),
                    status: SessionStatus.Active,
                });
                const other = { ...user, externalSubject: "other" };
                expect(await bind(other)).toBe(false);
                expect(await bind()).toBe(false);
                expect(await stored()).toMatchObject(user);
            });

            it("binds one of two concurrent users", async () => {
                const other = { ...user, externalSubject: "other" };
                const results = await Promise.all([bind(user), bind(other)]);
                expect([...results].sort()).toEqual([false, true]);
                expect(await stored()).toMatchObject(results[0] ? user : other);
            });

            it("keeps the user of a session that is not marked consumed", async () => {
                // Bound up to 11.3.0.
                await update({ ...user, externalSubject: "old" });
                expect(await bind()).toBe(false);
                expect((await stored())?.externalSubject).toBe("old");
                // Retention removes the subject, but not the issuer.
                await update({ externalSubject: null } as never);
                expect(await bind()).toBe(false);
                expect((await stored())?.externalSubject).toBeNull();
            });

            it("requires the tenant and the server of the offer", async () => {
                expect(await bind(user, "tenant-b")).toBe(false);
                expect(
                    await bind({ ...user, authorizationServerId: "other" }),
                ).toBe(false);
                expect((await stored())?.externalSubject).toBeNull();
            });

            it("requires an active offer that is neither redeemed nor a presentation", async () => {
                for (const status of Object.values(SessionStatus).filter(
                    (value) => value !== SessionStatus.Active,
                )) {
                    await update({ status });
                    expect(await bind()).toBe(false);
                }
                await update({ status: SessionStatus.Active, consumed: true });
                expect(await bind()).toBe(false);
                await update({ consumed: false, requestId: "age-check" });
                expect(await bind()).toBe(false);
                expect((await stored())?.externalSubject).toBeNull();
            });

            it("refuses an expired offer and keeps a user bound in time", async () => {
                await update({ expiresAt: new Date(Date.now() - 1000) });
                expect(await bind()).toBe(false);
                await update({ expiresAt: new Date(Date.now() + 60_000) });
                expect(await bind()).toBe(true);
                expect(
                    await adapter.findExpiredSessionsForMaintenance(
                        new Date(Date.now() + 120_000),
                    ),
                ).toEqual([]);
            });
        });

        it("counts transaction-code attempts only within the tenant scope", async () => {
            expect(
                await adapter.reserveTxCodeAttempt("tenant-b", sessionId, 5),
            ).toBeNull();
            expect(
                await adapter.reserveTxCodeAttempt("tenant-a", randomUUID(), 5),
            ).toBeNull();
            await adapter.releaseTxCodeAttempt("tenant-b", sessionId);
            const repository = getDataSource().getRepository(Session);
            const count = async () =>
                (await repository.findOneByOrFail({ id: sessionId }))
                    .txCodeFailedAttempts;
            expect(await count()).toBe(0);
            expect(
                await adapter.reserveTxCodeAttempt("tenant-a", sessionId, 5),
            ).toBe(1);
            expect(
                await adapter.reserveTxCodeAttempt("tenant-a", sessionId, 5),
            ).toBe(2);
            await adapter.releaseTxCodeAttempt("tenant-b", sessionId);
            expect(await count()).toBe(2);
            const persisted = await repository.findOneByOrFail({
                id: sessionId,
            });
            expect(persisted.status).toBe(SessionStatus.Active);
            expect(persisted.offer).toEqual(offer);
            expect(persisted.consumed).toBe(false);
        });

        it("counts no transaction-code attempt beyond the limit", async () => {
            const reserve = () =>
                adapter.reserveTxCodeAttempt("tenant-a", sessionId, 2);
            expect(await reserve()).toBe(1);
            expect(await reserve()).toBe(2);
            expect(await reserve()).toBeNull();
            // An attempt that was given back can be taken again.
            await adapter.releaseTxCodeAttempt("tenant-a", sessionId);
            expect(await reserve()).toBe(2);
            expect(await reserve()).toBeNull();
        });

        it("gives no transaction-code attempt back below zero", async () => {
            await adapter.releaseTxCodeAttempt("tenant-a", sessionId);
            expect(
                (
                    await getDataSource()
                        .getRepository(Session)
                        .findOneByOrFail({ id: sessionId })
                ).txCodeFailedAttempts,
            ).toBe(0);
        });

        it("lets concurrent requests take only the transaction-code attempts that are left", async () => {
            const counts = await Promise.all(
                Array.from({ length: 8 }, () =>
                    adapter.reserveTxCodeAttempt("tenant-a", sessionId, 3),
                ),
            );
            expect(counts.filter((count) => count !== null)).toHaveLength(3);
            expect(
                (
                    await getDataSource()
                        .getRepository(Session)
                        .findOneByOrFail({ id: sessionId })
                ).txCodeFailedAttempts,
            ).toBe(3);
        });

        it("leaves out the sessions still open for a wallet of the hidden types", async () => {
            const repository = getDataSource().getRepository(Session);
            await repository.delete({ id: sessionId });
            const tenantId = "tenant-a";
            const [
                openIssuance,
                fetchedIssuance,
                redeemedIssuance,
                doneIssuance,
            ] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
            const [openPresentation, donePresentation] = [
                randomUUID(),
                randomUUID(),
            ];
            await repository.save([
                { id: openIssuance, tenantId },
                {
                    id: fetchedIssuance,
                    tenantId,
                    status: SessionStatus.Fetched,
                },
                { id: redeemedIssuance, tenantId, consumed: true },
                {
                    id: doneIssuance,
                    tenantId,
                    status: SessionStatus.Cancelled,
                },
                { id: openPresentation, tenantId, requestId: "age-check" },
                {
                    id: donePresentation,
                    tenantId,
                    requestId: "age-check",
                    status: SessionStatus.Completed,
                },
            ]);
            const listed = async (hideOpen: ("issuance" | "presentation")[]) =>
                (
                    await adapter.listForTenant(tenantId, {
                        page: 1,
                        pageSize: 10,
                        hideOpen,
                    })
                ).items
                    .map((item) => item.id)
                    .sort();

            expect(await listed([])).toEqual(
                [
                    openIssuance,
                    fetchedIssuance,
                    redeemedIssuance,
                    doneIssuance,
                    openPresentation,
                    donePresentation,
                ].sort(),
            );
            expect(await listed(["issuance"])).toEqual(
                [
                    redeemedIssuance,
                    doneIssuance,
                    openPresentation,
                    donePresentation,
                ].sort(),
            );
            expect(await listed(["issuance", "presentation"])).toEqual(
                [redeemedIssuance, doneIssuance, donePresentation].sort(),
            );
        });

        it("lists and counts only the sessions within the configuration limits", async () => {
            const repository = getDataSource().getRepository(Session);
            await repository.delete({ id: sessionId });
            const tenantId = "tenant-a";
            const ids = {
                pidPresentation: randomUUID(),
                mdlPresentation: randomUUID(),
                pidIssuance: randomUUID(),
                pidAndMdlIssuance: randomUUID(),
                mdlIssuance: randomUUID(),
                legacyIssuance: randomUUID(),
                emptyIssuance: randomUUID(),
            };
            await repository.save([
                { id: ids.pidPresentation, tenantId, requestId: "pid" },
                { id: ids.mdlPresentation, tenantId, requestId: "mdl" },
                {
                    id: ids.pidIssuance,
                    tenantId,
                    credentialConfigurationIds: ["pid"],
                },
                {
                    id: ids.pidAndMdlIssuance,
                    tenantId,
                    credentialConfigurationIds: ["pid", "mdl"],
                },
                {
                    id: ids.mdlIssuance,
                    tenantId,
                    credentialConfigurationIds: ["mdl"],
                },
                // Created before the configuration ids were stored.
                { id: ids.legacyIssuance, tenantId },
                {
                    id: ids.emptyIssuance,
                    tenantId,
                    credentialConfigurationIds: [],
                },
            ]);
            const all = Object.values(ids);
            const listed = async (
                configLimits: SessionListQuery["configLimits"],
                filters: Partial<SessionListQuery> = {},
            ) =>
                (
                    await adapter.listForTenant(tenantId, {
                        page: 1,
                        pageSize: 10,
                        configLimits,
                        ...filters,
                    })
                ).items
                    .map((item) => item.id)
                    .sort();
            const sorted = (...expected: string[]) => expected.sort();

            expect(await listed(undefined)).toEqual(sorted(...all));
            expect(
                await listed({ presentation: null, issuance: null }),
            ).toEqual(sorted(...all));
            // An empty list leaves out every session of its type.
            expect(await listed({ presentation: [], issuance: null })).toEqual(
                sorted(
                    ...all.filter(
                        (id) =>
                            id !== ids.pidPresentation &&
                            id !== ids.mdlPresentation,
                    ),
                ),
            );
            expect(await listed({ issuance: [] })).toEqual(
                sorted(ids.pidPresentation, ids.mdlPresentation),
            );
            // Each limit leaves the sessions of the other type alone.
            expect(await listed({ presentation: ["pid"] })).toEqual(
                sorted(...all.filter((id) => id !== ids.mdlPresentation)),
            );
            expect(await listed({ issuance: ["pid"] })).toEqual(
                sorted(
                    ids.pidPresentation,
                    ids.mdlPresentation,
                    ids.pidIssuance,
                ),
            );
            expect(
                await listed({
                    presentation: ["pid", "other"],
                    issuance: ["mdl", "pid"],
                }),
            ).toEqual(
                sorted(
                    ids.pidPresentation,
                    ids.pidIssuance,
                    ids.pidAndMdlIssuance,
                    ids.mdlIssuance,
                ),
            );

            // The limits combine with the other list filters.
            expect(
                await listed(
                    { issuance: ["pid", "mdl"] },
                    { credentialConfigurationId: "mdl", type: "issuance" },
                ),
            ).toEqual(sorted(ids.pidAndMdlIssuance, ids.mdlIssuance));
            expect(
                await listed(
                    { issuance: ["pid"] },
                    { credentialConfigurationId: "mdl" },
                ),
            ).toEqual([]);
            // All of them are open, so a reader of presentations sees none.
            expect(
                await listed(
                    { presentation: ["pid"], issuance: ["pid"] },
                    { hideOpen: ["presentation"] },
                ),
            ).toEqual(sorted(ids.pidIssuance));

            const counts = await adapter.countForTenant(tenantId, {
                configLimits: { presentation: ["pid"], issuance: ["pid"] },
            });
            expect(
                Object.fromEntries(
                    counts.map(({ type, count }) => [type, count]),
                ),
            ).toEqual({ presentation: 1, issuance: 1 });

            // The other statistics leave out the same sessions.
            const pidCompletedAt = new Date("2026-10-10T10:00:00Z");
            await repository.update(ids.pidIssuance, {
                status: SessionStatus.Failed,
                failureCode: "pid_failure",
            });
            await repository.update(ids.mdlIssuance, {
                status: SessionStatus.Failed,
                failureCode: "mdl_failure",
            });
            const limited = {
                type: "issuance" as const,
                configLimits: { issuance: ["pid"] },
            };
            expect(
                await adapter.topFailureCodesForTenant(tenantId, limited, 10),
            ).toEqual([{ code: "pid_failure", count: 1 }]);
            await repository.update(ids.pidIssuance, {
                status: SessionStatus.Completed,
                updatedAt: pidCompletedAt,
            });
            await repository.update(ids.mdlIssuance, {
                status: SessionStatus.Completed,
                updatedAt: new Date("2026-10-11T10:00:00Z"),
            });
            expect(
                await adapter.lastUpdatedForTenant(tenantId, {
                    ...limited,
                    status: SessionStatus.Completed,
                }),
            ).toEqual(pidCompletedAt);
        });

        it("lists only tenant summaries with filters, ordering and pagination", async () => {
            const repository = getDataSource().getRepository(Session);
            await repository.delete({ id: sessionId });
            const ids = [randomUUID(), randomUUID(), randomUUID()];
            await repository.save([
                {
                    id: ids[0],
                    tenantId: "tenant-a",
                    createdAt: new Date("2025-01-01"),
                    updatedAt: new Date("2025-01-03"),
                    offer,
                },
                {
                    id: ids[1],
                    tenantId: "tenant-a",
                    createdAt: new Date("2025-01-02"),
                    updatedAt: new Date("2025-01-02"),
                    requestId: "",
                    status: SessionStatus.Completed,
                },
                {
                    id: ids[2],
                    tenantId: "tenant-b",
                    createdAt: new Date("2025-01-03"),
                    updatedAt: new Date("2025-01-01"),
                },
            ]);
            const page = await adapter.listForTenant("tenant-a", {
                page: 1,
                pageSize: 1,
            });
            expect(page.total).toBe(2);
            expect(page.items).toEqual([
                {
                    id: ids[0],
                    status: SessionStatus.Active,
                    createdAt: new Date("2025-01-01"),
                    updatedAt: new Date("2025-01-03"),
                    expiresAt: null,
                    requestId: null,
                    failureCode: null,
                    reference: null,
                },
            ]);
            expect(page.items[0]).not.toBeInstanceOf(Session);
            expect(
                await adapter.listForTenant("tenant-a", {
                    page: 2,
                    pageSize: 1,
                }),
            ).toMatchObject({ total: 2, items: [{ id: ids[1] }] });
            expect(
                await adapter.listForTenant("tenant-a", {
                    page: 3,
                    pageSize: 1,
                }),
            ).toEqual({ total: 2, items: [] });
            expect(
                await adapter.listForTenant("tenant-a", {
                    page: 1,
                    pageSize: 10,
                    type: "issuance",
                }),
            ).toMatchObject({ total: 1, items: [{ id: ids[0] }] });
            expect(
                await adapter.listForTenant("tenant-a", {
                    page: 1,
                    pageSize: 10,
                    type: "presentation",
                    status: [SessionStatus.Completed],
                }),
            ).toMatchObject({
                total: 1,
                items: [{ id: ids[1], requestId: "" }],
            });
            expect(
                await adapter.listForTenant("tenant-a", {
                    page: 1,
                    pageSize: 10,
                    type: "presentation",
                    status: [SessionStatus.Active],
                }),
            ).toEqual({ total: 0, items: [] });
            expect(
                (
                    await adapter.listForTenant("tenant-a", {
                        page: 1,
                        pageSize: 10,
                        sortBy: "createdAt",
                        sortOrder: "desc",
                    })
                ).items.map((item) => item.id),
            ).toEqual([ids[1], ids[0]]);
            expect(
                (
                    await adapter.listForTenant("tenant-a", {
                        page: 1,
                        pageSize: 10,
                        sortBy: "createdAt",
                        sortOrder: "asc",
                    })
                ).items.map((item) => item.id),
            ).toEqual([ids[0], ids[1]]);
        });

        describe("list filters", () => {
            const ids = {
                pidOffer: "3f2a0000-0000-4000-8000-000000000001",
                mdlOffer: "3f2b0000-0000-4000-8000-000000000002",
                failedAge: "9c000000-0000-4000-8000-000000000003",
                pendingAge: "9c100000-0000-4000-8000-000000000004",
                otherTenant: "3f2a0000-0000-4000-8000-000000000005",
            };
            const list = (query: Partial<SessionListQuery>) =>
                adapter
                    .listForTenant("tenant-a", {
                        page: 1,
                        pageSize: 10,
                        sortBy: "id",
                        sortOrder: "asc",
                        ...query,
                    })
                    .then(({ items, total }) => ({
                        total,
                        ids: items.map((item) => item.id),
                    }));

            beforeEach(async () => {
                const repository = getDataSource().getRepository(Session);
                await repository.createQueryBuilder().delete().execute();
                await repository.save([
                    {
                        id: ids.pidOffer,
                        tenantId: "tenant-a",
                        createdAt: new Date("2026-10-02T08:00:00Z"),
                        updatedAt: new Date("2026-10-02T08:05:00Z"),
                        credentialConfigurationIds: ["pid", "pid-mdoc"],
                        authorization_code:
                            hashAuthorizationCode("pre-auth-code"),
                        reference: "order-4711",
                    },
                    {
                        id: ids.mdlOffer,
                        tenantId: "tenant-a",
                        walletNonce: "mdl-offer-nonce",
                        createdAt: new Date("2026-10-02T09:00:00Z"),
                        updatedAt: new Date("2026-10-02T09:00:00Z"),
                        status: SessionStatus.Fetched,
                        credentialConfigurationIds: ["mdl"],
                    },
                    {
                        id: ids.failedAge,
                        tenantId: "tenant-a",
                        createdAt: new Date("2026-10-02T10:00:00Z"),
                        updatedAt: new Date("2026-10-02T10:30:00Z"),
                        requestId: "age-check",
                        walletNonce: "11111111-1111-4111-8111-111111111111",
                        status: SessionStatus.Failed,
                        failureCode: "trust_chain_not_trusted",
                    },
                    {
                        id: ids.pendingAge,
                        tenantId: "tenant-a",
                        createdAt: new Date("2026-10-02T11:00:00Z"),
                        updatedAt: new Date("2026-10-02T11:00:00Z"),
                        requestId: "age-check",
                        expiresAt: new Date("2026-10-02T11:05:00Z"),
                        reference: "case-42",
                    },
                    {
                        id: ids.otherTenant,
                        tenantId: "tenant-b",
                        createdAt: new Date("2026-10-02T08:00:00Z"),
                        credentialConfigurationIds: ["pid"],
                        authorization_code:
                            hashAuthorizationCode("pre-auth-code"),
                        reference: "order-4711",
                        requestId: "age-check",
                        failureCode: "trust_chain_not_trusted",
                    },
                ]);
            });

            it("finds issuance session IDs by reference, within the tenant", async () => {
                expect(
                    await adapter.findIssuanceIdsByReference(
                        "tenant-a",
                        "order-4711",
                        10,
                    ),
                ).toEqual([ids.pidOffer]);
                // A presentation session with the reference is not an issuance.
                expect(
                    await adapter.findIssuanceIdsByReference(
                        "tenant-a",
                        "case-42",
                        10,
                    ),
                ).toEqual([]);
                expect(
                    await adapter.findIssuanceIdsByReference(
                        "tenant-b",
                        "order-4711",
                        10,
                    ),
                ).toEqual([]);
                expect(
                    await adapter.findIssuanceIdsByReference(
                        "tenant-a",
                        "order-4711",
                        0,
                    ),
                ).toEqual([]);
            });

            it("filters by creation and update time ranges, bounds included", async () => {
                expect(
                    await list({
                        createdFrom: new Date("2026-10-02T09:00:00Z"),
                        createdTo: new Date("2026-10-02T10:00:00Z"),
                    }),
                ).toEqual({ total: 2, ids: [ids.mdlOffer, ids.failedAge] });
                expect(
                    await list({
                        updatedFrom: new Date("2026-10-02T10:30:00Z"),
                    }),
                ).toEqual({ total: 2, ids: [ids.failedAge, ids.pendingAge] });
                expect(
                    await list({ updatedTo: new Date("2026-10-02T08:05:00Z") }),
                ).toEqual({ total: 1, ids: [ids.pidOffer] });
            });

            it("matches any of several statuses", async () => {
                expect(
                    await list({
                        status: [SessionStatus.Active, SessionStatus.Fetched],
                    }),
                ).toEqual({
                    total: 3,
                    ids: [ids.pidOffer, ids.mdlOffer, ids.pendingAge],
                });
            });

            it("filters by configuration, failure code and id prefix", async () => {
                expect(await list({ requestId: "age-check" })).toEqual({
                    total: 2,
                    ids: [ids.failedAge, ids.pendingAge],
                });
                expect(
                    await list({ credentialConfigurationId: "pid" }),
                ).toEqual({
                    total: 1,
                    ids: [ids.pidOffer],
                });
                expect(
                    await list({ credentialConfigurationId: "pid-mdoc" }),
                ).toEqual({
                    total: 1,
                    ids: [ids.pidOffer],
                });
                // A session without an offer matches by what the wallet asked for.
                await getDataSource()
                    .getRepository(Session)
                    .update(ids.mdlOffer, {
                        credentialConfigurationIds: [],
                        requestedConfigurationIds: ["loyalty"],
                    });
                expect(
                    await list({ credentialConfigurationId: "loyalty" }),
                ).toEqual({ total: 1, ids: [ids.mdlOffer] });
                expect(
                    await list({ credentialConfigurationId: "mdl" }),
                ).toEqual({ total: 0, ids: [] });
                // Only whole configuration ids match.
                expect(await list({ credentialConfigurationId: "pi" })).toEqual(
                    {
                        total: 0,
                        ids: [],
                    },
                );
                expect(
                    await list({ failureCode: "trust_chain_not_trusted" }),
                ).toEqual({
                    total: 1,
                    ids: [ids.failedAge],
                });
                expect(await list({ id: "3F2" })).toEqual({
                    total: 2,
                    ids: [ids.pidOffer, ids.mdlOffer],
                });
                expect(await list({ id: ids.mdlOffer })).toEqual({
                    total: 1,
                    ids: [ids.mdlOffer],
                });
            });

            it("combines filters and counts the total over all pages", async () => {
                const query = {
                    type: "presentation" as const,
                    createdFrom: new Date("2026-10-02T09:30:00Z"),
                    status: [SessionStatus.Active, SessionStatus.Failed],
                };
                expect(await list(query)).toEqual({
                    total: 2,
                    ids: [ids.failedAge, ids.pendingAge],
                });
                expect(await list({ ...query, pageSize: 1, page: 2 })).toEqual({
                    total: 2,
                    ids: [ids.pendingAge],
                });
                expect(
                    await list({
                        ...query,
                        failureCode: "trust_chain_not_trusted",
                    }),
                ).toEqual({ total: 1, ids: [ids.failedAge] });
                expect(
                    await list({ type: "issuance", requestId: "age-check" }),
                ).toEqual({ total: 0, ids: [] });
            });

            it("searches by id prefix, wallet nonce, pre-authorized code and reference", async () => {
                expect(await list({ q: "9c1" })).toEqual({
                    total: 1,
                    ids: [ids.pendingAge],
                });
                expect(
                    await list({ q: "11111111-1111-4111-8111-111111111111" }),
                ).toEqual({ total: 1, ids: [ids.failedAge] });
                expect(await list({ q: "pre-auth-code" })).toEqual({
                    total: 1,
                    ids: [ids.pidOffer],
                });
                expect(await list({ q: "case-42" })).toEqual({
                    total: 1,
                    ids: [ids.pendingAge],
                });
                expect(await list({ q: "case" })).toEqual({
                    total: 0,
                    ids: [],
                });
                expect(
                    await list({ q: "order-4711", requestId: "age-check" }),
                ).toEqual({ total: 0, ids: [] });
            });

            it("finds the session behind a pasted offer or request link", async () => {
                const offerUri =
                    "https://issuer.example/issuers/tenant-a/vci/credential-offers/mdl-offer-nonce";
                expect(
                    await list({
                        q: `openid-credential-offer://?credential_offer_uri=${encodeURIComponent(offerUri)}`,
                    }),
                ).toEqual({ total: 1, ids: [ids.mdlOffer] });
                const requestUri =
                    "https://verifier.example/presentations/11111111-1111-4111-8111-111111111111/oid4vp/request/no-redirect";
                expect(
                    await list({
                        q: `openid4vp://?client_id=x509_hash%3Aabc&request_uri=${encodeURIComponent(requestUri)}`,
                    }),
                ).toEqual({ total: 1, ids: [ids.failedAge] });
                // A link to an unknown or malformed session matches nothing.
                expect(
                    await list({
                        q: "https://issuer.example/vci/credential-offers/3f2a",
                    }),
                ).toEqual({ total: 0, ids: [] });
            });

            it("never returns another tenant's sessions", async () => {
                for (const query of [
                    { q: "pre-auth-code" },
                    { q: "order-4711" },
                    { id: "3f2a" },
                    { credentialConfigurationId: "pid" },
                    { requestId: "age-check" },
                ])
                    expect((await list(query)).ids).not.toContain(
                        ids.otherTenant,
                    );
            });

            it("counts the tenant's sessions per type and status", async () => {
                const counts = await adapter.countForTenant("tenant-a", {});
                expect(counts).toHaveLength(4);
                expect(counts).toEqual(
                    expect.arrayContaining([
                        {
                            type: "issuance",
                            status: SessionStatus.Active,
                            count: 1,
                        },
                        {
                            type: "issuance",
                            status: SessionStatus.Fetched,
                            count: 1,
                        },
                        {
                            type: "presentation",
                            status: SessionStatus.Failed,
                            count: 1,
                        },
                        {
                            type: "presentation",
                            status: SessionStatus.Active,
                            count: 1,
                        },
                    ]),
                );
                const presentations = await adapter.countForTenant("tenant-a", {
                    type: "presentation",
                });
                expect(presentations.map((count) => count.type)).toEqual([
                    "presentation",
                    "presentation",
                ]);
                await expect(
                    adapter.countForTenant("tenant-unknown", {}),
                ).resolves.toEqual([]);
            });

            it("counts only sessions created in the time range, bounds included", async () => {
                const counts = await adapter.countForTenant("tenant-a", {
                    createdFrom: new Date("2026-10-02T09:00:00Z"),
                    createdTo: new Date("2026-10-02T10:00:00Z"),
                });

                expect(counts).toHaveLength(2);
                expect(counts).toEqual(
                    expect.arrayContaining([
                        {
                            type: "issuance",
                            status: SessionStatus.Fetched,
                            count: 1,
                        },
                        {
                            type: "presentation",
                            status: SessionStatus.Failed,
                            count: 1,
                        },
                    ]),
                );
            });

            it("returns the most frequent failure codes of one type, within the tenant", async () => {
                const failed = (
                    tenantId: string,
                    requestId: string | null,
                    failureCode: string | null,
                ) => ({
                    id: randomUUID(),
                    tenantId,
                    requestId: requestId ?? undefined,
                    status: SessionStatus.Failed,
                    failureCode: failureCode ?? undefined,
                    createdAt: new Date("2026-10-04T08:00:00Z"),
                });
                await getDataSource()
                    .getRepository(Session)
                    .save([
                        failed("tenant-a", "age-check", "invalid_proof"),
                        failed("tenant-a", "age-check", "invalid_proof"),
                        failed("tenant-a", "age-check", "access_denied"),
                        failed("tenant-a", null, "credential_failure"),
                        failed("tenant-a", "age-check", null),
                        failed("tenant-b", "age-check", "invalid_proof"),
                        // Only failed sessions count, even if another one has a code.
                        {
                            ...failed("tenant-a", "age-check", "invalid_proof"),
                            status: SessionStatus.Cancelled,
                        },
                    ]);
                const top = (
                    type: "issuance" | "presentation",
                    limit = 10,
                    createdFrom?: Date,
                ) =>
                    adapter.topFailureCodesForTenant(
                        "tenant-a",
                        { type, createdFrom },
                        limit,
                    );

                // The list fixture adds one trust_chain_not_trusted failure of 2026-10-02.
                await expect(top("presentation")).resolves.toEqual([
                    { code: "invalid_proof", count: 2 },
                    { code: "access_denied", count: 1 },
                    { code: "trust_chain_not_trusted", count: 1 },
                ]);
                await expect(top("presentation", 1)).resolves.toEqual([
                    { code: "invalid_proof", count: 2 },
                ]);
                await expect(top("issuance")).resolves.toEqual([
                    { code: "credential_failure", count: 1 },
                ]);
                await expect(
                    top("presentation", 10, new Date("2026-10-03T00:00:00Z")),
                ).resolves.toEqual([
                    { code: "invalid_proof", count: 2 },
                    { code: "access_denied", count: 1 },
                ]);
            });

            it("cuts long failure codes, so a wallet cannot blow up the result", async () => {
                const long = "x".repeat(MAX_FAILURE_CODE_LENGTH + 100);
                // Two codes that differ only after the cut count as one.
                await getDataSource()
                    .getRepository(Session)
                    .save(
                        [`${long}a`, `${long}b`].map((failureCode) => ({
                            id: randomUUID(),
                            tenantId: "tenant-a",
                            requestId: "age-check",
                            status: SessionStatus.Failed,
                            failureCode,
                        })),
                    );

                const codes = await adapter.topFailureCodesForTenant(
                    "tenant-a",
                    { type: "presentation" },
                    10,
                );

                expect(codes).toContainEqual({
                    code: long.slice(0, MAX_FAILURE_CODE_LENGTH),
                    count: 2,
                });
                expect(
                    codes.every(
                        ({ code }) => code.length <= MAX_FAILURE_CODE_LENGTH,
                    ),
                ).toBe(true);
            });

            it("returns the last update per type and status, within the tenant", async () => {
                await getDataSource()
                    .getRepository(Session)
                    .save(
                        [
                            ["tenant-a", "2026-10-03T09:00:00Z"],
                            ["tenant-a", "2026-10-03T10:00:00Z"],
                            ["tenant-b", "2026-10-04T10:00:00Z"],
                        ].map(([tenantId, updatedAt]) => ({
                            id: randomUUID(),
                            tenantId,
                            requestId: "age-check",
                            status: SessionStatus.Completed,
                            createdAt: new Date("2026-10-03T08:00:00Z"),
                            updatedAt: new Date(updatedAt),
                        })),
                    );
                const last = (
                    type: "issuance" | "presentation",
                    status: SessionStatus,
                    range: { createdFrom?: Date; createdTo?: Date } = {},
                ) =>
                    adapter.lastUpdatedForTenant("tenant-a", {
                        ...range,
                        type,
                        status,
                    });

                await expect(
                    last("presentation", SessionStatus.Completed),
                ).resolves.toEqual(new Date("2026-10-03T10:00:00Z"));
                await expect(
                    last("issuance", SessionStatus.Fetched),
                ).resolves.toEqual(new Date("2026-10-02T09:00:00Z"));
                await expect(
                    last("issuance", SessionStatus.Completed),
                ).resolves.toBeNull();
                await expect(
                    last("presentation", SessionStatus.Completed, {
                        createdTo: new Date("2026-10-03T07:00:00Z"),
                    }),
                ).resolves.toBeNull();
            });

            it("sorts by update time and returns the summary fields", async () => {
                const page = await adapter.listForTenant("tenant-a", {
                    page: 1,
                    pageSize: 10,
                    sortBy: "updatedAt",
                    sortOrder: "desc",
                });
                expect(page.items.map((item) => item.id)).toEqual([
                    ids.pendingAge,
                    ids.failedAge,
                    ids.mdlOffer,
                    ids.pidOffer,
                ]);
                expect(page.items[0]).toEqual({
                    id: ids.pendingAge,
                    status: SessionStatus.Active,
                    createdAt: new Date("2026-10-02T11:00:00Z"),
                    updatedAt: new Date("2026-10-02T11:00:00Z"),
                    expiresAt: new Date("2026-10-02T11:05:00Z"),
                    requestId: "age-check",
                    failureCode: null,
                    reference: "case-42",
                });
            });
        });

        it("deletes only the requested tenant's session and tolerates repeated or missing deletes", async () => {
            const repository = getDataSource().getRepository(Session);
            await expect(
                adapter.deleteForTenant(
                    "tenant-b",
                    sessionId,
                    undefined,
                    KEEP_NONE,
                ),
            ).resolves.toBe(false);
            expect(await repository.existsBy({ id: sessionId })).toBe(true);
            await expect(
                adapter.deleteForTenant(
                    "tenant-a",
                    sessionId,
                    undefined,
                    KEEP_NONE,
                ),
            ).resolves.toBe(true);
            expect(await repository.existsBy({ id: sessionId })).toBe(false);
            // A repeated delete finds nothing to delete.
            await expect(
                adapter.deleteForTenant(
                    "tenant-a",
                    sessionId,
                    undefined,
                    KEEP_NONE,
                ),
            ).resolves.toBe(false);
        });

        it("reads and deletes a session only within the requested type", async () => {
            const repository = getDataSource().getRepository(Session);
            const presentationId = randomUUID();
            await repository.save({
                id: presentationId,
                tenantId: "tenant-a",
                requestId: "pid-request",
            });

            expect(
                await adapter.findForTenant("tenant-a", sessionId, "issuance"),
            ).toMatchObject({ id: sessionId });
            expect(
                await adapter.findForTenant(
                    "tenant-a",
                    sessionId,
                    "presentation",
                ),
            ).toBeNull();
            expect(
                await adapter.findForTenant(
                    "tenant-a",
                    presentationId,
                    "presentation",
                ),
            ).toMatchObject({ id: presentationId });
            expect(
                await adapter.findForTenant(
                    "tenant-a",
                    presentationId,
                    "issuance",
                ),
            ).toBeNull();

            await adapter.deleteForTenant(
                "tenant-a",
                presentationId,
                "issuance",
                KEEP_NONE,
            );
            expect(
                await adapter.deleteForTenant(
                    "tenant-a",
                    sessionId,
                    "presentation",
                    KEEP_NONE,
                ),
            ).toBe(false);
            expect(await repository.existsBy({ id: presentationId })).toBe(
                true,
            );
            expect(await repository.existsBy({ id: sessionId })).toBe(true);

            await adapter.deleteForTenant(
                "tenant-a",
                presentationId,
                "presentation",
                KEEP_NONE,
            );
            await adapter.deleteForTenant(
                "tenant-a",
                sessionId,
                "issuance",
                KEEP_NONE,
            );
            expect(await repository.existsBy({ id: presentationId })).toBe(
                false,
            );
            expect(await repository.existsBy({ id: sessionId })).toBe(false);
        });

        it("finds overdue open presentations and unredeemed offers across tenants, without returning entities or sensitive data", async () => {
            const repository = getDataSource().getRepository(Session);
            const past = new Date("2025-01-01");
            const future = new Date("2025-01-03");
            const active = randomUUID();
            const fetched = randomUUID();
            const offer = randomUUID();
            await repository.save([
                {
                    id: active,
                    tenantId: "tenant-a",
                    requestId: "a",
                    expiresAt: past,
                    status: SessionStatus.Active,
                    responseEncryptionPrivateJwk: {
                        kty: "oct",
                        k: "private-key",
                    },
                },
                {
                    id: fetched,
                    tenantId: "tenant-b",
                    requestId: "b",
                    expiresAt: past,
                    status: SessionStatus.Fetched,
                },
                {
                    id: offer,
                    tenantId: "tenant-a",
                    credentialConfigurationIds: ["pid"],
                    expiresAt: past,
                    status: SessionStatus.Active,
                },
                // Redeemed offers: the wallet holds tokens or credentials.
                {
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    expiresAt: past,
                    status: SessionStatus.Active,
                    consumed: true,
                },
                {
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    expiresAt: past,
                    status: SessionStatus.Fetched,
                },
                {
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    expiresAt: future,
                    status: SessionStatus.Active,
                },
                {
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    requestId: "future",
                    expiresAt: future,
                    status: SessionStatus.Active,
                },
                {
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    requestId: "no-expiry",
                    status: SessionStatus.Active,
                },
                ...[
                    SessionStatus.Completed,
                    SessionStatus.Failed,
                    SessionStatus.Expired,
                ].flatMap((status) => [
                    {
                        id: randomUUID(),
                        tenantId: "tenant-a",
                        requestId: "terminal",
                        expiresAt: past,
                        status,
                    },
                    {
                        id: randomUUID(),
                        tenantId: "tenant-a",
                        expiresAt: past,
                        status,
                    },
                ]),
            ]);
            const result = await adapter.findExpiredSessionsForMaintenance(
                new Date("2025-01-02T12:00:00Z"),
            );
            expect(result).toHaveLength(3);
            expect(result).toEqual(
                expect.arrayContaining([
                    // Classification and age for the session telemetry.
                    {
                        id: active,
                        tenantId: "tenant-a",
                        requestId: "a",
                        credentialConfigurationIds: null,
                        createdAt: expect.any(Date),
                    },
                    {
                        id: fetched,
                        tenantId: "tenant-b",
                        requestId: "b",
                        credentialConfigurationIds: null,
                        createdAt: expect.any(Date),
                    },
                    {
                        id: offer,
                        tenantId: "tenant-a",
                        requestId: null,
                        credentialConfigurationIds: ["pid"],
                        createdAt: expect.any(Date),
                    },
                ]),
            );
            expect(result[0]).not.toBeInstanceOf(Session);
        });

        it("deletes only the selected tenant's sessions strictly before the creation cutoff", async () => {
            const repository = getDataSource().getRepository(Session);
            const cutoff = new Date("2025-01-02T12:00:00Z");
            await repository.update(sessionId, {
                createdAt: new Date("2025-01-01T12:00:00Z"),
            });
            const boundaryId = randomUUID();
            const otherId = randomUUID();
            await repository.save([
                { id: boundaryId, tenantId: "tenant-a", createdAt: cutoff },
                {
                    id: otherId,
                    tenantId: "tenant-b",
                    createdAt: new Date("2025-01-01T12:00:00Z"),
                },
            ]);
            await expect(
                adapter.deleteSessionsCreatedBefore(
                    "tenant-a",
                    cutoff,
                    KEEP_NONE,
                ),
            ).resolves.toBe(1);
            expect(await repository.findOneBy({ id: sessionId })).toBeNull();
            expect(
                await repository.findOneBy({ id: boundaryId }),
            ).not.toBeNull();
            expect(await repository.findOneBy({ id: otherId })).not.toBeNull();
            await expect(
                adapter.deleteSessionsCreatedBefore(
                    "tenant-a",
                    cutoff,
                    KEEP_NONE,
                ),
            ).resolves.toBe(0);
        });

        it("removes exactly the existing claim fields as SQL NULL, retaining evidence and metadata and making retries no-ops", async () => {
            const repository = getDataSource().getRepository(Session);
            const lastIssuanceError = {
                credentialConfigurationId: "pid",
                error: "invalid_credential_request",
                message: "the webhook answered with HTTP 500",
                occurredAt: "2025-01-01T12:30:00.000Z",
            };
            const cutoff = new Date("2025-01-02T12:00:00Z");
            await repository.save({
                id: sessionId,
                tenantId: "tenant-a",
                createdAt: new Date("2025-01-01T12:00:00Z"),
                updatedAt: new Date("2025-01-01T13:00:00Z"),
                credentials: [],
                credentialPayload: { credentialConfigurationIds: ["pid"] },
                auth_queries: {},
                offer,
                requestObject: "signed-request",
                responseEncryptionPrivateJwk: { kty: "oct", k: "private-key" },
                subjectBindings: {
                    pid: {
                        credentialConfigurationId: "pid",
                        stage: "credential_request",
                        outcome: "match",
                        action: "issue",
                        checkedAt: "2025-01-01T12:00:00.000Z",
                        fields: [],
                    },
                },
                externalSubject: "subject-at-external-as",
                refresh_token: "refresh-token-hash",
                status: SessionStatus.Completed,
                requestId: "presentation",
                errorReason: "preserved",
                lastIssuanceError,
            });
            const untouched = [randomUUID(), randomUUID()];
            await repository.save([
                {
                    id: untouched[0],
                    tenantId: "tenant-a",
                    createdAt: cutoff,
                    offer,
                },
                {
                    id: untouched[1],
                    tenantId: "tenant-b",
                    createdAt: new Date("2025-01-01T12:00:00Z"),
                    offer,
                },
            ]);
            await expect(
                adapter.removeClaimsOfSessionsCreatedBefore("tenant-a", cutoff),
            ).resolves.toBe(1);
            const stored = await repository.findOneByOrFail({ id: sessionId });
            expect(stored).toMatchObject({
                status: SessionStatus.Completed,
                requestId: "presentation",
                errorReason: "preserved",
                lastIssuanceError,
                updatedAt: new Date("2025-01-01T13:00:00Z"),
            });
            expect(stored.credentials).toEqual([]);
            const fields = [
                "credentialPayload",
                "externalSubject",
                "refresh_token",
                "auth_queries",
                "offer",
                "requestObject",
                "responseEncryptionPrivateJwk",
                "subjectBindings",
            ] as const;
            const query = repository
                .createQueryBuilder("s")
                .where("s.id = :id", { id: sessionId });
            for (const field of fields) query.addSelect(`s.${field}`, field);
            const raw = await query.getRawOne();
            for (const field of fields) {
                expect(stored[field]).toBeNull();
                expect(raw[field]).toBeNull();
            }
            for (const id of untouched)
                expect(
                    (await repository.findOneByOrFail({ id })).offer,
                ).toEqual(offer);
            await expect(
                adapter.removeClaimsOfSessionsCreatedBefore("tenant-a", cutoff),
            ).resolves.toBe(0);
            await adapter.updateForTenant("tenant-a", sessionId, {
                lastIssuanceError: null,
            });
            expect(
                (await repository.findOneByOrFail({ id: sessionId }))
                    .lastIssuanceError,
            ).toBeNull();
        });

        it("removes the claims of sessions whose claims expired, across tenants, except under a legal hold", async () => {
            const sessions = getDataSource().getRepository(Session);
            const now = new Date("2025-01-02T12:00:00Z");
            const created = new Date("2025-01-02T11:55:00Z");
            const updatedAt = new Date("2025-01-02T11:56:00Z");
            const claims = {
                credentialPayload: { credentialConfigurationIds: ["pid"] },
                auth_queries: {},
            };
            const [expired, otherTenant, notYet, withoutEnd, held] = [
                randomUUID(),
                randomUUID(),
                randomUUID(),
                randomUUID(),
                randomUUID(),
            ];
            await sessions.save([
                {
                    id: expired,
                    tenantId: "tenant-a",
                    createdAt: created,
                    updatedAt,
                    claimsExpireAt: new Date("2025-01-02T11:59:59Z"),
                    status: SessionStatus.Completed,
                    ...claims,
                },
                {
                    id: otherTenant,
                    tenantId: "tenant-b",
                    createdAt: created,
                    claimsExpireAt: new Date("2025-01-02T11:00:00Z"),
                    ...claims,
                },
                {
                    id: notYet,
                    tenantId: "tenant-a",
                    createdAt: created,
                    claimsExpireAt: now,
                    ...claims,
                },
                {
                    id: withoutEnd,
                    tenantId: "tenant-a",
                    createdAt: new Date("2020-01-01T00:00:00Z"),
                    ...claims,
                },
                {
                    id: held,
                    tenantId: "tenant-a",
                    createdAt: created,
                    claimsExpireAt: new Date("2025-01-02T11:00:00Z"),
                    ...claims,
                },
            ]);
            await getDataSource()
                .getRepository(LegalHold)
                .insert({
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    sessionId: held,
                    reference: null,
                    reason: "case 1",
                    createdBy: { type: "client", id: "admin" },
                });

            await expect(adapter.removeClaimsExpiredBefore(now)).resolves.toBe(
                2,
            );

            for (const id of [expired, otherTenant]) {
                const stored = await sessions.findOneByOrFail({ id });
                expect(stored.credentialPayload).toBeNull();
                expect(stored.auth_queries).toBeNull();
                // Not selected again on the next run.
                expect(stored.claimsExpireAt).toBeNull();
            }
            const kept = await sessions.findOneByOrFail({ id: expired });
            expect(kept).toMatchObject({
                status: SessionStatus.Completed,
                updatedAt,
            });
            for (const id of [notYet, withoutEnd, held])
                expect(
                    (await sessions.findOneByOrFail({ id })).credentialPayload,
                ).toEqual(claims.credentialPayload);
            await expect(adapter.removeClaimsExpiredBefore(now)).resolves.toBe(
                0,
            );
        });

        it("names, of the given sessions, those whose claims are due", async () => {
            const sessions = getDataSource().getRepository(Session);
            const cutoff = new Date("2025-01-02T12:00:00Z");
            const before = new Date("2025-01-01T12:00:00Z");
            const [old, recent, held, otherTenant] = [
                randomUUID(),
                randomUUID(),
                randomUUID(),
                randomUUID(),
            ];
            await sessions.save([
                { id: old, tenantId: "tenant-a", createdAt: before },
                { id: recent, tenantId: "tenant-a", createdAt: cutoff },
                { id: held, tenantId: "tenant-a", createdAt: before },
                { id: otherTenant, tenantId: "tenant-b", createdAt: before },
            ]);
            await getDataSource()
                .getRepository(LegalHold)
                .insert({
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    sessionId: held,
                    reference: null,
                    reason: "case 1",
                    createdBy: { type: "client", id: "admin" },
                });

            await expect(
                adapter.sessionsWithClaimsDue("tenant-a", cutoff, [
                    old,
                    recent,
                    held,
                    otherTenant,
                ]),
            ).resolves.toEqual([old]);
            await expect(
                adapter.sessionsWithClaimsDue("tenant-a", cutoff, []),
            ).resolves.toEqual([]);
        });

        it("removes the authentic source authorizations of the tenant's given sessions only", async () => {
            const sessions = getDataSource().getRepository(Session);
            const authorizations = getDataSource().getRepository(
                AuthenticSourceAuthorizationEntity,
            );
            const retention = new TypeOrmAuthenticSourceRetention(
                authorizations,
            );
            const [first, second, otherTenant] = [
                randomUUID(),
                randomUUID(),
                randomUUID(),
            ];
            const before = new Date("2025-01-01T12:00:00Z");
            const cutoff = new Date("2025-01-02T12:00:00Z");
            const recent = randomUUID();
            await sessions.save([
                { id: first, tenantId: "tenant-a", createdAt: before },
                { id: second, tenantId: "tenant-a", createdAt: before },
                { id: recent, tenantId: "tenant-a", createdAt: cutoff },
                { id: otherTenant, tenantId: "tenant-b", createdAt: before },
            ]);
            const authorization = (tenantId: string, id: string) => ({
                tenantId,
                sessionId: id,
                sourceId: "registry",
                authSession: randomUUID(),
                stateHash: randomUUID(),
                browserHash: randomUUID(),
                status: "authorized",
                request: { codeVerifier: "v", nonce: "n" },
                token: {
                    accessToken: "at",
                    dpopPrivateJwk: {},
                    dpopPublicJwk: {},
                },
                expiresAt: new Date("2025-01-01T13:00:00Z"),
            });
            await authorizations.save([
                authorization("tenant-a", first),
                authorization("tenant-a", first),
                authorization("tenant-a", second),
                authorization("tenant-a", recent),
                authorization("tenant-b", otherTenant),
            ]);

            // Created before the cutoff, in the tenant, once each, in pages.
            const [low, high] = [first, second].sort();
            await expect(
                retention.heldSessionIds("tenant-a", cutoff, { limit: 1 }),
            ).resolves.toEqual([low]);
            await expect(
                retention.heldSessionIds("tenant-a", cutoff, {
                    after: low,
                    limit: 5,
                }),
            ).resolves.toEqual([high]);
            await expect(
                retention.removeForSessions("tenant-a", [first, otherTenant]),
            ).resolves.toBe(2);

            const left = await authorizations.find();
            expect(left.map((row) => row.sessionId).sort()).toEqual(
                [second, recent, otherTenant].sort(),
            );
        });

        it("clears the chained authorization server's upstream claims with the claims of the issuance session it names", async () => {
            const sessions = getDataSource().getRepository(Session);
            const chained = getDataSource().getRepository(
                ChainedAsSessionEntity,
            );
            const retention = new TypeOrmChainedAsUpstreamClaimsRetention(
                chained,
            );
            const [first, second, recent, otherTenant, cleared] = [
                randomUUID(),
                randomUUID(),
                randomUUID(),
                randomUUID(),
                randomUUID(),
            ];
            const before = new Date("2025-01-01T12:00:00Z");
            const cutoff = new Date("2025-01-02T12:00:00Z");
            await sessions.save([
                { id: first, tenantId: "tenant-a", createdAt: before },
                { id: second, tenantId: "tenant-a", createdAt: before },
                { id: recent, tenantId: "tenant-a", createdAt: cutoff },
                { id: otherTenant, tenantId: "tenant-b", createdAt: before },
                { id: cleared, tenantId: "tenant-a", createdAt: before },
            ]);
            const chainedSession = (
                tenantId: string,
                issuerState: string,
                claims = true,
            ) => ({
                id: randomUUID(),
                tenantId,
                status: ChainedAsSessionStatus.TOKEN_ISSUED,
                issuerState,
                clientId: "wallet",
                redirectUri: "https://wallet.example/cb",
                upstreamIdTokenClaims: claims
                    ? { iss: "https://idp.example", sub: "person" }
                    : null,
                upstreamAccessTokenClaims: claims ? { scope: "openid" } : null,
                refreshToken: `hash-${randomUUID()}`,
                refreshTokenExpiresAt: new Date("2025-02-01T12:00:00Z"),
                expiresAt: new Date("2025-01-01T13:00:00Z"),
            });
            const rows = [
                chainedSession("tenant-a", first),
                chainedSession("tenant-a", first),
                chainedSession("tenant-a", second),
                chainedSession("tenant-a", recent),
                chainedSession("tenant-b", otherTenant),
                // Cleared at a sealed refresh: nothing left to remove.
                chainedSession("tenant-a", cleared, false),
                // Names another tenant's session: not held for this tenant
                // (removeWithoutSession clears it).
                chainedSession("tenant-a", otherTenant),
            ];
            await chained.save(rows);

            // Sessions created before the cutoff, in the tenant, holding
            // upstream claims, once each, in pages.
            const [low, high] = [first, second].sort();
            await expect(
                retention.heldSessionIds("tenant-a", cutoff, { limit: 1 }),
            ).resolves.toEqual([low]);
            await expect(
                retention.heldSessionIds("tenant-a", cutoff, {
                    after: low,
                    limit: 5,
                }),
            ).resolves.toEqual([high]);
            await expect(
                retention.heldSessionIds("tenant-a", cutoff, { limit: 10 }),
            ).resolves.toEqual([low, high]);
            await expect(
                retention.removeForSessions("tenant-a", []),
            ).resolves.toBe(0);
            // Counts the rows that still held claims.
            await expect(
                retention.removeForSessions("tenant-a", [first, cleared]),
            ).resolves.toBe(2);

            const left = await chained.find();
            const withClaims = left
                .filter(
                    (row) =>
                        row.upstreamIdTokenClaims ||
                        row.upstreamAccessTokenClaims,
                )
                .map((row) => row.id)
                .sort();
            expect(withClaims).toEqual(
                [rows[2].id, rows[3].id, rows[4].id, rows[6].id].sort(),
            );
            // The session, its refresh token and the other columns stay.
            const firstRow = left.find((row) => row.id === rows[0].id);
            expect(firstRow).toMatchObject({
                upstreamIdTokenClaims: null,
                upstreamAccessTokenClaims: null,
                refreshToken: rows[0].refreshToken,
                status: ChainedAsSessionStatus.TOKEN_ISSUED,
            });
        });

        it("clears the upstream claims of a chained session without an issuance session once it is past the cutoff", async () => {
            const sessions = getDataSource().getRepository(Session);
            const chained = getDataSource().getRepository(
                ChainedAsSessionEntity,
            );
            const retention = new TypeOrmChainedAsUpstreamClaimsRetention(
                chained,
            );
            const before = new Date("2025-01-01T12:00:00Z");
            const cutoff = new Date("2025-01-02T12:00:00Z");
            const linked = randomUUID();
            const otherTenants = randomUUID();
            await sessions.save([
                { id: linked, tenantId: "tenant-a", createdAt: before },
                { id: otherTenants, tenantId: "tenant-b", createdAt: before },
            ]);
            const chainedSession = (
                tenantId: string,
                issuerState: string,
                createdAt: Date,
            ) => ({
                id: randomUUID(),
                tenantId,
                status: ChainedAsSessionStatus.TOKEN_ISSUED,
                issuerState,
                clientId: "wallet",
                redirectUri: "https://wallet.example/cb",
                upstreamIdTokenClaims: { sub: "person" },
                upstreamAccessTokenClaims: { scope: "openid" },
                expiresAt: new Date("2025-01-01T13:00:00Z"),
                createdAt,
            });
            const rows = [
                // Wallet-initiated, or its session already deleted.
                chainedSession("tenant-a", randomUUID(), before),
                // Too recent.
                chainedSession("tenant-a", randomUUID(), cutoff),
                // Its session exists: retention decides through it, legal
                // holds included.
                chainedSession("tenant-a", linked, before),
                // Another tenant.
                chainedSession("tenant-b", randomUUID(), before),
                // Names another tenant's session: none of this tenant.
                chainedSession("tenant-a", otherTenants, before),
            ];
            await chained.save(rows);

            await expect(
                retention.removeWithoutSession("tenant-a", cutoff),
            ).resolves.toBe(2);

            const left = await chained.find();
            const withClaims = left
                .filter((row) => row.upstreamIdTokenClaims)
                .map((row) => row.id)
                .sort();
            expect(withClaims).toEqual(
                [rows[1].id, rows[2].id, rows[3].id].sort(),
            );
        });

        it("clears upstream claims without a session over several batches", async () => {
            const chained = getDataSource().getRepository(
                ChainedAsSessionEntity,
            );
            const retention = new TypeOrmChainedAsUpstreamClaimsRetention(
                chained,
                2,
            );
            await chained.save(
                Array.from({ length: 5 }, () => ({
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    status: ChainedAsSessionStatus.TOKEN_ISSUED,
                    issuerState: randomUUID(),
                    clientId: "wallet",
                    redirectUri: "https://wallet.example/cb",
                    upstreamIdTokenClaims: { sub: "person" },
                    expiresAt: new Date("2025-01-01T13:00:00Z"),
                    createdAt: new Date("2025-01-01T12:00:00Z"),
                })),
            );

            await expect(
                retention.removeWithoutSession(
                    "tenant-a",
                    new Date("2025-01-02T12:00:00Z"),
                ),
            ).resolves.toBe(5);
            const left = await chained.find();
            expect(left.filter((row) => row.upstreamIdTokenClaims)).toEqual([]);
        });

        it("guards empty orphan snapshots and applies default-cutoff deletion only outside the known tenant list", async () => {
            const repository = getDataSource().getRepository(Session);
            const cutoff = new Date("2025-01-02T12:00:00Z");
            const outsideSnapshot = randomUUID();
            const atCutoff = randomUUID();
            await repository.update(sessionId, {
                createdAt: new Date("2025-01-01T12:00:00Z"),
            });
            await repository.save([
                {
                    id: outsideSnapshot,
                    tenantId: "tenant-b",
                    createdAt: new Date("2025-01-01T12:00:00Z"),
                },
                { id: atCutoff, tenantId: "tenant-b", createdAt: cutoff },
            ]);
            await expect(
                adapter.deleteOrphanedSessionsCreatedBefore([], cutoff),
            ).resolves.toBe(0);
            expect(await repository.count()).toBe(3);
            // The maintenance port receives an authoritative snapshot of tenant IDs.
            await expect(
                adapter.deleteOrphanedSessionsCreatedBefore(
                    ["tenant-a"],
                    cutoff,
                ),
            ).resolves.toBe(1);
            expect(
                await repository.findOneBy({ id: outsideSnapshot }),
            ).toBeNull();
            expect(await repository.findOneBy({ id: atCutoff })).not.toBeNull();
            expect(
                await repository.findOneBy({ id: sessionId }),
            ).not.toBeNull();
        });

        describe("retention protection", () => {
            const old = new Date("2025-01-01T12:00:00Z");
            const cutoff = new Date("2025-01-02T12:00:00Z");

            it("stores the resolved session ID when setting a hold", async () => {
                const db = getDataSource();
                const id = "abcdefab-cdef-4123-8567-89abcdef0130";
                const requested =
                    db.options.type === "postgres" ? id.toUpperCase() : id;
                const sessions = db.getRepository(Session);
                await sessions.save({ id, tenantId: "tenant-a" });
                const repository = db.getRepository(LegalHold);
                const holds = new LegalHolds(
                    new TypeOrmLegalHoldRepository(repository),
                    new SessionStore(adapter),
                    async () => undefined,
                );
                const held = await holds.set({
                    tenantId: "tenant-a",
                    target: { sessionId: requested },
                    reason: "case 1",
                    actor: { type: "client", id: "admin" },
                });
                expect(held.sessionId).toBe(id);
                const saved = await repository.findOneByOrFail({ id: held.id });
                expect(saved.sessionId).toBe(id);
            });

            async function hold(
                tenantId: string,
                target: { sessionId?: string; reference?: string },
            ) {
                await getDataSource()
                    .getRepository(LegalHold)
                    .insert({
                        id: randomUUID(),
                        tenantId,
                        sessionId: target.sessionId ?? null,
                        reference: target.reference ?? null,
                        reason: "case 1",
                        createdBy: { type: "client", id: "admin" },
                    });
            }

            async function statusEntry(tenantId: string, id: string) {
                const db = getDataSource();
                await db.getRepository(StatusListEntity).save({
                    id: "list",
                    tenantId,
                    elements: [],
                    stack: [],
                    allocationOrder: [],
                    freeCount: 0,
                    bits: 1,
                });
                await db.getRepository(StatusMapping).insert({
                    tenantId,
                    sessionId: id,
                    statusListId: "list",
                    list: "https://issuer.example/status/list",
                    index: 0,
                    credentialConfigurationId: "pid",
                });
            }

            async function checkRetentionProtection(
                _name: string,
                spelling: (id: string) => string,
            ) {
                const repository = getDataSource().getRepository(Session);
                const postgres = getDataSource().options.type === "postgres";
                const canonical = "abcdefab-cdef-4123-8567-89abcdef0123";
                const legacyId = spelling(canonical);
                // SQLite stores distinct spellings as distinct, exact IDs.
                const byId = postgres ? canonical : legacyId;
                const free =
                    postgres || byId === canonical ? randomUUID() : canonical;
                const [byReference, otherTenant] = [randomUUID(), randomUUID()];
                await repository.delete({ id: sessionId });
                await repository.save([
                    {
                        id: byId,
                        tenantId: "tenant-a",
                        createdAt: old,
                        claimsExpireAt: old,
                        offer,
                        credentials: [],
                    },
                    {
                        id: byReference,
                        tenantId: "tenant-a",
                        reference: "case-1",
                        createdAt: old,
                        claimsExpireAt: old,
                        offer,
                        credentials: [],
                    },
                    {
                        id: free,
                        tenantId: "tenant-a",
                        createdAt: old,
                        claimsExpireAt: old,
                        offer,
                    },
                    {
                        id: otherTenant,
                        tenantId: "tenant-b",
                        reference: "case-1",
                        createdAt: old,
                    },
                ]);
                await hold("tenant-a", { sessionId: legacyId });
                await hold("tenant-a", { reference: "case-1" });
                await hold("tenant-b", {
                    sessionId: postgres ? free.toUpperCase() : free,
                });
                for (const sessionId of [
                    "not-a-uuid",
                    `{${free}`,
                    `${free}-`,
                    free.replace("-", "--"),
                ])
                    await hold("tenant-a", { sessionId });
                const logs = getDataSource().getRepository(SessionLogEntry);
                for (const sessionId of [byId, free])
                    await logs.save({
                        sessionId,
                        timestamp: old,
                        level: "info",
                        message: "old",
                    });

                await expect(
                    adapter.sessionsWithClaimsDue("tenant-a", cutoff, [
                        byId,
                        byReference,
                        free,
                    ]),
                ).resolves.toEqual([free]);
                await expect(
                    adapter.removeClaimsOfSessionsCreatedBefore(
                        "tenant-a",
                        cutoff,
                    ),
                ).resolves.toBe(1);
                await expect(
                    adapter.removeClaimsExpiredBefore(cutoff),
                ).resolves.toBe(1);
                await expect(
                    adapter.removeEvidenceOfSessionsCreatedBefore(
                        "tenant-a",
                        cutoff,
                    ),
                ).resolves.toBe(0);
                for (const id of [byId, byReference]) {
                    const stored = await repository.findOneByOrFail({ id });
                    expect(stored.offer).toEqual(offer);
                    expect(stored.credentials).toEqual([]);
                    expect(stored.claimsExpireAt).toEqual(old);
                }
                await expect(
                    adapter.deleteSessionLogsBefore("tenant-a", cutoff),
                ).resolves.toBe(1);
                expect(await logs.countBy({ sessionId: byId })).toBe(1);
                await expect(
                    adapter.deleteForTenant(
                        "tenant-a",
                        byId,
                        undefined,
                        KEEP_NONE,
                    ),
                ).resolves.toBe(false);
                await expect(
                    adapter.deleteSessionsCreatedBefore(
                        "tenant-a",
                        cutoff,
                        KEEP_NONE,
                    ),
                ).resolves.toBe(1);
                expect(await repository.existsBy({ id: free })).toBe(false);
                expect(await repository.existsBy({ id: byId })).toBe(true);
                expect(await repository.existsBy({ id: byReference })).toBe(
                    true,
                );
                // A hold of tenant-a's reference does not hold tenant-b's session.
                await expect(
                    adapter.deleteSessionsCreatedBefore(
                        "tenant-b",
                        cutoff,
                        KEEP_NONE,
                    ),
                ).resolves.toBe(1);

                const protection = await adapter.deletionProtectionFor(
                    "tenant-a",
                    [
                        { id: byId, reference: null, requestId: null },
                        {
                            id: byReference,
                            reference: "case-1",
                            requestId: null,
                        },
                        { id: free, reference: "case-2", requestId: null },
                    ],
                    KEEP_NONE,
                );
                expect(Object.fromEntries(protection)).toEqual({
                    [byId]: ["legal_hold"],
                    [byReference]: ["legal_hold"],
                    [free]: [],
                });
                const single = await adapter.deletionProtectionFor(
                    "tenant-a",
                    [{ id: byId, reference: null, requestId: null }],
                    KEEP_NONE,
                );
                expect(single.get(byId)).toEqual(["legal_hold"]);
                expect(
                    (
                        await getDataSource()
                            .getRepository(LegalHold)
                            .findOneByOrFail({
                                tenantId: "tenant-a",
                                sessionId: legacyId,
                            })
                    ).sessionId,
                ).toBe(legacyId);
            }

            it.each([
                ["exact", (id: string) => id],
                ["uppercase", (id: string) => id.toUpperCase()],
                ["braced", (id: string) => `{${id.toUpperCase()}}`],
                ["hyphenless", (id: string) => id.replaceAll("-", "")],
            ] as const)(
                "leaves sessions a legal hold names (%s), by ID or reference within the tenant, out of every retention step",
                checkRetentionProtection,
            );

            it("keeps issuance sessions with status entries only while issuance records are kept", async () => {
                const repository = getDataSource().getRepository(Session);
                const [presentation, withoutStatus] = [
                    randomUUID(),
                    randomUUID(),
                ];
                await repository.update(sessionId, {
                    createdAt: old,
                    credentialPayload: { credentialConfigurationIds: ["pid"] },
                });
                await repository.save([
                    {
                        id: presentation,
                        tenantId: "tenant-a",
                        requestId: "pid-request",
                        createdAt: old,
                    },
                    { id: withoutStatus, tenantId: "tenant-a", createdAt: old },
                ]);
                await statusEntry("tenant-a", sessionId);

                await expect(
                    adapter.deleteForTenant(
                        "tenant-a",
                        sessionId,
                        "issuance",
                        KEEP_RECORDS,
                    ),
                ).resolves.toBe(false);
                expect(
                    Object.fromEntries(
                        await adapter.deletionProtectionFor(
                            "tenant-a",
                            [
                                { id: sessionId, requestId: null },
                                { id: presentation, requestId: "pid-request" },
                                { id: withoutStatus, requestId: null },
                            ],
                            KEEP_RECORDS,
                        ),
                    ),
                ).toEqual({
                    [sessionId]: ["issuance_record"],
                    [presentation]: [],
                    [withoutStatus]: [],
                });
                await expect(
                    adapter.deleteSessionsCreatedBefore(
                        "tenant-a",
                        cutoff,
                        KEEP_RECORDS,
                    ),
                ).resolves.toBe(2);
                // The record is anonymized, its status entry stays.
                await expect(
                    adapter.removeClaimsOfSessionsCreatedBefore(
                        "tenant-a",
                        cutoff,
                    ),
                ).resolves.toBe(1);
                const record = await repository.findOneByOrFail({
                    id: sessionId,
                });
                expect(record.offer).toBeNull();
                expect(record.credentialPayload).toBeNull();
                expect(
                    await getDataSource()
                        .getRepository(StatusMapping)
                        .countBy({ sessionId }),
                ).toBe(1);

                await expect(
                    adapter.deleteForTenant(
                        "tenant-a",
                        sessionId,
                        undefined,
                        KEEP_NONE,
                    ),
                ).resolves.toBe(true);
            });

            it("removes evidence on its own, keeping claims", async () => {
                const repository = getDataSource().getRepository(Session);
                await repository.update(sessionId, { createdAt: old });
                await repository.save({
                    id: sessionId,
                    tenantId: "tenant-a",
                    credentials: [],
                });
                await expect(
                    adapter.removeEvidenceOfSessionsCreatedBefore(
                        "tenant-a",
                        cutoff,
                    ),
                ).resolves.toBe(1);
                const stored = await repository.findOneByOrFail({
                    id: sessionId,
                });
                expect(stored.credentials).toBeNull();
                expect(stored.offer).toEqual(offer);
                await expect(
                    adapter.removeEvidenceOfSessionsCreatedBefore(
                        "tenant-a",
                        cutoff,
                    ),
                ).resolves.toBe(0);
            });

            it("deletes old log entries of the tenant's sessions that no legal hold names", async () => {
                const db = getDataSource();
                const logs = db.getRepository(SessionLogEntry);
                const [held, otherTenant] = [randomUUID(), randomUUID()];
                await db.getRepository(Session).save([
                    { id: held, tenantId: "tenant-a" },
                    { id: otherTenant, tenantId: "tenant-b" },
                ]);
                await hold("tenant-a", { sessionId: held });
                for (const id of [sessionId, held, otherTenant])
                    await logs.save([
                        {
                            sessionId: id,
                            level: "info",
                            message: "old",
                            timestamp: old,
                        },
                        { sessionId: id, level: "info", message: "new" },
                    ]);
                await expect(
                    adapter.deleteSessionLogsBefore("tenant-a", cutoff),
                ).resolves.toBe(1);
                expect(
                    (await logs.find({ order: { message: "ASC" } }))
                        .map(
                            (entry) =>
                                `${entry.sessionId === sessionId ? "a" : entry.sessionId === held ? "held" : "b"}:${entry.message}`,
                        )
                        .sort(),
                ).toEqual(["a:new", "b:new", "b:old", "held:new", "held:old"]);
            });
        });

        it("counts tenant/status/type buckets using the existing null request-id distinction", async () => {
            const repository = getDataSource().getRepository(Session);
            await repository.save([
                {
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    requestId: "presentation",
                    status: SessionStatus.Active,
                },
                {
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    requestId: "",
                    status: SessionStatus.Active,
                },
                {
                    id: randomUUID(),
                    tenantId: "tenant-a",
                    requestId: "presentation",
                    status: SessionStatus.Completed,
                },
                {
                    id: randomUUID(),
                    tenantId: "tenant-b",
                    requestId: "presentation",
                    status: SessionStatus.Active,
                },
            ]);
            const counts = await adapter.countSessionsByStatus();
            // The session from beforeEach is an active issuance of tenant-a.
            expect(counts).toHaveLength(4);
            expect(counts).toEqual(
                expect.arrayContaining([
                    {
                        tenantId: "tenant-a",
                        kind: "issuance",
                        status: SessionStatus.Active,
                        count: 1,
                    },
                    {
                        tenantId: "tenant-a",
                        kind: "verification",
                        status: SessionStatus.Active,
                        count: 2,
                    },
                    {
                        tenantId: "tenant-a",
                        kind: "verification",
                        status: SessionStatus.Completed,
                        count: 1,
                    },
                    {
                        tenantId: "tenant-b",
                        kind: "verification",
                        status: SessionStatus.Active,
                        count: 1,
                    },
                ]),
            );
            await repository.createQueryBuilder().delete().execute();
            await expect(adapter.countSessionsByStatus()).resolves.toEqual([]);
        });

        it("maps current tenant retention settings to a plain maintenance view and reloads changes", async () => {
            const tenants = getDataSource().getRepository(TenantEntity);
            const policies = new TypeOrmSessionRetentionPolicies(tenants);
            const initial = await policies.listForMaintenance();
            expect(initial).toEqual(
                expect.arrayContaining([
                    {
                        tenantId: "tenant-a",
                        ttlSeconds: undefined,
                        cleanupMode: undefined,
                    },
                ]),
            );
            expect(initial[0]).not.toBeInstanceOf(TenantEntity);
            await tenants.update("tenant-a", {
                sessionConfig: {
                    ttlSeconds: 120,
                    cleanupMode: SessionCleanupMode.Anonymize,
                },
            });
            expect(await policies.listForMaintenance()).toEqual(
                expect.arrayContaining([
                    {
                        tenantId: "tenant-a",
                        ttlSeconds: 120,
                        cleanupMode: SessionCleanupMode.Anonymize,
                    },
                ]),
            );
        });

        it.each(Object.values(SessionStatus))(
            "persists %s and applies terminal key cleanup without changing other fields",
            async (status) => {
                const repository = getDataSource().getRepository(Session);
                const key = { kty: "oct", k: "test-key-material" };
                await repository.update(sessionId, {
                    responseEncryptionPrivateJwk: key,
                    requestId: "presentation",
                    errorReason: "existing reason",
                });
                await adapter.changeState(
                    "tenant-a",
                    sessionId,
                    stateUpdate(status),
                );
                const stored = await repository.findOneByOrFail({
                    id: sessionId,
                });
                const terminal = [
                    SessionStatus.Completed,
                    SessionStatus.Failed,
                    SessionStatus.Expired,
                    SessionStatus.Cancelled,
                ].includes(status);
                expect(stored.status).toBe(status);
                expect(stored.responseEncryptionPrivateJwk).toEqual(
                    terminal ? null : key,
                );
                expect(stored.offer).toEqual(offer);
                expect(stored.errorReason).toBe("existing reason");
                const raw = await repository
                    .createQueryBuilder("s")
                    .select("s.responseEncryptionPrivateJwk", "key")
                    .where("s.id = :id", { id: sessionId })
                    .getRawOne();
                if (terminal) expect(raw.key).toBeNull();
                else expect(raw.key).not.toContain("test-key-material");
            },
        );

        it("does not update another tenant's session state or key", async () => {
            const repository = getDataSource().getRepository(Session);
            const key = { kty: "oct", k: "test-key-material" };
            await repository.update(sessionId, {
                responseEncryptionPrivateJwk: key,
            });
            await adapter.changeState(
                "tenant-b",
                sessionId,
                stateUpdate(SessionStatus.Failed),
            );
            expect(
                await repository.findOneByOrFail({ id: sessionId }),
            ).toMatchObject({
                status: SessionStatus.Active,
                responseEncryptionPrivateJwk: key,
            });
        });

        it("changes the state only from an expected status, within the tenant scope", async () => {
            const repository = getDataSource().getRepository(Session);
            const key = { kty: "oct", k: "test-key-material" };
            await repository.update(sessionId, {
                responseEncryptionPrivateJwk: key,
            });
            await expect(
                adapter.changeStateFrom(
                    "tenant-b",
                    sessionId,
                    [SessionStatus.Active],
                    stateUpdate(SessionStatus.Fetched),
                ),
            ).resolves.toBe(false);
            await expect(
                adapter.changeStateFrom(
                    "tenant-a",
                    sessionId,
                    [SessionStatus.Fetched],
                    stateUpdate(SessionStatus.Expired),
                ),
            ).resolves.toBe(false);
            await expect(
                adapter.changeStateFrom(
                    "tenant-a",
                    sessionId,
                    [],
                    stateUpdate(SessionStatus.Expired),
                ),
            ).resolves.toBe(false);
            const results = await Promise.all(
                Array.from({ length: 4 }, () =>
                    adapter.changeStateFrom(
                        "tenant-a",
                        sessionId,
                        [SessionStatus.Active],
                        stateUpdate(SessionStatus.Fetched),
                    ),
                ),
            );
            expect(results.filter(Boolean)).toHaveLength(1);
            await expect(
                adapter.changeStateFrom(
                    "tenant-a",
                    sessionId,
                    [SessionStatus.Active, SessionStatus.Fetched],
                    stateUpdate(SessionStatus.Expired),
                ),
            ).resolves.toBe(true);
            expect(
                await repository.findOneByOrFail({ id: sessionId }),
            ).toMatchObject({
                status: SessionStatus.Expired,
                responseEncryptionPrivateJwk: null,
            });
        });

        it("writes result fields only together with a compare-and-set that matched", async () => {
            const repository = getDataSource().getRepository(Session);
            await repository.update(sessionId, {
                status: SessionStatus.Completed,
                outcome: { result: "success", source: "wallet" },
            });
            await expect(
                adapter.changeStateFrom(
                    "tenant-a",
                    sessionId,
                    [SessionStatus.Fetched],
                    {
                        ...stateUpdate(SessionStatus.Failed),
                        outcome: { result: "failed", source: "wallet" },
                        failureCode: "credential_deleted",
                    },
                ),
            ).resolves.toBe(false);
            expect(
                await repository.findOneByOrFail({ id: sessionId }),
            ).toMatchObject({
                status: SessionStatus.Completed,
                outcome: { result: "success", source: "wallet" },
                failureCode: null,
            });
            await repository.update(sessionId, {
                status: SessionStatus.Fetched,
            });
            await expect(
                adapter.changeStateFrom(
                    "tenant-a",
                    sessionId,
                    [SessionStatus.Fetched],
                    {
                        ...stateUpdate(SessionStatus.Failed),
                        outcome: { result: "failed", source: "wallet" },
                        failureCode: "credential_deleted",
                    },
                ),
            ).resolves.toBe(true);
            expect(
                await repository.findOneByOrFail({ id: sessionId }),
            ).toMatchObject({
                status: SessionStatus.Failed,
                outcome: { result: "failed", source: "wallet" },
                failureCode: "credential_deleted",
            });
        });

        it("retains the existing no-op update behavior for a missing session", async () => {
            await expect(
                adapter.changeState(
                    "tenant-a",
                    randomUUID(),
                    stateUpdate(SessionStatus.Expired),
                ),
            ).resolves.toBeUndefined();
        });

        it("maps encrypted persistence to a plain offer view without eager tenant data", async () => {
            const view = await adapter.findCredentialOffer(
                "tenant-a",
                walletNonce,
            );
            expect(view).toEqual({
                id: sessionId,
                offer,
                status: SessionStatus.Active,
            });
            expect(view).not.toBeInstanceOf(Session);
            const expiresAt = new Date("2030-01-01T00:00:00.000Z");
            await adapter.updateForTenant("tenant-a", sessionId, {
                status: SessionStatus.Fetched,
                expiresAt,
            });
            await expect(
                adapter.findCredentialOffer("tenant-a", walletNonce),
            ).resolves.toEqual({
                id: sessionId,
                offer,
                status: SessionStatus.Fetched,
                expiresAt,
            });
            const raw = await getDataSource()
                .getRepository(Session)
                .createQueryBuilder("s")
                .select("s.offer", "offer")
                .where("s.id = :id", { id: sessionId })
                .getRawOne();
            expect(raw.offer).not.toContain("credential_issuer");
        });

        it("cannot read or consume another tenant's offer", async () => {
            await expect(
                adapter.findCredentialOffer("tenant-b", walletNonce),
            ).resolves.toBeNull();
            await expect(
                adapter.consumeCredentialOffer("tenant-b", sessionId),
            ).resolves.toBe(false);
            await expect(
                adapter.findCredentialOffer("tenant-a", walletNonce),
            ).resolves.toEqual({
                id: sessionId,
                offer,
                status: SessionStatus.Active,
            });
        });

        it("never finds an offer by its session ID", async () => {
            await expect(
                adapter.findCredentialOffer("tenant-a", sessionId),
            ).resolves.toBeNull();
        });

        it("distinguishes a missing session from a session without an offer", async () => {
            await expect(
                adapter.findCredentialOffer("tenant-a", randomUUID()),
            ).resolves.toBeNull();
            await expect(
                adapter.consumeCredentialOffer("tenant-a", randomUUID()),
            ).resolves.toBe(false);
            await getDataSource()
                .getRepository(Session)
                .update(sessionId, { offer: null });
            await expect(
                adapter.findCredentialOffer("tenant-a", walletNonce),
            ).resolves.toEqual({
                id: sessionId,
                offer: null,
                status: SessionStatus.Active,
            });
            await expect(
                adapter.consumeCredentialOffer("tenant-a", sessionId),
            ).resolves.toBe(false);
        });

        it("allows exactly one concurrent consumer and preserves the first timestamp on retries", async () => {
            const results = await Promise.all(
                Array.from({ length: 8 }, () =>
                    adapter.consumeCredentialOffer("tenant-a", sessionId),
                ),
            );
            expect(results.filter(Boolean)).toHaveLength(1);
            const stored = await getDataSource()
                .getRepository(Session)
                .findOneByOrFail({ id: sessionId });
            expect(stored.offer).toBeNull();
            expect(stored.consumedAt).toBeInstanceOf(Date);
            expect(stored.consumed).toBe(false);
            await expect(
                adapter.consumeCredentialOffer("tenant-a", sessionId),
            ).resolves.toBe(false);
            expect(
                (
                    await getDataSource()
                        .getRepository(Session)
                        .findOneByOrFail({ id: sessionId })
                ).consumedAt,
            ).toEqual(stored.consumedAt);
        });

        it("does not overwrite a consumption timestamp set by another part of the flow", async () => {
            const consumedAt = new Date("2026-01-01T12:00:00.000Z");
            await getDataSource()
                .getRepository(Session)
                .update(sessionId, { consumedAt, consumed: true });
            await expect(
                adapter.consumeCredentialOffer("tenant-a", sessionId),
            ).resolves.toBe(true);
            const stored = await getDataSource()
                .getRepository(Session)
                .findOneByOrFail({ id: sessionId });
            expect(stored.consumedAt).toEqual(consumedAt);
            expect(stored.consumed).toBe(true);
        });
    });
}
