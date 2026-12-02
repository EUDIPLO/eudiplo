import {
    CreateBucketCommand,
    GetObjectCommand,
    S3Client,
} from "@aws-sdk/client-s3";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { decodeJwt } from "jose";
import request from "supertest";
import { App } from "supertest/types";
import {
    GenericContainer,
    type StartedTestContainer,
    Wait,
} from "testcontainers";
import { afterAll, beforeAll, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { AppModule } from "../../src/app.module.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { describeWithContainers } from "../container-runtime.js";
import { getToken, readConfig } from "../utils.js";

const BUCKET = "status";
const ACCESS_KEY = "rustfs-test-admin";
const SECRET_KEY = "rustfs-test-secret-key";
const S3_PORT = 9000;
const PUBLIC_BASE_URL = "https://status.example";

/** Polls until `check` returns a value, for work the backend does in the background. */
async function eventually<T>(
    check: () => Promise<T | undefined>,
    timeoutMs = 30_000,
): Promise<T> {
    const end = Date.now() + timeoutMs;
    let last: unknown;
    while (Date.now() < end) {
        try {
            const value = await check();
            if (value !== undefined) return value;
        } catch (error) {
            last = error;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`Timed out: ${String(last ?? "no value")}`);
}

describeWithContainers("Status list publication to S3 (RustFS)", () => {
    let container: StartedTestContainer;
    let s3: S3Client;
    let endpoint: string;
    let app: INestApplication<App>;
    let authToken: string;

    const api = () => request(app.getHttpServer());
    const auth = (r: request.Test) =>
        r.set("Authorization", `Bearer ${authToken}`);

    const target = (secretAccessKey = SECRET_KEY) => ({
        type: "s3",
        endpoint,
        region: "us-east-1",
        bucket: BUCKET,
        forcePathStyle: true,
        accessKeyId: ACCESS_KEY,
        secretAccessKey,
        publicBaseUrl: PUBLIC_BASE_URL,
    });

    async function object(key: string) {
        const result = await s3.send(
            new GetObjectCommand({ Bucket: BUCKET, Key: key }),
        );
        return {
            body: Buffer.from(await result.Body!.transformToByteArray()),
            contentType: result.ContentType,
            cacheControl: result.CacheControl,
        };
    }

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
        endpoint = `http://${container.getHost()}:${container.getMappedPort(S3_PORT)}`;
        s3 = new S3Client({
            endpoint,
            region: "us-east-1",
            forcePathStyle: true,
            credentials: {
                accessKeyId: ACCESS_KEY,
                secretAccessKey: SECRET_KEY,
            },
        });
        await s3.send(new CreateBucketCommand({ Bucket: BUCKET }));

        // Pushes are outbound only: the app does not listen on a port.
        rmSync("../../tmp/service.db", { force: true });
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        const config = app.get(ConfigService);
        config.set("CONFIG_IMPORT_MODE", "disabled");
        await app.init();
        authToken = await getToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "root",
            [Role.AuditRead, Role.TenantAdmin],
        );
        await auth(api().post("/key-chain/import"))
            .send(
                readConfig(
                    join(
                        resolve(__dirname, "../fixtures"),
                        "haip/key-chains/status-list.json",
                    ),
                ),
            )
            .expect(201);
    }, 180_000);

    afterAll(async () => {
        await app?.close();
        s3?.destroy();
        await container?.stop();
    });

    test("pushes new lists to the bucket and serves them from there", async () => {
        const stored = await auth(api().put("/status-list-config/publication"))
            .send(target())
            .expect(200);
        expect(stored.body.secretAccessKey).toBe("<redacted>");

        const created = await auth(api().post("/status-lists"))
            .send({})
            .expect(201);
        const listId: string = created.body.id;
        expect(created.body.uri).toBe(
            `${PUBLIC_BASE_URL}/status-lists/${listId}.jwt`,
        );
        expect(created.body.cwtUri).toBe(
            `${PUBLIC_BASE_URL}/status-lists/${listId}.cwt`,
        );

        const jwt = await eventually(() =>
            object(`status-lists/${listId}.jwt`),
        );
        expect(jwt.contentType).toBe("application/statuslist+jwt");
        expect(jwt.cacheControl).toMatch(/^public, max-age=\d+$/);
        // The bucket holds the token EUDIPLO serves, and `sub` is the URI
        // credentials reference.
        const served = await api()
            .get(`/issuers/root/status-management/status-list/${listId}`)
            .expect(200);
        expect(jwt.body.toString()).toBe(served.text);
        expect(decodeJwt(served.text).sub).toBe(created.body.uri);

        const cwt = await object(`status-lists/${listId}.cwt`);
        expect(cwt.contentType).toBe("application/statuslist+cwt");
        expect(cwt.body[0]).toBe(0xd2);

        const list = await eventually(async () => {
            const response = await auth(
                api().get(`/status-lists/${listId}`),
            ).expect(200);
            return response.body.publication.pending
                ? undefined
                : response.body;
        });
        expect(list.publication).toMatchObject({
            attempts: 0,
            error: null,
        });

        // Credentials reference the target, so it cannot be removed.
        await auth(api().delete("/status-list-config/publication")).expect(409);
    }, 60_000);

    test("records a failed push, retries it and records the recovery", async () => {
        await auth(api().put("/status-list-config/publication"))
            .send(target("wrong-secret"))
            .expect(200);
        const created = await auth(api().post("/status-lists"))
            .send({})
            .expect(201);
        const listId: string = created.body.id;
        // Its first tokens could not be pushed: credentials of this list
        // reference EUDIPLO, never an object that does not exist.
        expect(created.body.uri).toMatch(
            new RegExp(
                `/issuers/root/status-management/status-list/${listId}$`,
            ),
        );
        expect(created.body.cwtUri).toBe(created.body.uri);

        const failed = await eventually(async () => {
            const response = await auth(
                api().get(`/status-lists/${listId}`),
            ).expect(200);
            return response.body.publication.attempts > 0
                ? response.body.publication
                : undefined;
        });
        expect(failed.pending).toBe(true);
        expect(failed.error).toEqual(expect.any(String));
        expect(failed.retryAt).toEqual(expect.any(String));

        const failures = await auth(
            api().get("/events").query({ type: "status_list.pushed" }),
        ).expect(200);
        expect(
            failures.body.filter(
                (event: {
                    outcome: string;
                    details: { statusListId: string };
                }) =>
                    event.outcome === "failure" &&
                    event.details.statusListId === listId,
            ),
        ).toHaveLength(1);

        // The right secret: the waiting retry runs right away and succeeds.
        await auth(api().put("/status-list-config/publication"))
            .send(target())
            .expect(200);
        await eventually(async () => {
            const response = await auth(
                api().get(`/status-lists/${listId}`),
            ).expect(200);
            return response.body.publication.pending ? undefined : true;
        });
        await object(`status-lists/${listId}.jwt`);
        const events = await auth(
            api().get("/events").query({ type: "status_list.pushed" }),
        ).expect(200);
        expect(
            events.body
                .filter(
                    (event: { details: { statusListId: string } }) =>
                        event.details.statusListId === listId,
                )
                .map((event: { outcome: string }) => event.outcome),
        ).toEqual(["failure", "success"]);

        const audit = await auth(
            api()
                .get("/admin/audit-logs")
                .query({ objectType: "status_list_publication" }),
        ).expect(200);
        const actions = audit.body.map(
            (entry: { actionType: string }) => entry.actionType,
        );
        expect(actions).toEqual(
            expect.arrayContaining([
                "status_list_publication_updated",
                "status_list_publication_failed",
                "status_list_publication_recovered",
            ]),
        );
        // A literal secret never reaches the audit log.
        expect(JSON.stringify(audit.body)).not.toContain(SECRET_KEY);
        expect(JSON.stringify(audit.body)).not.toContain("wrong-secret");
    }, 90_000);
});
