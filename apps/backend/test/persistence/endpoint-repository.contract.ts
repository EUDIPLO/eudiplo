import type { DataSource } from "typeorm";
import { beforeEach, describe, expect, it } from "vitest";
import { ClientEntity } from "../../src/auth/client/entities/client.entity.js";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { TypeOrmAttributeProviderRepository } from "../../src/issuer/configuration/attribute-provider/adapters/typeorm-attribute-provider.repository.js";
import { AttributeProviderEntity } from "../../src/issuer/configuration/attribute-provider/entities/attribute-provider.entity.js";
import type { AttributeProviderRepository } from "../../src/issuer/configuration/attribute-provider/ports/attribute-provider.repository.js";
import { TypeOrmWebhookEndpointRepository } from "../../src/issuer/configuration/webhook-endpoint/adapters/typeorm-webhook-endpoint.repository.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { ResourceIdTaken } from "../../src/shared/domain/conflict-error.js";

export const endpointEntities = [
    TenantEntity,
    ClientEntity,
    AttributeProviderEntity,
    WebhookEndpointEntity,
];

export function endpointRepositoryContract(
    getDb: () => DataSource,
    kind: "attribute-provider" | "webhook-endpoint",
) {
    describe(kind + " repository contract", () => {
        let adapter: AttributeProviderRepository;
        const entity =
            kind === "attribute-provider"
                ? AttributeProviderEntity
                : WebhookEndpointEntity;
        const config = {
            id: "shared",
            tenantId: "tenant-a",
            name: "Endpoint",
            url: "https://endpoint.example",
            auth: {
                type: "apiKey" as const,
                config: { headerName: "X-Key", value: "secret" },
            },
        };
        beforeEach(async () => {
            const db = getDb();
            await db.getRepository(entity).clear();
            await db
                .getRepository(TenantEntity)
                .save([{ id: "tenant-a" }, { id: "tenant-b" }]);
            adapter =
                kind === "attribute-provider"
                    ? new TypeOrmAttributeProviderRepository(
                          db.getRepository(AttributeProviderEntity),
                      )
                    : new TypeOrmWebhookEndpointRepository(
                          db.getRepository(WebhookEndpointEntity),
                      );
        });

        it("returns plain values and preserves stored JSON auth and nullable fields", async () => {
            const saved = await adapter.save(config);
            expect(saved).not.toBeInstanceOf(entity);
            expect(saved).toMatchObject(config);
            const loaded = await adapter.findForTenant("tenant-a", config.id);
            const persisted = await getDb()
                .getRepository(entity)
                .findOneByOrFail({ id: config.id, tenantId: "tenant-a" });
            expect(loaded).not.toBeInstanceOf(entity);
            expect(loaded).toStrictEqual({
                ...config,
                description: null,
                // Only webhook endpoints choose their events (null is the
                // default) and record sides (none at first).
                ...(kind === "webhook-endpoint"
                    ? { events: null, sides: [] }
                    : {}),
            });
            expect(JSON.parse(JSON.stringify(loaded))).toEqual(
                JSON.parse(JSON.stringify(persisted)),
            );
            expect(loaded).not.toHaveProperty("tenant");
        });

        if (kind === "webhook-endpoint") {
            it("stores the chosen events and goes back to the default with null", async () => {
                const repository =
                    adapter as unknown as TypeOrmWebhookEndpointRepository;
                await repository.save({
                    ...config,
                    events: ["session.fetched", "presentation.result"],
                });
                expect(
                    (await repository.findForTenant("tenant-a", config.id))
                        ?.events,
                ).toEqual(["session.fetched", "presentation.result"]);

                await repository.save({ ...config, events: null });
                expect(
                    (await repository.findForTenant("tenant-a", config.id))
                        ?.events,
                ).toBeNull();
            });
        }

        if (kind === "webhook-endpoint") {
            const endpoints = () =>
                adapter as unknown as TypeOrmWebhookEndpointRepository;
            const sidesOf = async (tenantId = "tenant-a") =>
                (await endpoints().findForTenant(tenantId, config.id))?.sides;

            it("records the sides a new endpoint is created with, and none without", async () => {
                const created = await endpoints().create({
                    ...config,
                    sides: ["presentation"],
                });
                expect(created.sides).toEqual(["presentation"]);
                expect(await sidesOf()).toEqual(["presentation"]);

                await endpoints().create({ ...config, tenantId: "tenant-b" });
                expect(await sidesOf("tenant-b")).toEqual([]);
                expect(
                    (await endpoints().listForTenant("tenant-a")).map(
                        (endpoint) => endpoint.sides,
                    ),
                ).toEqual([["presentation"]]);
            });

            it("keeps the recorded sides when the endpoint is saved, whatever the saved value says", async () => {
                await endpoints().create({ ...config, sides: ["issuance"] });

                // As read before a side was recorded, and without any.
                const stale = await endpoints().save({
                    ...config,
                    name: "Renamed",
                    sides: [],
                });
                expect(stale).toMatchObject({
                    name: "Renamed",
                    sides: ["issuance"],
                });
                await endpoints().save({
                    ...config,
                    name: "Renamed",
                    url: "https://moved.example",
                });

                expect(
                    await endpoints().findForTenant("tenant-a", config.id),
                ).toMatchObject({
                    name: "Renamed",
                    url: "https://moved.example",
                    sides: ["issuance"],
                });
            });

            it("adds a side next to the recorded ones, once, and only in its tenant", async () => {
                await endpoints().create(config);
                await endpoints().create({ ...config, tenantId: "tenant-b" });

                expect(
                    await endpoints().addSide(
                        "tenant-a",
                        config.id,
                        "presentation",
                        [],
                    ),
                ).toEqual(["presentation"]);
                expect(
                    await endpoints().addSide(
                        "tenant-a",
                        config.id,
                        "issuance",
                        ["presentation"],
                    ),
                ).toEqual(["issuance", "presentation"]);
                // Again: nothing changes.
                expect(
                    await endpoints().addSide(
                        "tenant-a",
                        config.id,
                        "issuance",
                        ["presentation", "issuance"],
                    ),
                ).toEqual(["issuance", "presentation"]);

                expect(await sidesOf()).toEqual(["issuance", "presentation"]);
                expect(await sidesOf("tenant-b")).toEqual([]);
                // The rest of the endpoint is untouched.
                expect(
                    await endpoints().findForTenant("tenant-a", config.id),
                ).toMatchObject(config);
            });

            it("adds a side only next to the sides the caller decided on", async () => {
                // Created anew by the presentation side since the caller
                // read an endpoint without a side.
                await endpoints().create({
                    ...config,
                    sides: ["presentation"],
                });

                expect(
                    await endpoints().addSide(
                        "tenant-a",
                        config.id,
                        "issuance",
                        [],
                    ),
                ).toBeUndefined();
                expect(
                    await endpoints().addSide(
                        "tenant-a",
                        config.id,
                        "issuance",
                        ["issuance", "presentation"],
                    ),
                ).toBeUndefined();
                expect(await sidesOf()).toEqual(["presentation"]);
            });

            it("keeps the side of one writer when two add theirs to the same sides at once", async () => {
                await endpoints().create(config);

                const added = await Promise.all([
                    endpoints().addSide("tenant-a", config.id, "issuance", []),
                    endpoints().addSide(
                        "tenant-a",
                        config.id,
                        "presentation",
                        [],
                    ),
                ]);

                // Never both written over each other: the second writer is
                // told to decide again, or it already saw the first side.
                const stored = await sidesOf();
                expect(added.filter(Boolean)).toEqual([stored]);
                expect(stored).toHaveLength(1);
            });

            it("adds a side to sides that were stored in another order", async () => {
                await endpoints().create(config);
                await getDb()
                    .getRepository(entity)
                    .createQueryBuilder()
                    .update()
                    .set({ sides: () => "'presentation,issuance'" })
                    .where(`"id" = :id`, { id: config.id })
                    .execute();
                await endpoints().create({ ...config, id: "one-side" });
                await getDb()
                    .getRepository(entity)
                    .createQueryBuilder()
                    .update()
                    .set({ sides: () => "'presentation'" })
                    .where(`"id" = :id`, { id: "one-side" })
                    .execute();

                expect(
                    await endpoints().addSide(
                        "tenant-a",
                        config.id,
                        "issuance",
                        ["issuance", "presentation"],
                    ),
                ).toEqual(["presentation", "issuance"]);
                expect(
                    await endpoints().addSide(
                        "tenant-a",
                        "one-side",
                        "issuance",
                        ["presentation"],
                    ),
                ).toEqual(["issuance", "presentation"]);
            });

            it("adds no side to an endpoint the tenant does not have", async () => {
                expect(
                    await endpoints().addSide(
                        "tenant-a",
                        "missing",
                        "issuance",
                        [],
                    ),
                ).toBeUndefined();
                expect(
                    await endpoints().existsForTenant("tenant-a", "missing"),
                ).toBe(false);
            });
        }

        it("stores the API key encrypted and the rest of the auth readable", async () => {
            await adapter.save(config);
            const row = await getDb()
                .getRepository(entity)
                .createQueryBuilder("endpoint")
                .select("endpoint.auth", "auth")
                .where("endpoint.id = :id AND endpoint.tenantId = :tenantId", {
                    id: config.id,
                    tenantId: "tenant-a",
                })
                .getRawOne();
            // SQLite returns the JSON text, PostgreSQL the parsed value.
            const stored =
                typeof row.auth === "string" ? JSON.parse(row.auth) : row.auth;
            expect(stored.type).toBe("apiKey");
            expect(stored.config.headerName).toBe("X-Key");
            expect(stored.config.value).not.toBe("secret");
        });

        it("isolates identical IDs across tenants for reads, updates and deletes", async () => {
            await adapter.save(config);
            await adapter.save({
                ...config,
                tenantId: "tenant-b",
                name: "Other tenant",
            });
            expect(await adapter.listForTenant("tenant-a")).toMatchObject([
                { name: "Endpoint", tenantId: "tenant-a" },
            ]);
            expect(
                await adapter.findForTenant("missing-tenant", config.id),
            ).toBeNull();
            await adapter.save({ ...config, name: "Changed" });
            expect(
                await adapter.findForTenant("tenant-b", config.id),
            ).toMatchObject({ name: "Other tenant" });
            await adapter.deleteForTenant("tenant-a", config.id);
            expect(
                await adapter.findForTenant("tenant-a", config.id),
            ).toBeNull();
            expect(
                await adapter.findForTenant("tenant-b", config.id),
            ).toMatchObject({ name: "Other tenant" });
            await expect(
                adapter.deleteForTenant("tenant-a", config.id),
            ).resolves.toBeUndefined();
        });

        it("creates once and refuses a second create of the same ID in the tenant", async () => {
            const label =
                kind === "attribute-provider"
                    ? "Attribute provider"
                    : "Webhook endpoint";
            expect(await adapter.existsForTenant("tenant-a", config.id)).toBe(
                false,
            );
            const created = await adapter.create(config);
            expect(created).not.toBeInstanceOf(entity);
            expect(created).toMatchObject(config);
            expect(await adapter.existsForTenant("tenant-a", config.id)).toBe(
                true,
            );

            await expect(
                adapter.create({ ...config, name: "Second" }),
            ).rejects.toThrow(new ResourceIdTaken(label, config.id));
            expect(
                await adapter.findForTenant("tenant-a", config.id),
            ).toMatchObject({ name: "Endpoint" });
            // The same ID in another tenant is free.
            await adapter.create({ ...config, tenantId: "tenant-b" });
            expect(await adapter.existsForTenant("tenant-b", config.id)).toBe(
                true,
            );
        });

        it("preserves merged descriptions and clears explicit nulls on save", async () => {
            await adapter.save({ ...config, description: "description" });
            const existing = await adapter.findForTenant("tenant-a", config.id);
            await adapter.save({ ...existing!, name: "Updated" });
            expect(
                await adapter.findForTenant("tenant-a", config.id),
            ).toMatchObject({ description: "description", name: "Updated" });
            await adapter.save({
                ...config,
                description: null,
                auth: { type: "none" },
            });
            expect(
                await adapter.findForTenant("tenant-a", config.id),
            ).toMatchObject({ description: null, auth: { type: "none" } });
        });
    });
}
