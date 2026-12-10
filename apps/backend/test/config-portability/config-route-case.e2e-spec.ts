import { generateKeyPairSync } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { ConfigOwnershipService } from "../../src/platform/config-portability/config-ownership.service.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { getTenantAdminToken } from "../utils.js";

/**
 * Express routes a path without regard to case and decodes its parameters.
 * A file-managed resource stays refused (409) for every spelling of its path
 * that reaches the handler.
 */
describe("File-managed resources and the spelling of the path (e2e)", () => {
    const TENANT = "route-case";
    let app: INestApplication;
    let token: string;
    let keyChainId: string;

    const api = () => request(app.getHttpServer());
    const auth = (test: request.Test) =>
        test.set("Authorization", `Bearer ${token}`);
    /** The ID with its first character percent-encoded. */
    const encoded = (id: string) =>
        `%${id.charCodeAt(0).toString(16)}${id.slice(1)}`;

    beforeAll(async () => {
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        await app.init();
        const config = app.get(ConfigService);
        token = await getTenantAdminToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            TENANT,
        );
        const created = await auth(api().post("/key-chain"))
            .send({ type: KeyChainType.Standalone, usageType: "access" })
            .expect(201);
        keyChainId = created.body.id;
        await app.get(ConfigOwnershipService).markApplied({
            tenantId: TENANT,
            kind: "KeyChain",
            resourceId: keyChainId,
            ownership: "file-managed",
            source: "key-chains/probe.json",
        });
    });

    afterAll(async () => {
        await app?.close();
    });

    test.each([
        ["as written", (id: string) => `/key-chain/${id}`],
        ["in another case", (id: string) => `/Key-Chain/${id}`],
        ["in upper case", (id: string) => `/KEY-CHAIN/${id}`],
        ["with an encoded ID", (id: string) => `/key-chain/${encoded(id)}`],
        [
            "in another case with an encoded ID",
            (id: string) => `/Key-Chain/${encoded(id)}/`,
        ],
    ])(
        "refuses to change or delete it through its path %s",
        async (_name, path) => {
            const changed = await auth(api().put(path(keyChainId)))
                .send({ description: "changed through the API" })
                .expect(409);
            expect(changed.body.message).toContain(
                `KeyChain '${keyChainId}' is file-managed`,
            );
            await auth(api().delete(path(keyChainId))).expect(409);

            const stored = await auth(
                api().get(`/key-chain/${keyChainId}`),
            ).expect(200);
            expect(stored.body.description).not.toBe("changed through the API");
        },
    );

    test.each(["Import", "config-bundles-backup"])(
        "refuses to change or delete a file-managed key chain with the ID %s",
        async (id) => {
            // The name of a route is no reserved ID.
            await auth(api().post("/key-chain/import"))
                .send({
                    id,
                    key: generateKeyPairSync("ec", {
                        namedCurve: "P-256",
                    }).privateKey.export({ format: "jwk" }),
                    usageType: "access",
                })
                .expect(201);
            await app.get(ConfigOwnershipService).markApplied({
                tenantId: TENANT,
                kind: "KeyChain",
                resourceId: id,
                ownership: "file-managed",
                source: `key-chains/${id}.json`,
            });

            for (const path of [`/key-chain/${id}`, `/Key-Chain/${id}`]) {
                await auth(api().put(path))
                    .send({ description: "changed through the API" })
                    .expect(409);
                await auth(api().delete(path)).expect(409);
            }
            await auth(api().get(`/key-chain/${id}`)).expect(200);
        },
    );

    test("a resource named like a route of another kind does not reach another tenant", async () => {
        const config = app.get(ConfigService);
        const victim = "route-case-victim";
        await getTenantAdminToken(
            app,
            config.getOrThrow<string>("AUTH_CLIENT_ID"),
            config.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            victim,
        );
        const ownership = app.get(ConfigOwnershipService);
        await ownership.markApplied({
            tenantId: victim,
            kind: "KeyChain",
            resourceId: "signing",
            ownership: "file-managed",
            source: "key-chains/signing.json",
        });
        // A key chain of this tenant whose path ends like the tenant route.
        await auth(api().post("/key-chain/import"))
            .send({
                id: "tenant",
                key: generateKeyPairSync("ec", {
                    namedCurve: "P-256",
                }).privateKey.export({ format: "jwk" }),
                usageType: "access",
            })
            .expect(201);

        // The body names the other tenant; the route takes none from it.
        await auth(api().delete("/key-chain/tenant"))
            .send({ id: victim })
            .expect(204);

        await expect(
            ownership.get(victim, "KeyChain", "signing"),
        ).resolves.toMatchObject({ ownership: "file-managed" });
        // Recorded as a deleted key chain of the caller's tenant.
        expect(
            (await ownership.listKind(TENANT, "KeyChain")).map(
                (entry) => entry.resourceId,
            ),
        ).not.toContain("tenant");
    });

    test.each([
        ["a list", (id: string) => [id]],
        ["an object", (id: string) => ({ id })],
    ])(
        "refuses an import whose ID is %s, which names no resource",
        async (_name, id) => {
            // Such a body passes the file-managed check unrecognised; validation
            // must refuse it before anything is written.
            const ownership = app.get(ConfigOwnershipService);
            const before = await ownership.get(TENANT, "KeyChain", keyChainId);

            await auth(api().post("/key-chain/import"))
                .send({
                    id: id(keyChainId),
                    key: generateKeyPairSync("ec", {
                        namedCurve: "P-256",
                    }).privateKey.export({ format: "jwk" }),
                    usageType: "access",
                })
                .expect(400);

            await expect(
                ownership.get(TENANT, "KeyChain", keyChainId),
            ).resolves.toMatchObject({
                ownership: before.ownership,
                generation: before.generation,
            });
        },
    );

    test("records a change through a path in another spelling for the resource", async () => {
        const ownership = app.get(ConfigOwnershipService);
        // A key chain of its own, so the refusals above do not depend on it.
        const created = await auth(api().post("/key-chain"))
            .send({ type: KeyChainType.Standalone, usageType: "access" })
            .expect(201);
        const keyChainId: string = created.body.id;
        const before = await ownership.get(TENANT, "KeyChain", keyChainId);

        await auth(api().put(`/Key-Chain/${encoded(keyChainId)}`))
            .send({ description: "changed after detaching" })
            .expect(204);

        // Counted as a change of this key chain, not of one named by the
        // path as it was written.
        await expect(
            ownership.get(TENANT, "KeyChain", keyChainId),
        ).resolves.toMatchObject({
            generation: before.generation + 1,
        });
        expect(
            (await ownership.list(TENANT)).map((entry) => entry.resourceId),
        ).not.toContain(encoded(keyChainId));
    });
});
