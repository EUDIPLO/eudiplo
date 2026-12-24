import { rmSync } from "node:fs";
import {
    CreateBucketCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectLockConfigurationCommand,
    S3Client,
} from "@aws-sdk/client-s3";
import {
    type EventCheckpoint,
    verifyEventCheckpoint,
    verifyEventExportWithCheckpoints,
} from "@eudiplo/config-format/event-checkpoint.js";
import {
    computeEventHash,
    verifyEventExport,
} from "@eudiplo/config-format/event-register.js";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { decodeProtectedHeader } from "jose";
import request from "supertest";
import { App } from "supertest/types";
import {
    GenericContainer,
    type StartedTestContainer,
    Wait,
} from "testcontainers";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { CheckpointJob } from "../../src/event-register/adapters/checkpoint.job.js";
import { RegisterEventEntity } from "../../src/event-register/entities/register-event.entity.js";
import { EventRegisterService } from "../../src/event-register/event-register.service.js";
import { describeWithContainers } from "../container-runtime.js";

const BUCKET = "checkpoints";
const ACCESS_KEY = "rustfs-test-admin";
const SECRET_KEY = "rustfs-test-secret-key";
const S3_PORT = 9000;

describeWithContainers("Event register checkpoints in S3 (RustFS)", () => {
    let container: StartedTestContainer;
    let s3: S3Client;
    let app: INestApplication<App>;
    let authToken: string;
    let environment: Record<string, string>;
    /** The first three events and their checkpoint, before any test. */
    let intact: { lines: string[]; key: string; jws: string; kid: string };

    beforeAll(async () => {
        container = await new GenericContainer("rustfs/rustfs:1.0.0")
            .withExposedPorts(S3_PORT)
            .withEnvironment({
                RUSTFS_ACCESS_KEY: ACCESS_KEY,
                RUSTFS_SECRET_KEY: SECRET_KEY,
            })
            .withCommand(["/data"])
            .withWaitStrategy(Wait.forHttp("/health/ready", S3_PORT))
            .start();
        const endpoint = `http://${container.getHost()}:${container.getMappedPort(S3_PORT)}`;
        s3 = new S3Client({
            endpoint,
            region: "us-east-1",
            forcePathStyle: true,
            credentials: {
                accessKeyId: ACCESS_KEY,
                secretAccessKey: SECRET_KEY,
            },
        });
        // The documented setup: versioned, Object Lock with a default retention.
        await s3.send(
            new CreateBucketCommand({
                Bucket: BUCKET,
                ObjectLockEnabledForBucket: true,
            }),
        );
        await s3.send(
            new PutObjectLockConfigurationCommand({
                Bucket: BUCKET,
                ObjectLockConfiguration: {
                    ObjectLockEnabled: "Enabled",
                    Rule: {
                        DefaultRetention: { Mode: "COMPLIANCE", Days: 1 },
                    },
                },
            }),
        );

        environment = {
            EVENT_CHECKPOINT_S3_BUCKET: BUCKET,
            EVENT_CHECKPOINT_S3_REGION: "us-east-1",
            EVENT_CHECKPOINT_S3_ENDPOINT: endpoint,
            EVENT_CHECKPOINT_S3_FORCE_PATH_STYLE: "true",
            EVENT_CHECKPOINT_S3_ACCESS_KEY_ID: ACCESS_KEY,
            EVENT_CHECKPOINT_S3_SECRET_ACCESS_KEY: SECRET_KEY,
        };
        Object.assign(process.env, environment);
        rmSync("../../tmp/service.db", { force: true });
        // Imported now: the modules read the environment when they are loaded.
        const { AppModule } = await import("../../src/app.module.js");
        const { getToken } = await import("../utils.js");
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        const config = app.get(ConfigService);
        config.set("CONFIG_IMPORT_MODE", "disabled");
        await app.init();
        authToken = await getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "root",
            [Role.AuditRead],
        );

        await append(3);
        const [key, jws] = await checkpointAt(3);
        intact = {
            lines: await exportLines(),
            key,
            jws,
            kid: decodeProtectedHeader(jws).kid!,
        };
    }, 180_000);

    afterAll(async () => {
        await app?.close();
        for (const name of Object.keys(environment ?? {}))
            delete process.env[name];
        s3?.destroy();
        await container?.stop();
    });

    const append = (count: number) =>
        Promise.all(
            Array.from({ length: count }, (_, i) =>
                app.get(EventRegisterService).append({
                    tenantId: "root",
                    sessionId: "s1",
                    type: "offer.created",
                    details: { i },
                }),
            ),
        );

    async function objects(): Promise<Map<string, string>> {
        const { Contents = [] } = await s3.send(
            new ListObjectsV2Command({ Bucket: BUCKET }),
        );
        const result = new Map<string, string>();
        for (const { Key } of Contents) {
            const { Body } = await s3.send(
                new GetObjectCommand({ Bucket: BUCKET, Key }),
            );
            result.set(Key!, await Body!.transformToString());
        }
        return result;
    }

    /**
     * Publishes until the checkpoint of `sequence` is stored: a run that is
     * still going, such as the one at startup, makes `publish` return at once.
     */
    const checkpointAt = (sequence: number) =>
        vi.waitFor(
            async () => {
                await app.get(CheckpointJob).publish();
                const prefix = `event-checkpoints/root/${String(sequence).padStart(16, "0")}-`;
                const found = [...(await objects())].find(([key]) =>
                    key.startsWith(prefix),
                );
                if (!found) throw new Error(`No checkpoint of ${sequence}`);
                return found;
            },
            { timeout: 10_000, interval: 250 },
        );

    async function checkpoints(): Promise<EventCheckpoint[]> {
        const stored = [...(await objects()).values()];
        return Promise.all(
            stored.map((jws) => verifyEventCheckpoint(jws, [intact.kid])),
        );
    }

    async function exportLines(): Promise<string[]> {
        const response = await request(app.getHttpServer())
            .get("/events/export")
            .set("Authorization", `Bearer ${authToken}`)
            .buffer(true)
            .parse((res, done) => {
                let text = "";
                res.on("data", (chunk) => (text += chunk));
                res.on("end", () => done(null, text));
            })
            .expect(200);
        return (response.body as string).trim().split("\n");
    }

    test("stores the signed head under the bucket's retention", async () => {
        const { lines, key, jws, kid } = intact;
        const { headHash } = JSON.parse(lines[0]);
        expect(key).toBe(
            `event-checkpoints/root/0000000000000003-${headHash}.jwt`,
        );
        const head = await s3.send(
            new HeadObjectCommand({ Bucket: BUCKET, Key: key }),
        );
        expect(head.ContentType).toBe("application/jose");
        expect(head.ObjectLockMode).toBe("COMPLIANCE");
        await expect(
            s3.send(
                new DeleteObjectCommand({
                    Bucket: BUCKET,
                    Key: key,
                    VersionId: head.VersionId,
                }),
            ),
        ).rejects.toThrow();

        const result = await verifyEventExportWithCheckpoints(lines, [
            await verifyEventCheckpoint(jws, [kid]),
        ]);
        expect(result.valid).toBe(true);
        expect(result.checkpoints?.lastMatched?.sequence).toBe(3);
    });

    test("shows a register rewritten in the database with all its hashes", async () => {
        const repository = app
            .get(DataSource)
            .getRepository(RegisterEventEntity);
        const events = await repository.find({
            where: { tenantId: "root" },
            order: { sequence: "ASC" },
        });
        let { prevHash } = events[0];
        for (const event of events) {
            event.prevHash = prevHash;
            if (event.sequence === 2) event.details = { i: "forged" };
            event.hash = await computeEventHash(event);
            prevHash = event.hash;
        }
        await repository.save(events);
        await append(1);
        await checkpointAt(4);

        const lines = await exportLines();
        // The chain is consistent again, and its new head has a checkpoint.
        expect((await verifyEventExport(lines)).valid).toBe(true);
        const result = await verifyEventExportWithCheckpoints(
            lines,
            await checkpoints(),
        );
        expect(result.valid).toBe(false);
        expect(result.checkpoints?.lastMatched?.sequence).toBe(4);
        expect(result.checkpoints?.problems).toContainEqual(
            expect.objectContaining({ sequence: 3, problem: "hash_mismatch" }),
        );
    });
});
