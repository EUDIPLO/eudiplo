import "reflect-metadata";
import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { memorySecretStore } from "../../../test/secrets/tenant-secret-test-store.js";
import { ClientEntity } from "../../auth/client/entities/client.entity.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import type { StatusListPublication } from "../../auth/tenant/schemas/status-list-publication.schema.js";
import { statusListPublicationFingerprint } from "../../auth/tenant/status-list-publication-target.js";
import { initializeEncryptionTransformer } from "../../platform/data-encryption/encrypted-column.transformer.js";
import { SecretReferences } from "../../platform/secrets/application/secret-references.js";
import { SecretFieldValues } from "../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { SecretUsage } from "../../platform/secrets/tenant-secrets/application/secret-usage.js";
import { REDACTED_SECRET } from "../../shared/utils/write-only-secrets.util.js";
import { StatusListEntity } from "./entities/status-list.entity.js";
import type {
    ResolvedStatusListPublication,
    StatusListObject,
    StatusListPublisher,
} from "./ports/status-list-publisher.js";
import { StatusListPublicationService } from "./status-list-publication.service.js";

const TARGET: StatusListPublication = {
    type: "s3",
    endpoint: "https://s3.example",
    region: "eu-central-1",
    bucket: "status",
    accessKeyId: "AKIA",
    secretAccessKey: "secret",
};

const JWT = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln";
const CWT = Buffer.from([0xd2, 0x84, 0x01]).toString("base64url");

/** Stores ciphertext as `enc:<value>`, so tests see what reaches the table. */
const fakeEncryption = {
    encrypt: (value: string) => `enc:${value}`,
    decrypt: (value: string) => value.slice(4),
    isEncrypted: (value: string) => value.startsWith("enc:"),
};

describe("StatusListPublicationService", () => {
    let dataSource: DataSource;
    let service: StatusListPublicationService;
    let pushed: {
        target: ResolvedStatusListPublication;
        objects: StatusListObject[];
    }[];
    let publish: StatusListPublisher["publish"];
    let events: { record: ReturnType<typeof vi.fn> };
    let auditLog: {
        record: ReturnType<typeof vi.fn>;
        recordSafely: ReturnType<typeof vi.fn>;
    };
    let statusLists: {
        registerFirstPush: ReturnType<typeof vi.fn>;
        renewTokens: ReturnType<typeof vi.fn>;
        listUri: (list: StatusListEntity, format?: string) => string;
    };
    let refused: string | undefined;
    let namedSecrets: ReturnType<typeof memorySecretStore>;
    let usage: SecretUsage;

    /** The secret `s3-key` of tenant `t`, for the publication key. */
    const putNamedSecret = (overrides: Record<string, unknown> = {}) =>
        namedSecrets.put(
            "t",
            "s3-key",
            {
                source: { type: "stored" },
                uses: ["Tenant:statusListPublication.secretAccessKey"],
                destinations: ["https://s3.example"],
                ...overrides,
            },
            "named-secret",
        );
    const NAMED = { ...TARGET, secretAccessKey: { secretRef: "s3-key" } };

    const lists = () => dataSource.getRepository(StatusListEntity);
    const list = () => lists().findOneByOrFail({ tenantId: "t", id: "l" });

    beforeEach(async () => {
        initializeEncryptionTransformer(fakeEncryption as never);
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [ClientEntity, TenantEntity, StatusListEntity],
            synchronize: true,
        });
        await dataSource.initialize();
        pushed = [];
        publish = async (target, objects) => {
            pushed.push({ target, objects: [...objects] });
        };
        events = { record: vi.fn(async () => undefined) };
        auditLog = {
            record: vi.fn(async () => undefined),
            recordSafely: vi.fn(async () => undefined),
        };
        statusLists = {
            registerFirstPush: vi.fn(),
            renewTokens: vi.fn(async () => undefined),
            listUri: (entry, format = "jwt") =>
                `https://issuer.example/${entry.id}${format === "cwt" ? "#cwt" : ""}`,
        };
        refused = undefined;
        namedSecrets = memorySecretStore();
        usage = new SecretUsage();
        service = new StatusListPublicationService(
            dataSource.getRepository(TenantEntity),
            lists(),
            statusLists as never,
            { getEffectiveConfig: async () => ({ ttl: 3600 }) } as never,
            new SecretReferences(),
            { refusedUrl: () => refused } as never,
            [
                {
                    type: "s3",
                    publish: (target, objects) => publish(target, objects),
                },
            ],
            auditLog as never,
            events as never,
            new SecretFieldValues(namedSecrets.repo, new SecretReferences()),
            usage,
        );
        await dataSource.getRepository(TenantEntity).save({
            id: "t",
            name: "T",
            status: "active",
            statusListPublication: TARGET,
        });
        await lists().save({
            id: "l",
            tenantId: "t",
            elements: [0],
            stack: [],
            allocationOrder: [0],
            freeCount: 1,
            bits: 1,
            jwt: JWT,
            cwt: CWT,
            expiresAt: new Date(Date.now() + 3_600_000),
        });
    });

    afterEach(async () => {
        await dataSource.destroy();
    });

    test("stores the secret encrypted and never returns it", async () => {
        const [row] = await dataSource.query(
            `SELECT "statusListPublication" FROM "tenant_entity"`,
        );
        expect(JSON.parse(row.statusListPublication).secretAccessKey).toBe(
            "enc:secret",
        );
        expect(await service.getTarget("t")).toEqual({
            ...TARGET,
            secretAccessKey: REDACTED_SECRET,
        });
    });

    test("pushes both tokens and marks the list published", async () => {
        const version = (await list()).version;
        await expect(service.publishList("t", "l")).resolves.toBe("published");

        expect(pushed).toHaveLength(1);
        expect(pushed[0].target.secretAccessKey.reveal()).toBe("secret");
        expect(pushed[0].objects).toEqual([
            {
                key: "status-lists/l.jwt",
                body: Buffer.from(JWT),
                contentType: "application/statuslist+jwt",
                cacheControl: expect.stringMatching(/^public, max-age=1800$/),
            },
            {
                key: "status-lists/l.cwt",
                body: Buffer.from(CWT, "base64url"),
                contentType: "application/statuslist+cwt",
                cacheControl: expect.stringMatching(/^public, max-age=/),
            },
        ]);
        const stored = await list();
        expect(stored).toMatchObject({
            publicationPending: false,
            publishedTarget: statusListPublicationFingerprint(TARGET),
            publicationAttempts: 0,
            publicationError: null,
            publicationLease: null,
            // Push state never counts as a change of the list's values.
            version,
        });
        expect(stored.publishedAt).toBeInstanceOf(Date);
        expect(events.record).not.toHaveBeenCalled();
    });

    test("records the first failure, retries with backoff, and records the recovery", async () => {
        publish = async () => {
            throw new Error("AccessDenied");
        };
        await expect(service.publishList("t", "l")).resolves.toBe("failed");
        let stored = await list();
        expect(stored).toMatchObject({
            publicationPending: true,
            publicationAttempts: 1,
            publicationError: "AccessDenied",
            publicationLease: null,
        });
        expect(stored.publicationRetryAt!.getTime()).toBeGreaterThan(
            Date.now(),
        );
        expect(events.record).toHaveBeenCalledTimes(1);
        expect(events.record).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: "t",
                type: "status_list.pushed",
                outcome: "failure",
                reason: "AccessDenied",
                details: expect.objectContaining({
                    statusListId: "l",
                    keys: ["status-lists/l.jwt", "status-lists/l.cwt"],
                    jwtDigest: expect.stringMatching(/^sha-256:[0-9a-f]{64}$/),
                    attempts: 1,
                }),
            }),
        );
        expect(auditLog.recordSafely).toHaveBeenCalledWith(
            expect.objectContaining({
                actionType: "status_list_publication_failed",
                actor: expect.objectContaining({ type: "system" }),
            }),
        );

        // Not due yet: nothing is tried.
        await expect(service.publishList("t", "l")).resolves.toBe("skipped");

        // Due again, still failing: retried, but not recorded again.
        const later = new Date(stored.publicationRetryAt!.getTime() + 1);
        await expect(service.publishList("t", "l", later)).resolves.toBe(
            "failed",
        );
        stored = await list();
        expect(stored.publicationAttempts).toBe(2);
        expect(events.record).toHaveBeenCalledTimes(1);

        // The target works again: pushed, and the recovery recorded.
        publish = async (target, objects) => {
            pushed.push({ target, objects: [...objects] });
        };
        const due = new Date(stored.publicationRetryAt!.getTime() + 1);
        await expect(service.publishList("t", "l", due)).resolves.toBe(
            "published",
        );
        expect(await list()).toMatchObject({
            publicationPending: false,
            publicationAttempts: 0,
            publicationRetryAt: null,
            publicationError: null,
        });
        expect(events.record).toHaveBeenLastCalledWith(
            expect.objectContaining({
                outcome: "success",
                details: expect.objectContaining({ attempts: 2 }),
            }),
        );
        expect(auditLog.recordSafely).toHaveBeenLastCalledWith(
            expect.objectContaining({
                actionType: "status_list_publication_recovered",
            }),
        );
    });

    test("skips a list whose push another worker holds", async () => {
        const lease = `${Date.now() + 60_000}:other`;
        await lists().update(
            { id: "l", tenantId: "t" },
            { publicationLease: lease, version: () => "version" },
        );
        await expect(service.publishList("t", "l")).resolves.toBe("skipped");
        expect(pushed).toHaveLength(0);

        // An expired lease is taken over.
        await lists().update(
            { id: "l", tenantId: "t" },
            {
                publicationLease: `${Date.now() - 1}:other`,
                version: () => "version",
            },
        );
        await expect(service.publishList("t", "l")).resolves.toBe("published");
        expect(pushed).toHaveLength(1);
    });

    test("pushes again when the tokens change during a push", async () => {
        let first = true;
        publish = async (target, objects) => {
            pushed.push({ target, objects: [...objects] });
            if (first) {
                first = false;
                // A status change signs new tokens while the push runs.
                await lists().update(
                    { id: "l", tenantId: "t" },
                    { jwt: `${JWT}x`, publicationPending: true },
                );
            }
        };
        await expect(service.publishList("t", "l")).resolves.toBe("published");
        expect(pushed).toHaveLength(2);
        expect(pushed[1].objects[0].body).toEqual(Buffer.from(`${JWT}x`));
        expect((await list()).publicationPending).toBe(false);
    });

    test("the sweep renews due tokens and pushes lists not at the target", async () => {
        // Published, but to another target.
        await lists().update(
            { id: "l", tenantId: "t" },
            {
                publicationPending: false,
                publishedTarget: "elsewhere",
                version: () => "version",
            },
        );
        await service.sweep();
        expect(statusLists.renewTokens).not.toHaveBeenCalled();
        expect(pushed).toHaveLength(1);

        // Half the time to live is over: signed again (which pushes).
        await lists().update(
            { id: "l", tenantId: "t" },
            {
                expiresAt: new Date(Date.now() + 60_000),
                version: () => "version",
            },
        );
        await service.sweep();
        expect(statusLists.renewTokens).toHaveBeenCalledWith("t", "l");
        expect(pushed).toHaveLength(1);
    });

    test("signed tokens are pushed right away", async () => {
        await service.onTokensSigned({ tenantId: "t", listId: "l" });
        expect(pushed).toHaveLength(1);
        expect(statusLists.registerFirstPush).toHaveBeenCalledTimes(1);
        const firstPush = statusLists.registerFirstPush.mock.calls[0][0];
        await lists().update(
            { id: "l", tenantId: "t" },
            { publicationPending: true, version: () => "version" },
        );
        await expect(firstPush("t", "l")).resolves.toBe(true);
    });

    test("a first push waits for another worker's push instead of giving up", async () => {
        const lease = `${Date.now() + 60_000}:sweep`;
        await lists().update(
            { id: "l", tenantId: "t" },
            { publicationLease: lease, version: () => "version" },
        );
        // The other worker finishes its push.
        setTimeout(() => {
            void lists().update(
                { id: "l", tenantId: "t" },
                {
                    publicationLease: null,
                    publicationPending: false,
                    version: () => "version",
                },
            );
        }, 200);
        await expect(service.firstPush("t", "l")).resolves.toBe(true);
        expect(pushed).toHaveLength(0);
    });

    test("a first push takes over the failure of another worker's push", async () => {
        await lists().update(
            { id: "l", tenantId: "t" },
            {
                publicationLease: `${Date.now() + 60_000}:sweep`,
                version: () => "version",
            },
        );
        setTimeout(() => {
            void lists().update(
                { id: "l", tenantId: "t" },
                {
                    publicationLease: null,
                    publicationAttempts: 1,
                    publicationRetryAt: new Date(Date.now() + 60_000),
                    version: () => "version",
                },
            );
        }, 200);
        await expect(service.firstPush("t", "l")).resolves.toBe(false);
    });

    test("a list that cannot be signed again still has its tokens pushed", async () => {
        statusLists.renewTokens.mockRejectedValue(new Error("chain expired"));
        await lists().update(
            { id: "l", tenantId: "t" },
            {
                expiresAt: new Date(Date.now() + 60_000),
                version: () => "version",
            },
        );
        await service.sweep();
        expect(pushed).toHaveLength(1);
    });

    test("a list without tokens is skipped and its lease released", async () => {
        await lists().update(
            { id: "l", tenantId: "t" },
            { jwt: null as never, version: () => "version" },
        );
        await expect(service.publishList("t", "l")).resolves.toBe("skipped");
        expect((await list()).publicationLease).toBeNull();
    });

    test("the sweep leaves tenants without a target alone", async () => {
        await dataSource
            .getRepository(TenantEntity)
            .update({ id: "t" }, { statusListPublication: null });
        await service.sweep();
        expect(pushed).toHaveLength(0);
        expect(statusLists.renewTokens).not.toHaveBeenCalled();
    });

    describe("target", () => {
        const token = {
            entity: { id: "t" },
            client: { clientId: "admin" },
            sub: "admin",
            roles: ["tenant:admin"],
        } as never;
        const manager = {
            entity: { id: "t" },
            sub: "manager",
            roles: ["issuance:manage"],
        } as never;

        test("a redacted secret keeps the stored one for the same place", async () => {
            const result = await service.setTarget(
                "t",
                {
                    ...TARGET,
                    region: "eu-west-1",
                    secretAccessKey: REDACTED_SECRET,
                },
                token,
            );
            expect(result.secretAccessKey).toBe(REDACTED_SECRET);
            const tenant = await dataSource
                .getRepository(TenantEntity)
                .findOneOrFail({
                    select: { id: true, statusListPublication: true },
                    where: { id: "t" },
                });
            expect(tenant.statusListPublication).toMatchObject({
                region: "eu-west-1",
                secretAccessKey: "secret",
            });
            const entry = auditLog.record.mock.calls[0][0];
            expect(entry.actionType).toBe("status_list_publication_updated");
            expect(JSON.stringify(entry)).not.toContain('"secret"');
        });

        test("a named secret is stored and shown as written, and lists the target among its users", async () => {
            putNamedSecret();
            const result = await service.setTarget("t", NAMED, token, {});
            expect(result.secretAccessKey).toEqual({ secretRef: "s3-key" });
            expect(await service.getTarget("t")).toEqual(NAMED);
            expect(await usage.usedBy("t", "s3-key")).toEqual([
                {
                    kind: "Tenant",
                    id: "t",
                    description: "the status list publication target",
                },
            ]);
            expect(await usage.usedBy("t", "other")).toEqual([]);
        });

        test.each([
            ["the tenant has no such secret", undefined, "has no secret"],
            [
                "its uses do not list the field",
                { uses: ["Client:secret"] },
                "its uses do not list",
            ],
            [
                "its destinations do not list the endpoint",
                { destinations: ["https://other.example"] },
                "may be sent only to",
            ],
        ])(
            "a named secret is refused when %s",
            async (_, overrides, message) => {
                if (overrides) putNamedSecret(overrides);
                await expect(
                    service.setTarget("t", NAMED, token, {}),
                ).rejects.toThrow(
                    expect.objectContaining({
                        status: 400,
                        message: expect.stringContaining(message),
                    }),
                );
            },
        );

        test("a bundle that brings the secret later may name it", async () => {
            await expect(
                service.assertImportedTarget("t", NAMED, undefined, {
                    later: (id) => id === "s3-key",
                }),
            ).resolves.toBeUndefined();
            putNamedSecret({ uses: ["Client:secret"] });
            // A secret the tenant has is judged as it is.
            await expect(
                service.assertImportedTarget("t", NAMED, undefined, {
                    later: (id) => id === "s3-key",
                }),
            ).rejects.toThrow("its uses do not list");
        });

        test("a push reads the named secret, checked again, every time", async () => {
            putNamedSecret();
            await dataSource
                .getRepository(TenantEntity)
                .update({ id: "t" }, { statusListPublication: NAMED });
            await expect(service.publishList("t", "l")).resolves.toBe(
                "published",
            );
            expect(pushed[0].target.secretAccessKey.reveal()).toBe(
                "named-secret",
            );

            // The secret no longer allows the endpoint: the push fails and
            // names the secret, never a value.
            putNamedSecret({ destinations: ["https://other.example"] });
            await lists().update(
                { id: "l", tenantId: "t" },
                { publicationPending: true, version: () => "version" },
            );
            await expect(service.publishList("t", "l")).resolves.toBe("failed");
            const stored = await list();
            expect(stored.publicationError).toContain("secret 's3-key'");
            expect(stored.publicationError).not.toContain("named-secret");
        });

        test("a redacted secret is refused for another endpoint", async () => {
            await expect(
                service.setTarget(
                    "t",
                    {
                        ...TARGET,
                        endpoint: "https://attacker.example",
                        secretAccessKey: REDACTED_SECRET,
                    },
                    token,
                    {},
                ),
            ).rejects.toThrow("endpoint changes");
        });

        test("a refused endpoint is not stored", async () => {
            refused = "Outbound URL must use HTTPS in this environment";
            await expect(
                service.setTarget(
                    "t",
                    { ...TARGET, endpoint: "http://s3.internal" },
                    token,
                    {},
                ),
            ).rejects.toThrow("statusListPublication.endpoint");
        });

        test("a new target clears waiting retries", async () => {
            await lists().update(
                { id: "l", tenantId: "t" },
                {
                    publicationRetryAt: new Date(Date.now() + 3_600_000),
                    version: () => "version",
                },
            );
            await service.setTarget(
                "t",
                { ...TARGET, secretAccessKey: "new" },
                manager,
                {},
            );
            expect((await list()).publicationRetryAt).toBeNull();
        });

        test("only tenant:admin sets the URL credentials reference", async () => {
            const served = { ...TARGET, publicBaseUrl: "https://cdn.example" };
            await expect(
                service.setTarget("t", served, manager, {}),
            ).rejects.toMatchObject({ status: 403 });
            await service.setTarget("t", served, token, {});
            // Unchanged, it needs no more than issuance:manage.
            await service.setTarget(
                "t",
                { ...served, region: "eu-west-1" },
                manager,
                {},
            );
        });

        test("a change that would strand lists served from the target is refused", async () => {
            const served = { ...TARGET, publicBaseUrl: "https://cdn.example" };
            await service.setTarget("t", served, token, {});
            await lists().update(
                { id: "l", tenantId: "t" },
                {
                    uri: "https://cdn.example/status-lists/l.jwt",
                    version: () => "version",
                },
            );
            for (const change of [
                { prefix: "other/" },
                { publicBaseUrl: "https://cdn2.example" },
                { publicBaseUrl: undefined },
            ]) {
                await expect(
                    service.setTarget("t", { ...served, ...change }, token, {}),
                ).rejects.toMatchObject({ status: 409 });
            }
            // Another bucket behind the same URL keeps the URIs.
            await service.setTarget(
                "t",
                { ...served, bucket: "status-2" },
                token,
                {},
            );
        });

        test("a list whose URI the target no longer writes fails its push", async () => {
            await lists().update(
                { id: "l", tenantId: "t" },
                {
                    uri: "https://cdn.example/status-lists/l.jwt",
                    version: () => "version",
                },
            );
            await expect(service.publishList("t", "l")).resolves.toBe("failed");
            expect(pushed).toHaveLength(0);
            expect((await list()).publicationError).toContain(
                "https://cdn.example/status-lists/l.jwt",
            );
        });

        test("removal is refused while lists are served from the target", async () => {
            await lists().update(
                { id: "l", tenantId: "t" },
                {
                    uri: "https://cdn.example/status-lists/l.jwt",
                    version: () => "version",
                },
            );
            await expect(
                service.removeTarget("t", token, {}),
            ).rejects.toMatchObject({
                status: 409,
            });
            await lists().update(
                { id: "l", tenantId: "t" },
                {
                    uri: null,
                    publicationAttempts: 2,
                    publicationError: "AccessDenied",
                    publishedAt: new Date(),
                    version: () => "version",
                },
            );
            await service.removeTarget("t", token, {});
            expect(await service.getTarget("t")).toBeNull();
            // The lists keep no push state of the removed target.
            expect(await list()).toMatchObject({
                publishedAt: null,
                publicationAttempts: 0,
                publicationError: null,
            });
            expect(auditLog.record).toHaveBeenCalledWith(
                expect.objectContaining({
                    actionType: "status_list_publication_removed",
                }),
            );
        });
    });
});
