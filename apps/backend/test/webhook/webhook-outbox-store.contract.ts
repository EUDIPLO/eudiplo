import type { DataSource } from "typeorm";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { ClientEntity } from "../../src/auth/client/entities/client.entity.js";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { LegalHold } from "../../src/session/entities/legal-hold.entity.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { TypeOrmWebhookOutboxStore } from "../../src/webhook/adapters/typeorm-webhook-outbox-store.js";
import { WebhookOutbox } from "../../src/webhook/application/webhook-outbox.js";
import {
    HELD_UNTIL,
    type NewWebhookEvent,
} from "../../src/webhook/domain/webhook-event.js";
import { WebhookEvent } from "../../src/webhook/domain/webhook-events.js";
import {
    WebhookEndpointDeliveryEntity,
    WebhookEventEntity,
    WebhookEventSequenceEntity,
} from "../../src/webhook/entities/webhook-event.entity.js";
import type { WebhookOutboxStore } from "../../src/webhook/ports/webhook-outbox-store.js";
import { initializeTestEncryption } from "../persistence/test-encryption.js";
import { InMemoryWebhookOutboxStore } from "./in-memory-webhook-outbox-store.js";

export const webhookOutboxEntities = [
    TenantEntity,
    ClientEntity,
    WebhookEndpointEntity,
    WebhookEventEntity,
    WebhookEventSequenceEntity,
    WebhookEndpointDeliveryEntity,
];

/** The store's entities with the session tables its legal hold check reads. */
export const webhookOutboxStoreEntities = [
    ...webhookOutboxEntities,
    Session,
    LegalHold,
];

const t0 = new Date("2026-12-01T10:00:00.000Z");
const later = (ms: number) => new Date(t0.getTime() + ms);

let counter = 0;
function newEvent(overrides: Partial<NewWebhookEvent> = {}): NewWebhookEvent {
    counter++;
    return {
        id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
        tenantId: "tenant-1",
        type: WebhookEvent.SessionCancelled,
        occurredAt: t0,
        sessionId: `session-${counter}`,
        scope: {
            sessionType: "presentation",
            requestId: "pid",
            credentialConfigurationIds: null,
        },
        payload: {
            type: WebhookEvent.SessionCancelled,
            session: `session-${counter}`,
        },
        target: { kind: "endpoint", endpointId: "shop" },
        targetKey: "endpoint:shop",
        delivery: {
            status: "pending",
            attempts: 0,
            nextAttemptAt: t0,
            retryUntil: later(60 * 60 * 1000),
            lastAttemptAt: null,
            lastError: null,
            deliveredAt: null,
        },
        expiresAt: later(24 * 60 * 60 * 1000),
        ...overrides,
    };
}

/**
 * The outbox store contract: TypeOrmWebhookOutboxStore against a database
 * with `webhookOutboxEntities`, or, without a database, the in-memory store
 * of the unit tests. Tests about storage itself (encryption at rest, the
 * cascade from the endpoint) need the database.
 */
export function webhookOutboxStoreContract(db?: () => DataSource) {
    const withDb = db ? test : test.skip;
    describe(
        db ? "TypeOrmWebhookOutboxStore" : "InMemoryWebhookOutboxStore",
        () => {
            let store: WebhookOutboxStore;

            beforeAll(initializeTestEncryption);

            beforeEach(async () => {
                if (!db) {
                    store = new InMemoryWebhookOutboxStore();
                    return;
                }
                const source = db();
                for (const entity of [
                    LegalHold,
                    Session,
                    WebhookEventEntity,
                    WebhookEndpointDeliveryEntity,
                    WebhookEventSequenceEntity,
                    WebhookEndpointEntity,
                    TenantEntity,
                ]) {
                    await source
                        .getRepository(entity)
                        .createQueryBuilder()
                        .delete()
                        .execute();
                }
                for (const id of ["tenant-1", "tenant-2"]) {
                    await source
                        .getRepository(TenantEntity)
                        .insert({ id, name: id } as never);
                }
                await source.getRepository(WebhookEndpointEntity).insert({
                    id: "shop",
                    tenantId: "tenant-1",
                    name: "Shop",
                    url: "https://shop.example/hook",
                    auth: { type: "none" },
                } as never);
                store = new TypeOrmWebhookOutboxStore(
                    source,
                    source.getRepository(WebhookEventEntity),
                    source.getRepository(WebhookEndpointDeliveryEntity),
                );
            });

            test("numbers each tenant's events without gaps, also when appended at once", async () => {
                const appended = await Promise.all(
                    Array.from({ length: 20 }, () => store.append(newEvent())),
                );
                await store.append(newEvent({ tenantId: "tenant-2" }));

                expect(
                    appended.map((e) => e.sequence).sort((a, b) => a - b),
                ).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
                const page = await store.list("tenant-2", {
                    after: 0,
                    limit: 10,
                });
                expect(page.events.map((e) => e.sequence)).toEqual([1]);
            });

            withDb(
                "reads an event back as it was stored, with the body and a request's API key encrypted at rest",
                async () => {
                    const inline = {
                        url: "https://rp.example/hook",
                        auth: {
                            type: "apiKey" as const,
                            config: {
                                headerName: "x-key",
                                value: "very-secret",
                            },
                        },
                    };
                    const stored = await store.append(
                        newEvent({
                            target: { kind: "inline", webhook: inline },
                            targetKey: "session:s-1",
                            payload: {
                                type: WebhookEvent.PresentationResult,
                                credentials: [{ given_name: "Erika" }],
                            },
                        }),
                    );

                    expect(await store.get("tenant-1", stored.id)).toEqual(
                        stored,
                    );
                    expect(await store.get("tenant-2", stored.id)).toBeNull();
                    const [raw] = await db!().query(
                        `SELECT "payload", "inlineWebhook" FROM "webhook_event"`,
                    );
                    expect(JSON.stringify(raw)).not.toContain("Erika");
                    expect(JSON.stringify(raw)).not.toContain("very-secret");
                },
            );

            test("lets one attempt claim an event until its lease ends", async () => {
                const event = await store.append(newEvent());

                expect(await store.claim(event.id, t0, later(60_000))).toBe(
                    true,
                );
                expect(
                    await store.claim(event.id, later(1000), later(61_000)),
                ).toBe(false);
                expect(await store.dueTargets(later(1000), 10, 10)).toEqual([]);
                // A crashed attempt: the lease runs out and the event is due again.
                expect(await store.dueTargets(later(60_001), 10, 10)).toEqual([
                    { tenantId: "tenant-1", targetKey: "endpoint:shop" },
                ]);
                expect(
                    await store.claim(event.id, later(60_001), later(120_000)),
                ).toBe(true);
            });

            test("lets tenants take turns among the due targets, at most a few each", async () => {
                for (let i = 0; i < 5; i++) {
                    await store.append(
                        newEvent({
                            targetKey: `session:a-${i}`,
                            delivery: {
                                ...newEvent().delivery,
                                nextAttemptAt: later(i),
                            },
                        }),
                    );
                }
                await store.append(
                    newEvent({
                        tenantId: "tenant-2",
                        targetKey: "session:b",
                        delivery: {
                            ...newEvent().delivery,
                            nextAttemptAt: later(100),
                        },
                    }),
                );

                expect(await store.dueTargets(later(1000), 3, 2)).toEqual([
                    { tenantId: "tenant-1", targetKey: "session:a-0" },
                    { tenantId: "tenant-2", targetKey: "session:b" },
                    { tenantId: "tenant-1", targetKey: "session:a-1" },
                ]);
                expect(await store.dueTargets(later(1000), 10, 2)).toHaveLength(
                    3,
                );
            });

            test("lets exactly one of many concurrent claims win", async () => {
                const event = await store.append(newEvent());

                const claims = await Promise.all(
                    Array.from({ length: 10 }, () =>
                        store.claim(event.id, t0, later(60_000)),
                    ),
                );

                expect(claims.filter(Boolean)).toHaveLength(1);
            });

            test("does not claim an event before it is due", async () => {
                const event = await store.append(
                    newEvent({
                        delivery: {
                            ...newEvent().delivery,
                            nextAttemptAt: later(5000),
                        },
                    }),
                );

                expect(await store.claim(event.id, t0, later(60_000))).toBe(
                    false,
                );
            });

            test("keeps the order of a target: its head is the lowest pending sequence", async () => {
                const first = await store.append(newEvent());
                const second = await store.append(newEvent());
                await store.append(newEvent({ targetKey: "session:other" }));

                expect(
                    (await store.head("tenant-1", "endpoint:shop"))?.id,
                ).toBe(first.id);
                await store.claim(first.id, t0, later(60_000));
                await store.markDelivered(first.id, later(100), 1);
                expect(
                    (await store.head("tenant-1", "endpoint:shop"))?.id,
                ).toBe(second.id);
                expect(
                    (await store.get("tenant-1", first.id))?.delivery,
                ).toMatchObject({
                    status: "delivered",
                    attempts: 1,
                    deliveredAt: later(100),
                });
            });

            test("records a retry and a final failure", async () => {
                const event = await store.append(newEvent());
                await store.claim(event.id, t0, later(60_000));
                await store.markRetry(event.id, {
                    attempts: 1,
                    lastAttemptAt: t0,
                    lastError: "x".repeat(1000),
                    nextAttemptAt: later(10_000),
                });
                let stored = await store.get("tenant-1", event.id);
                expect(stored?.delivery).toMatchObject({
                    status: "pending",
                    attempts: 1,
                    nextAttemptAt: later(10_000),
                });
                expect(stored?.delivery.lastError).toHaveLength(500);
                // The lease ended with the attempt.
                expect(
                    await store.claim(event.id, later(10_000), later(70_000)),
                ).toBe(true);

                await store.markFailed(event.id, {
                    attempts: 2,
                    lastAttemptAt: later(10_000),
                    lastError: "down",
                });
                stored = await store.get("tenant-1", event.id);
                expect(stored?.delivery.status).toBe("failed");
                expect(
                    await store.head("tenant-1", "endpoint:shop"),
                ).toBeNull();
            });

            test("holds a paused target and requeues it with a new window", async () => {
                const failed = await store.append(newEvent());
                await store.markFailed(failed.id, {
                    attempts: 3,
                    lastAttemptAt: t0,
                    lastError: "down",
                });
                const waiting = await store.append(newEvent());
                await store.holdTarget("tenant-1", "endpoint:shop");

                expect(
                    (await store.get("tenant-1", waiting.id))?.delivery
                        .nextAttemptAt,
                ).toEqual(HELD_UNTIL);
                expect(
                    await store.dueTargets(
                        later(10 * 365 * 24 * 3600 * 1000),
                        10,
                        10,
                    ),
                ).toEqual([]);

                expect(
                    await store.requeueTarget(
                        "tenant-1",
                        "endpoint:shop",
                        later(1000),
                        later(2000),
                    ),
                ).toBe(2);
                const [a, b] = (
                    await store.list("tenant-1", { after: 0, limit: 10 })
                ).events;
                for (const event of [a, b]) {
                    expect(event.delivery).toMatchObject({
                        status: "pending",
                        attempts: 0,
                        nextAttemptAt: later(1000),
                        retryUntil: later(2000),
                        lastAttemptAt: null,
                        lastError: null,
                    });
                }
            });

            test("requeues a delivered event for a redelivery, only for its tenant", async () => {
                const event = await store.append(newEvent());
                await store.markDelivered(event.id, t0, 1);

                expect(
                    await store.requeue("tenant-2", event.id, t0, later(1)),
                ).toBe(false);
                expect(
                    await store.requeue("tenant-1", event.id, t0, later(1)),
                ).toBe(true);
                expect(
                    (await store.get("tenant-1", event.id))?.delivery,
                ).toMatchObject({
                    status: "pending",
                    attempts: 0,
                    lastAttemptAt: null,
                    lastError: null,
                    deliveredAt: null,
                });
            });

            test("does not make a target due for events that wait behind a head that is not", async () => {
                const head = await store.append(newEvent());
                await store.claim(head.id, t0, later(60_000));
                await store.markRetry(head.id, {
                    attempts: 5,
                    lastAttemptAt: t0,
                    lastError: "down",
                    nextAttemptAt: later(160_000),
                });
                // Stored after the failure, due at once, but behind the head.
                await store.append(newEvent());
                await store.append(newEvent({ targetKey: "session:other" }));

                expect(await store.dueTargets(later(1000), 10, 10)).toEqual([
                    { tenantId: "tenant-1", targetKey: "session:other" },
                ]);
                // One slot per tenant goes to the target that can deliver.
                expect(await store.dueTargets(later(1000), 10, 1)).toEqual([
                    { tenantId: "tenant-1", targetKey: "session:other" },
                ]);
                expect(
                    await store.dueTargets(later(160_000), 10, 10),
                ).toContainEqual({
                    tenantId: "tenant-1",
                    targetKey: "endpoint:shop",
                });
            });

            test("does not let held events hide a later due event of their target", async () => {
                await store.append(newEvent());
                await store.holdTarget("tenant-1", "endpoint:shop");
                await store.append(newEvent());

                expect(await store.dueTargets(later(1000), 10, 10)).toEqual([
                    { tenantId: "tenant-1", targetKey: "endpoint:shop" },
                ]);
            });

            test("brings a pending attempt forward, never back and never for a held event", async () => {
                const event = await store.append(
                    newEvent({
                        delivery: {
                            ...newEvent().delivery,
                            nextAttemptAt: later(160_000),
                        },
                    }),
                );

                expect(await store.retrySooner(event.id, later(200_000))).toBe(
                    false,
                );
                expect(await store.retrySooner(event.id, later(60_000))).toBe(
                    true,
                );
                expect(
                    (await store.get("tenant-1", event.id))?.delivery
                        .nextAttemptAt,
                ).toEqual(later(60_000));

                await store.holdTarget("tenant-1", "endpoint:shop");
                expect(await store.retrySooner(event.id, later(1000))).toBe(
                    false,
                );

                const delivered = await store.append(newEvent());
                await store.markDelivered(delivered.id, t0, 1);
                expect(
                    await store.retrySooner(delivered.id, later(-1000)),
                ).toBe(false);
            });

            test("lists the events of one target and one status", async () => {
                const shop = await store.append(newEvent());
                await store.append(newEvent({ targetKey: "session:other" }));
                const failed = await store.append(newEvent());
                await store.markFailed(failed.id, {
                    attempts: 1,
                    lastAttemptAt: t0,
                    lastError: "down",
                });

                const ofShop = await store.list("tenant-1", {
                    after: 0,
                    limit: 10,
                    targetKey: "endpoint:shop",
                });
                expect(ofShop.events.map((e) => e.id)).toEqual([
                    shop.id,
                    failed.id,
                ]);
                const failedOnly = await store.list("tenant-1", {
                    after: 0,
                    limit: 10,
                    targetKey: "endpoint:shop",
                    status: "failed",
                });
                expect(failedOnly.events.map((e) => e.id)).toEqual([failed.id]);
                expect(failedOnly.lastSequence).toBe(failed.sequence);
            });

            test("lists after a cursor, by session type, and counts per status", async () => {
                await store.append(newEvent());
                await store.append(
                    newEvent({
                        scope: {
                            sessionType: "issuance",
                            requestId: null,
                            credentialConfigurationIds: ["pid"],
                        },
                    }),
                );
                await store.append(newEvent());

                const page = await store.list("tenant-1", {
                    after: 1,
                    limit: 1,
                });
                expect(page.events.map((e) => e.sequence)).toEqual([2]);
                expect(page.lastSequence).toBe(2);
                expect(page.events[0].scope.credentialConfigurationIds).toEqual(
                    ["pid"],
                );

                const presentations = await store.list("tenant-1", {
                    after: 0,
                    limit: 10,
                    sessionTypes: ["presentation"],
                });
                expect(presentations.events.map((e) => e.sequence)).toEqual([
                    1, 3,
                ]);
                expect(
                    (
                        await store.list("tenant-1", {
                            after: 0,
                            limit: 10,
                            sessionTypes: [],
                        })
                    ).events,
                ).toEqual([]);
                expect(
                    await store.countByStatus("tenant-1", "endpoint:shop"),
                ).toEqual({
                    pending: 3,
                    delivered: 0,
                    failed: 0,
                });
            });

            test("deletes events after their retention", async () => {
                await store.append(newEvent({ expiresAt: later(1000) }));
                await store.append(newEvent({ expiresAt: later(5000) }));

                expect(await store.deleteExpired(later(2000))).toBe(1);
                expect(
                    (await store.list("tenant-1", { after: 0, limit: 10 }))
                        .events,
                ).toHaveLength(1);
            });

            withDb.each([
                ["exact", (id: string) => id],
                ["uppercase", (id: string) => id.toUpperCase()],
                ["braced", (id: string) => `{${id.toUpperCase()}}`],
                ["hyphenless", (id: string) => id.replaceAll("-", "")],
                [
                    "four-digit groups",
                    (id: string) =>
                        id.replaceAll("-", "").match(/.{4}/g)!.join("-"),
                ],
            ] as const)(
                "keeps events under legal hold (%s), by orphan session ID or reference, after their retention",
                async (_name, spelling) => {
                    const source = db!();
                    const referenced = "abcdefab-cdef-4123-8567-89abcdef0120";
                    const orphan = "abcdefab-cdef-4123-8567-89abcdef0123";
                    const reverse = "abcdefab-cdef-4123-8567-89abcdef0124";
                    const unheld = "abcdefab-cdef-4123-8567-89abcdef0125";
                    const matches =
                        source.options.type === "postgres" ||
                        spelling(orphan) === orphan;
                    await source.getRepository(Session).insert({
                        id: referenced,
                        tenantId: "tenant-1",
                        reference: "case-7",
                    });
                    for (const hold of [
                        { sessionId: "session-held", reference: null },
                        { sessionId: null, reference: "case-7" },
                        { sessionId: spelling(orphan), reference: null },
                        { sessionId: reverse, reference: null },
                        { sessionId: "not-a-uuid", reference: null },
                        { sessionId: `{${unheld}`, reference: null },
                        { sessionId: `${unheld}-`, reference: null },
                        { sessionId: `${unheld}\n`, reference: null },
                        {
                            sessionId: unheld.replace("-", "--"),
                            reference: null,
                        },
                    ])
                        await source.getRepository(LegalHold).insert({
                            id: crypto.randomUUID(),
                            tenantId: "tenant-1",
                            ...hold,
                            reason: "case",
                            createdBy: { type: "client", id: "admin" },
                        });
                    await source.getRepository(LegalHold).insert({
                        id: crypto.randomUUID(),
                        tenantId: "tenant-2",
                        sessionId:
                            source.options.type === "postgres"
                                ? unheld.toUpperCase()
                                : unheld,
                        reason: "case",
                        createdBy: { type: "client", id: "admin" },
                    });
                    const expired = { expiresAt: later(1000) };
                    await store.append(
                        newEvent({ ...expired, sessionId: "session-held" }),
                    );
                    await store.append(
                        newEvent({
                            ...expired,
                            sessionId: spelling(referenced),
                        }),
                    );
                    for (const sessionId of [
                        orphan,
                        spelling(reverse),
                        "SESSION-HELD",
                        unheld,
                        `{${reverse}`,
                        `${reverse}-`,
                        `${reverse}\n`,
                        reverse.replace("-", "--"),
                    ])
                        await store.append(newEvent({ ...expired, sessionId }));
                    await store.append(
                        newEvent({ ...expired, sessionId: spelling(orphan) }),
                    );
                    await store.append(
                        newEvent({
                            ...expired,
                            sessionId: orphan,
                            tenantId: "tenant-2",
                        }),
                    );
                    await store.append(
                        newEvent({
                            ...expired,
                            sessionId: spelling(referenced),
                            tenantId: "tenant-2",
                        }),
                    );

                    expect(await source.getRepository(Session).count()).toBe(1);
                    expect(await store.deleteExpired(later(2000))).toBe(
                        matches ? 8 : 11,
                    );
                    expect(
                        (
                            await store.list("tenant-1", {
                                after: 0,
                                limit: 10,
                            })
                        ).events.map((event) => event.sessionId),
                    ).toEqual([
                        "session-held",
                        ...(matches
                            ? [spelling(referenced), orphan, spelling(reverse)]
                            : []),
                        spelling(orphan),
                    ]);
                    expect(
                        (
                            await store.list("tenant-2", {
                                after: 0,
                                limit: 10,
                            })
                        ).events,
                    ).toEqual([]);
                },
            );

            withDb(
                "keeps an endpoint's signing secret encrypted and its pause, and deletes both with the endpoint",
                async () => {
                    expect(
                        await store.endpointDelivery("tenant-1", "shop"),
                    ).toEqual({
                        stored: false,
                        signingSecret: null,
                        pausedAt: null,
                        pauseReason: null,
                    });
                    await store.setSigningSecret(
                        "tenant-1",
                        "shop",
                        "whsec_abc",
                    );
                    await store.pauseEndpoint("tenant-1", "shop", t0, "down");
                    expect(
                        await store.endpointDelivery("tenant-1", "shop"),
                    ).toEqual({
                        stored: true,
                        signingSecret: "whsec_abc",
                        pausedAt: t0,
                        pauseReason: "down",
                    });
                    const [raw] = await db!().query(
                        `SELECT "signingSecret" FROM "webhook_endpoint_delivery"`,
                    );
                    expect(JSON.stringify(raw)).not.toContain("whsec_abc");

                    expect(await store.resumeEndpoint("tenant-1", "shop")).toBe(
                        true,
                    );
                    expect(await store.resumeEndpoint("tenant-1", "shop")).toBe(
                        false,
                    );
                    expect(
                        (await store.endpointDelivery("tenant-1", "shop"))
                            .signingSecret,
                    ).toBe("whsec_abc");

                    await db!().getRepository(WebhookEndpointEntity).delete({
                        id: "shop",
                        tenantId: "tenant-1",
                    });
                    expect(
                        (await store.endpointDelivery("tenant-1", "shop"))
                            .signingSecret,
                    ).toBeNull();
                },
            );

            test("delivers an event a stopped instance stored, from a new instance", async () => {
                const received: string[] = [];
                const instance = (up: boolean, now: Date) =>
                    new WebhookOutbox(
                        store,
                        {
                            post: async (_webhook, body) => {
                                if (!up) throw new Error("down");
                                received.push(JSON.parse(body).event_id);
                                return {};
                            },
                        },
                        {
                            findForTenant: async () => ({
                                id: "shop",
                                tenantId: "tenant-1",
                                name: "Shop",
                                url: "https://shop.example/hook",
                                auth: { type: "none" },
                            }),
                        },
                        {
                            delivered: async () => undefined,
                            failed: async () => undefined,
                            unexpected: () => undefined,
                        },
                        {
                            retryWindowMs: 3_600_000,
                            retentionMs: 86_400_000,
                            leaseMs: 60_000,
                        },
                        () => now,
                    );
                const event = await instance(false, t0).record({
                    tenantId: "tenant-1",
                    webhook: {
                        url: "https://shop.example/hook",
                        auth: { type: "none" },
                        storedAs: {
                            kind: "WebhookEndpoint",
                            tenantId: "tenant-1",
                            id: "shop",
                        },
                    },
                    session: {
                        id: "s-1",
                        requestId: "pid",
                        credentialConfigurationIds: [],
                    },
                    payload: {
                        type: WebhookEvent.SessionCancelled,
                        session: "s-1",
                    },
                });

                await instance(true, later(1000)).deliverDue();

                expect(received).toEqual([event?.id]);
            });
        },
    );
}
