import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import request from "supertest";
import type { Repository } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { KeyChainEntity } from "../../src/crypto/key/entities/key-chain.entity.js";
import { KeyChainService } from "../../src/crypto/key/key-chain.service.js";
import { KeyRotationService } from "../../src/crypto/key/key-rotation.service.js";
import { CredentialConfig } from "../../src/issuer/configuration/credentials/entities/credential.entity.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { getToken } from "../utils.js";

const DAY = 24 * 60 * 60;

/**
 * A signing certificate has to outlive what its key signed: replaced keys
 * stay published until their certificate expires, and a key chain rotates
 * before its interval once its certificate can no longer cover the longest
 * credential lifetime.
 */
describe("Key Chain — retired keys and rotation for credential lifetimes (e2e)", () => {
    let app: INestApplication;
    let authToken: string;
    let keyChains: Repository<KeyChainEntity>;

    const api = () => request(app.getHttpServer());

    async function createKeyChain(body: Record<string, unknown>) {
        const response = await api()
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({ usageType: "attestation", kmsProvider: "db", ...body })
            .expect(201);
        return response.body.id as string;
    }

    const rotate = (id: string) =>
        api()
            .post(`/key-chain/${id}/rotate`)
            .set("Authorization", `Bearer ${authToken}`)
            .expect(204);

    async function activeKey(id: string) {
        const response = await api()
            .get(`/key-chain/${id}`)
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        return response.body.activePublicKey as { x: string };
    }

    beforeAll(async () => {
        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        await app.init();

        const configService = app.get(ConfigService);
        authToken = await getToken(
            app,
            configService.getOrThrow<string>("AUTH_CLIENT_ID"),
            configService.getOrThrow<string>("AUTH_CLIENT_SECRET"),
        );
        keyChains = app.get(getRepositoryToken(KeyChainEntity));
    });

    afterAll(async () => {
        await app?.close();
    });

    test("keeps every replaced key published after two rotations, as public keys only", async () => {
        const id = await createKeyChain({ type: KeyChainType.Standalone });
        const first = await activeKey(id);
        await rotate(id);
        const second = await activeKey(id);
        await rotate(id);
        const third = await activeKey(id);

        const { tenantId, retiredKeys } = await keyChains.findOneByOrFail({
            id,
        });
        const published = await app
            .get(KeyChainService)
            .getPublicKeys(tenantId, id);

        expect(published.map((key) => key.x)).toEqual([
            third.x,
            first.x,
            second.x,
        ]);
        expect(new Set(published.map((key) => key.kid)).size).toBe(3);
        expect(published.every((key) => !("d" in key))).toBe(true);
        // Stored as public key and certificate, each until its own
        // certificate expires.
        expect(retiredKeys).toHaveLength(2);
        for (const retired of retiredKeys!) {
            expect(retired.publicJwk).not.toHaveProperty("d");
            expect(retired.certificate).toContain("BEGIN CERTIFICATE");
            expect(new Date(retired.expiresAt).getTime()).toBeGreaterThan(
                Date.now() + 300 * DAY * 1000,
            );
        }
    });

    test("rotates before the interval once the certificate cannot cover the longest credential lifetime", async () => {
        const id = await createKeyChain({
            type: KeyChainType.InternalChain,
            rotationPolicy: {
                enabled: true,
                intervalDays: 90,
                certValidityDays: 10,
            },
        });
        const { tenantId } = await keyChains.findOneByOrFail({ id });
        const rotation = app.get(KeyRotationService);

        // Nothing signs with the key chain yet: the interval has not passed.
        await rotation.checkForRotation();
        const before = await activeKey(id);

        // A credential configuration valid for 20 days signs with it, and a
        // new certificate would cover that.
        await app
            .get<Repository<CredentialConfig>>(
                getRepositoryToken(CredentialConfig),
            )
            .insert({
                id: "covered-by-rotation",
                tenantId,
                config: {},
                fields: [],
                keyChainId: id,
                lifeTime: 20 * DAY,
            } as never);
        await keyChains.update({ tenantId, id }, { certValidityDays: 60 });

        await rotation.checkForRotation();

        const after = await activeKey(id);
        expect(after.x).not.toBe(before.x);
        const row = await keyChains.findOneByOrFail({ tenantId, id });
        expect(row.retiredKeys).toHaveLength(1);

        // The new certificate covers the lifetime: no further rotation.
        await rotation.checkForRotation();
        expect((await activeKey(id)).x).toBe(after.x);
    });

    describe("withdrawing a key that must no longer be trusted", () => {
        const keyChain = async (id: string) =>
            (
                await api()
                    .get(`/key-chain/${id}`)
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200)
            ).body;

        async function published(id: string) {
            const { tenantId } = await keyChains.findOneByOrFail({ id });
            return (
                await app.get(KeyChainService).getPublicKeys(tenantId, id)
            ).map((key) => key.kid);
        }

        test("a rotation with withdrawReplacedKey stops publishing the replaced key at once", async () => {
            const id = await createKeyChain({ type: KeyChainType.Standalone });
            await rotate(id);
            const [, earlier] = await published(id);
            const replaced = (await keyChain(id)).activePublicKey.kid;

            await api()
                .post(`/key-chain/${id}/rotate?withdrawReplacedKey=true`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(204);

            const after = await keyChain(id);
            // The key retired earlier stays; the withdrawn one is gone and
            // is not kept as previous key either.
            expect(await published(id)).toEqual([
                after.activePublicKey.kid,
                earlier,
            ]);
            expect(await published(id)).not.toContain(replaced);
            expect(after.previousPublicKey).toBeUndefined();
            expect(
                after.retiredKeys.map((key: { kid: string }) => key.kid),
            ).toEqual([earlier]);
            const row = await keyChains.findOneByOrFail({ id });
            expect(row.previousJwk).toBeNull();
        });

        test("lists the retired keys and withdraws one of them, also the previous key", async () => {
            const id = await createKeyChain({ type: KeyChainType.Standalone });
            await rotate(id);
            await rotate(id);
            const before = await keyChain(id);
            const [first, second] = before.retiredKeys as Array<{
                kid: string;
                publicKey: Record<string, unknown>;
                expiresAt: string;
            }>;
            expect(before.retiredKeys).toHaveLength(2);
            expect(first.publicKey).not.toHaveProperty("d");
            expect(new Date(first.expiresAt).getTime()).toBeGreaterThan(
                Date.now(),
            );
            expect(before.previousPublicKey.kid).toBe(second.kid);

            await api()
                .delete(`/key-chain/${id}/retired-keys/${second.kid}`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(204);

            const after = await keyChain(id);
            expect(await published(id)).toEqual([
                after.activePublicKey.kid,
                first.kid,
            ]);
            // It was the previous key: that slot is cleared too, or it would
            // be published again.
            expect(after.previousPublicKey).toBeUndefined();
            expect(after.retiredKeys).toHaveLength(1);

            await api()
                .delete(`/key-chain/${id}/retired-keys/${second.kid}`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(404);
        });

        test("withdrawing an older retired key leaves the previous key as it is", async () => {
            const id = await createKeyChain({ type: KeyChainType.Standalone });
            await rotate(id);
            await rotate(id);
            const [first, second] = (await keyChain(id)).retiredKeys as Array<{
                kid: string;
                expiresAt: string;
            }>;

            await api()
                .delete(`/key-chain/${id}/retired-keys/${first.kid}`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(204);

            const after = await keyChain(id);
            expect(after.previousPublicKey.kid).toBe(second.kid);
            expect(after.previousKeyExpiry).toBe(second.expiresAt);
            expect(
                after.retiredKeys.map((key: { kid: string }) => key.kid),
            ).toEqual([second.kid]);

            await api()
                .delete(`/key-chain/does-not-exist/retired-keys/${second.kid}`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(404);
        });

        test("refuses a withdrawReplacedKey value that is not a boolean", async () => {
            const id = await createKeyChain({ type: KeyChainType.Standalone });
            const before = (await keyChain(id)).activePublicKey.kid;

            await api()
                .post(`/key-chain/${id}/rotate?withdrawReplacedKey=maybe`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(400);

            expect((await keyChain(id)).activePublicKey.kid).toBe(before);
        });
    });
});
