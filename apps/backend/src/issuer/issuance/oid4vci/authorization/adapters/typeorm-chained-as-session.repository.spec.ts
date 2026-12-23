import { randomUUID } from "node:crypto";
import { DataSource, type Repository } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initializeTestEncryption } from "../../../../../../test/persistence/test-encryption.js";
import { ChainedAsSessionStatus } from "../domain/chained-as-session.js";
import { ChainedAsSessionEntity } from "../shared/entities/chained-as-session.entity.js";
import { TypeOrmChainedAsSessionRepository } from "./typeorm-chained-as-session.repository.js";

describe("TypeOrmChainedAsSessionRepository", () => {
    it("looks up the sessions with a token of the tenant's issuance session", async () => {
        const find = vi.fn().mockResolvedValue([]);
        const repository = new TypeOrmChainedAsSessionRepository({
            find,
        } as unknown as Repository<ChainedAsSessionEntity>);

        await repository.findTokenIssued("tenant-1", "issuer-state");

        expect(find).toHaveBeenCalledWith({
            where: {
                tenantId: "tenant-1",
                issuerState: "issuer-state",
                status: ChainedAsSessionStatus.TOKEN_ISSUED,
            },
        });
    });
});

describe("SQLite chained AS session cleanup", () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const now = new Date();
    let db: DataSource;

    beforeAll(async () => {
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [ChainedAsSessionEntity],
            synchronize: true,
        }).initialize();
    });

    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
    });

    async function store(
        id: string,
        values: Partial<ChainedAsSessionEntity>,
    ): Promise<void> {
        await db.getRepository(ChainedAsSessionEntity).save({
            id: randomUUID(),
            tenantId: "tenant-1",
            status: ChainedAsSessionStatus.TOKEN_ISSUED,
            issuerState: id,
            clientId: "wallet",
            redirectUri: "https://wallet.example/cb",
            expiresAt: new Date(now.getTime() + 60_000),
            ...values,
        });
    }

    it("deletes expired sessions unless they hold a valid refresh token", async () => {
        const past = new Date(now.getTime() - 60_000);
        await store("active", {});
        await store("expired", { expiresAt: past });
        await store("expired-refresh", {
            expiresAt: past,
            refreshToken: "r1",
            refreshTokenExpiresAt: past,
        });
        await store("valid-refresh", {
            expiresAt: past,
            refreshToken: "r2",
            refreshTokenExpiresAt: new Date(now.getTime() + DAY_MS),
        });
        await store("legacy-refresh", {
            expiresAt: past,
            refreshToken: "r3",
            createdAt: new Date(now.getTime() - DAY_MS),
        });
        await store("old-legacy-refresh", {
            expiresAt: past,
            refreshToken: "r4",
            createdAt: new Date(now.getTime() - 31 * DAY_MS),
        });
        const repository = new TypeOrmChainedAsSessionRepository(
            db.getRepository(ChainedAsSessionEntity),
        );

        await expect(repository.deleteExpired(now)).resolves.toBe(3);
        const remaining = await db
            .getRepository(ChainedAsSessionEntity)
            .find({ order: { issuerState: "ASC" } });
        expect(remaining.map((session) => session.issuerState)).toEqual([
            "active",
            "legacy-refresh",
            "valid-refresh",
        ]);
        await expect(repository.deleteExpired(now)).resolves.toBe(0);
    });
});

describe("SQLite chained AS refresh token revocation", () => {
    let db: DataSource;

    beforeAll(async () => {
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [ChainedAsSessionEntity],
            synchronize: true,
        }).initialize();
    });

    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
    });

    it("drops the refresh token of the tenant's session only", async () => {
        const id = randomUUID();
        await db.getRepository(ChainedAsSessionEntity).save({
            id,
            tenantId: "tenant-1",
            status: ChainedAsSessionStatus.TOKEN_ISSUED,
            issuerState: "issuance-1",
            clientId: "wallet",
            redirectUri: "https://wallet.example/cb",
            expiresAt: new Date(Date.now() + 60_000),
            refreshToken: "hash",
            refreshTokenExpiresAt: new Date(Date.now() + 60_000),
        });
        const repository = new TypeOrmChainedAsSessionRepository(
            db.getRepository(ChainedAsSessionEntity),
        );

        await expect(
            repository.revokeRefreshToken("tenant-2", id),
        ).resolves.toBe(false);
        await expect(
            repository.revokeRefreshToken("tenant-1", "not-a-uuid"),
        ).resolves.toBe(false);
        await expect(
            repository.revokeRefreshToken("tenant-1", id),
        ).resolves.toBe(true);
        await expect(
            repository.findByRefreshToken("tenant-1", "hash"),
        ).resolves.toBeNull();
        const stored = await db
            .getRepository(ChainedAsSessionEntity)
            .findOneByOrFail({ id });
        expect(stored.refreshTokenExpiresAt).toBeNull();
        // Repeating it changes nothing.
        await expect(
            repository.revokeRefreshToken("tenant-1", id),
        ).resolves.toBe(false);
    });

    it("ends a session only while it has the status it was read with, within the tenant", async () => {
        const id = randomUUID();
        const sessions = db.getRepository(ChainedAsSessionEntity);
        await sessions.save({
            id,
            tenantId: "tenant-1",
            status: ChainedAsSessionStatus.TOKEN_ISSUED,
            issuerState: "issuance-2",
            clientId: "wallet",
            redirectUri: "https://wallet.example/cb",
            expiresAt: new Date(Date.now() + 60_000),
        });
        const repository = new TypeOrmChainedAsSessionRepository(sessions);
        const status = async () =>
            (await sessions.findOneByOrFail({ id })).status;

        // A step that read it while the login was under way lost the race.
        await expect(
            repository.expireIfStatus(
                "tenant-1",
                id,
                ChainedAsSessionStatus.PENDING_UPSTREAM_CALLBACK,
            ),
        ).resolves.toBe(false);
        await expect(
            repository.expireIfStatus(
                "tenant-2",
                id,
                ChainedAsSessionStatus.TOKEN_ISSUED,
            ),
        ).resolves.toBe(false);
        expect(await status()).toBe(ChainedAsSessionStatus.TOKEN_ISSUED);

        await expect(
            repository.expireIfStatus(
                "tenant-1",
                id,
                ChainedAsSessionStatus.TOKEN_ISSUED,
            ),
        ).resolves.toBe(true);
        expect(await status()).toBe(ChainedAsSessionStatus.EXPIRED);
    });
});

describe("SQLite chained AS refresh token rotation", () => {
    let db: DataSource;
    let repository: TypeOrmChainedAsSessionRepository;

    beforeAll(async () => {
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [ChainedAsSessionEntity],
            synchronize: true,
        }).initialize();
        repository = new TypeOrmChainedAsSessionRepository(
            db.getRepository(ChainedAsSessionEntity),
        );
    });

    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
    });

    async function store(refreshToken: string) {
        const id = randomUUID();
        await db.getRepository(ChainedAsSessionEntity).save({
            id,
            tenantId: "tenant-1",
            status: ChainedAsSessionStatus.TOKEN_ISSUED,
            issuerState: "issuance-1",
            clientId: "wallet",
            redirectUri: "https://wallet.example/cb",
            accessTokenJti: "jti-1",
            expiresAt: new Date(Date.now() + 60_000),
            refreshToken,
            refreshTokenExpiresAt: new Date(Date.now() + 60_000),
        });
        return repository.findByRefreshToken("tenant-1", refreshToken);
    }

    it("stores the refreshed session while it holds the redeemed token", async () => {
        const session = (await store("old"))!;
        const expiresAt = new Date(Date.now() + 120_000);
        const refreshTokenExpiresAt = new Date(Date.now() + 90_000);
        Object.assign(session, {
            status: ChainedAsSessionStatus.EXPIRED,
            refreshTokenExpiresAt,
            refreshToken: "new",
            issuerState: "issuance-2",
            accessTokenJti: "jti-2",
            dpopJkt: "thumbprint",
            expiresAt,
        });

        await expect(
            repository.rotateRefreshToken(session, "old"),
        ).resolves.toBe(true);
        const stored = await db
            .getRepository(ChainedAsSessionEntity)
            .findOneByOrFail({ id: session.id });
        expect(stored).toMatchObject({
            status: ChainedAsSessionStatus.EXPIRED,
            refreshTokenExpiresAt,
            refreshToken: "new",
            issuerState: "issuance-2",
            accessTokenJti: "jti-2",
            dpopJkt: "thumbprint",
            expiresAt,
        });
        // The redeemed token cannot be redeemed again.
        await expect(
            repository.rotateRefreshToken(session, "old"),
        ).resolves.toBe(false);
    });

    it("clears the upstream claims only when the refresh dropped them", async () => {
        await initializeTestEncryption();
        const claims = { sub: "user" };
        const stored = () =>
            db
                .getRepository(ChainedAsSessionEntity)
                .findOneByOrFail({ id: session.id });
        const { id } = (await store("with-claims"))!;
        await db.getRepository(ChainedAsSessionEntity).update(id, {
            upstreamIdTokenClaims: claims,
            upstreamAccessTokenClaims: claims,
        });
        const session = (await repository.findByRefreshToken(
            "tenant-1",
            "with-claims",
        ))!;

        // A changed value other than null is never written.
        session.upstreamIdTokenClaims = { sub: "other" };
        session.refreshToken = "kept-claims";
        await expect(
            repository.rotateRefreshToken(session, "with-claims"),
        ).resolves.toBe(true);
        await expect(stored()).resolves.toMatchObject({
            upstreamIdTokenClaims: claims,
            upstreamAccessTokenClaims: claims,
        });

        session.upstreamIdTokenClaims = null;
        session.upstreamAccessTokenClaims = null;
        session.refreshToken = "dropped-claims";
        await expect(
            repository.rotateRefreshToken(session, "kept-claims"),
        ).resolves.toBe(true);
        await expect(stored()).resolves.toMatchObject({
            upstreamIdTokenClaims: null,
            upstreamAccessTokenClaims: null,
        });
    });

    it("stores nothing once the refresh token was revoked", async () => {
        const session = (await store("revoked"))!;
        await repository.revokeRefreshToken("tenant-1", session.id);
        session.refreshToken = "new";
        session.accessTokenJti = "jti-2";

        await expect(
            repository.rotateRefreshToken(session, "revoked"),
        ).resolves.toBe(false);
        const stored = await db
            .getRepository(ChainedAsSessionEntity)
            .findOneByOrFail({ id: session.id });
        expect(stored.refreshToken).toBeNull();
        expect(stored.accessTokenJti).toBe("jti-1");
    });

    it("stores nothing for another tenant's session", async () => {
        const session = (await store("tenant-token"))!;
        session.tenantId = "tenant-2";
        session.refreshToken = "new";

        await expect(
            repository.rotateRefreshToken(session, "tenant-token"),
        ).resolves.toBe(false);
        await expect(
            repository.findByRefreshToken("tenant-1", "tenant-token"),
        ).resolves.not.toBeNull();
    });
});
