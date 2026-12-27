import { automaticStatusChange } from "./domain/status-change.js";
import "reflect-metadata";
import { Sign1 } from "@owf/cose";
import { StatusList } from "@owf/token-status-list";
import * as x509 from "@peculiar/x509";
import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ClientEntity } from "../../auth/client/entities/client.entity.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import { initializeEncryptionTransformer } from "../../platform/data-encryption/encrypted-column.transformer.js";
import { MAX_STATUS_LIST_CAPACITY } from "../../shared/domain/status-list-capacity.js";
import { freeStatusIndexes } from "./domain/free-status-indexes.js";
import type { StatusChangeContext } from "./domain/status-change.js";
import { StatusListValuesOutOfRange } from "./domain/status-value.js";
import { ActiveCredentialSlot } from "./entities/active-credential-slot.entity.js";
import { CredentialWalletUnit } from "./entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "./entities/status-list.entity.js";
import { StatusMapping } from "./entities/status-mapping.entity.js";
import {
    STATUS_LIST_TOKENS_SIGNED,
    StatusListService,
} from "./status-list.service.js";

/** A status change through the API, by a client. */
const API_CHANGE: StatusChangeContext = {
    cause: "api",
    actor: { type: "client", id: "client-1" },
};

describe("StatusListService SQLite concurrency", () => {
    let dataSource: DataSource;
    let service: StatusListService;

    beforeEach(async () => {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [
                ClientEntity,
                TenantEntity,
                StatusListEntity,
                StatusMapping,
                ActiveCredentialSlot,
                CredentialWalletUnit,
            ],
            synchronize: true,
        });
        await dataSource.initialize();

        const orchestrator = { register: vi.fn() };

        service = new StatusListService(
            {
                publicUrl: "https://issuer.example",
                statusCapacity: 4,
                statusBits: 1,
            },
            {} as never,
            {} as never,
            dataSource,
            dataSource.getRepository(StatusMapping),
            dataSource.getRepository(StatusListEntity),
            dataSource.getRepository(TenantEntity),
            {} as never,
            {} as never,
            orchestrator as never,
            dataSource.getRepository(ActiveCredentialSlot),
            {} as never,
            dataSource.getRepository(CredentialWalletUnit),
        );

        await dataSource.getRepository(TenantEntity).save({
            id: "tenant-1",
            name: "Tenant 1",
            status: "active",
        });
        await dataSource.getRepository(StatusListEntity).save({
            id: "list-1",
            tenantId: "tenant-1",
            credentialConfigurationId: null,
            elements: [0, 0],
            stack: [],
            allocationOrder: [0, 1],
            freeCount: 2,
            bits: 1,
        });
    });

    afterEach(async () => {
        await dataSource.destroy();
    });

    test("config binding updates preserve revoked entries and allocated indexes", async () => {
        const repository = dataSource.getRepository(StatusListEntity);
        await repository.update(
            { tenantId: "tenant-1", id: "list-1" },
            { elements: [1, 0], stack: [], allocationOrder: [1], freeCount: 1 },
        );
        await service.processStatusListConfig("tenant-1", {
            id: "list-1",
            capacity: 2,
            bits: 1,
            credentialConfigurationId: "new-binding",
        });
        const list = await repository.findOneByOrFail({
            tenantId: "tenant-1",
            id: "list-1",
        });
        expect(list.elements).toEqual([1, 0]);
        expect(freeStatusIndexes(list)).toEqual([1]);
        expect(list.credentialConfigurationId).toBe("new-binding");
    });

    test("records an imported list's tokens as imported", async () => {
        const regenerate = vi.fn().mockResolvedValue(undefined);
        Object.assign(service as object, { regenerateListTokens: regenerate });
        await service.processStatusListConfig("tenant-1", {
            id: "list-imported",
            capacity: 2,
            bits: 1,
        });
        expect(regenerate).toHaveBeenCalledWith(
            "tenant-1",
            "list-imported",
            "imported",
        );
    });

    test("refuses to reset an existing list's layout", async () => {
        await expect(
            service.processStatusListConfig("tenant-1", {
                id: "list-1",
                capacity: 100,
            }),
        ).rejects.toThrow("cannot change capacity or bits");
        await expect(
            service.processStatusListConfig("tenant-1", {
                id: "list-1",
                bits: 2,
            }),
        ).rejects.toThrow("cannot change capacity or bits");
        expect(
            (
                await dataSource
                    .getRepository(StatusListEntity)
                    .findOneByOrFail({ tenantId: "tenant-1", id: "list-1" })
            ).elements,
        ).toEqual([0, 0]);
    });

    test.each([0, 1.5, MAX_STATUS_LIST_CAPACITY + 1, Number.MAX_SAFE_INTEGER])(
        "refuses to import a new list with capacity %s before allocating it",
        async (capacity) => {
            await expect(
                service.processStatusListConfig("tenant-1", {
                    id: "list-2",
                    capacity,
                }),
            ).rejects.toMatchObject({ status: 400 });
            expect(
                await dataSource
                    .getRepository(StatusListEntity)
                    .findOneBy({ tenantId: "tenant-1", id: "list-2" }),
            ).toBeNull();
        },
    );

    test("refuses to import a new list sized by an oversized tenant default", async () => {
        await dataSource.getRepository(TenantEntity).update(
            { id: "tenant-1" },
            {
                statusListConfig: {
                    capacity: MAX_STATUS_LIST_CAPACITY + 1,
                },
            },
        );
        await expect(
            service.processStatusListConfig("tenant-1", { id: "list-2" }),
        ).rejects.toMatchObject({ status: 400 });
        expect(
            await dataSource
                .getRepository(StatusListEntity)
                .findOneBy({ tenantId: "tenant-1", id: "list-2" }),
        ).toBeNull();
    });

    test("keeps an allocation made while a binding update was validated", async () => {
        // Allocation writes only `freeCount` and keeps the version, so it does not
        // conflict with a binding update, and neither write loses the other.
        const repository = dataSource.getRepository(StatusListEntity);
        Object.assign(service, {
            certService: {
                find: async () => {
                    await service.createEntry(
                        { id: "session-1", tenantId: "tenant-1" } as never,
                        "config-1",
                    );
                    return {};
                },
            },
            regenerateListTokens: vi.fn().mockResolvedValue({}),
        });

        await service.updateList("tenant-1", "list-1", {
            keyChainId: "new-key",
        });

        const list = await repository.findOneByOrFail({
            tenantId: "tenant-1",
            id: "list-1",
        });
        expect(list.keyChainId).toBe("new-key");
        expect(freeStatusIndexes(list)).toHaveLength(1);
        const mappings = await dataSource
            .getRepository(StatusMapping)
            .findBy({ tenantId: "tenant-1", statusListId: "list-1" });
        expect(mappings.map((m) => m.index)).not.toContain(
            freeStatusIndexes(list)[0],
        );
        expect(mappings).toHaveLength(1);
    });

    test("warns when a credential that should follow its wallet unit has none to follow", async () => {
        const warn = vi.fn();
        Object.assign(service, { logger: { warn } });
        await service.createEntry(
            { id: "session-1", tenantId: "tenant-1" } as never,
            "config-1",
            { statusManagement: true, revokeWithWalletUnit: true },
        );
        expect(warn).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("is not revoked with its wallet unit"),
        );
        expect(
            await dataSource.getRepository(CredentialWalletUnit).find(),
        ).toEqual([]);
    });

    describe("releasing the entries of credentials that were not issued", () => {
        const session = { id: "session-1", tenantId: "tenant-1" } as never;

        async function allocate(sessionId = "session-1") {
            const { status } = await service.createEntry(
                { id: sessionId, tenantId: "tenant-1" } as never,
                "config-1",
            );
            return status.status_list;
        }

        test("deletes the mapping and its wallet unit links, and retires the index", async () => {
            const entry = await allocate();
            await dataSource.getRepository(CredentialWalletUnit).insert({
                tenantId: "tenant-1",
                statusListId: "list-1",
                index: entry.idx,
                attestationKind: "key",
                sessionId: "session-1",
                credentialConfigurationId: "config-1",
                walletUnitStatusUri: "https://wp.example/status",
                walletUnitStatusIdx: 3,
                walletUnitCertificates: [],
            });

            await service.releaseUnissuedEntries(session, [entry]);

            expect(
                await dataSource.getRepository(StatusMapping).find(),
            ).toEqual([]);
            expect(
                await dataSource.getRepository(CredentialWalletUnit).find(),
            ).toEqual([]);
            const list = await dataSource
                .getRepository(StatusListEntity)
                .findOneByOrFail({ id: "list-1", tenantId: "tenant-1" });
            // Not given to another credential.
            expect(freeStatusIndexes(list)).not.toContain(entry.idx);
            expect(freeStatusIndexes(list)).toHaveLength(1);
        });

        test("leaves the entries of other sessions alone", async () => {
            const other = await allocate("session-2");

            await service.releaseUnissuedEntries(session, [other]);

            const mappings = await dataSource
                .getRepository(StatusMapping)
                .find();
            expect(mappings).toHaveLength(1);
            expect(mappings[0]).toMatchObject({
                sessionId: "session-2",
                index: other.idx,
            });
        });

        test("never throws; a failed release is logged", async () => {
            const entry = await allocate();
            vi.spyOn(dataSource, "transaction").mockRejectedValue(
                new Error("database down"),
            );
            const logged = vi
                .spyOn(
                    (service as unknown as { logger: { error: () => void } })
                        .logger,
                    "error",
                )
                .mockImplementation(() => undefined);

            await expect(
                service.releaseUnissuedEntries(session, [entry]),
            ).resolves.toBeUndefined();
            expect(logged).toHaveBeenCalledWith(
                expect.stringContaining("database down"),
            );
        });
    });

    test("allocates an entry without unsupported pessimistic locks", async () => {
        const payload = await service.createEntry(
            { id: "session-1", tenantId: "tenant-1" } as never,
            "config-1",
        );

        expect(payload.status.status_list.uri).toBe(
            "https://issuer.example/issuers/tenant-1/status-management/status-list/list-1",
        );
        expect([0, 1]).toContain(payload.status.status_list.idx);

        const list = await dataSource
            .getRepository(StatusListEntity)
            .findOneByOrFail({ id: "list-1", tenantId: "tenant-1" });
        expect(freeStatusIndexes(list)).toHaveLength(1);
        // Allocation does not touch the values, so it keeps the version that
        // guards them and the tokens signed from them.
        expect(list.version).toBe(1);

        const mappings = await dataSource.getRepository(StatusMapping).find();
        expect(mappings).toHaveLength(1);
        expect(mappings[0].index).toBe(payload.status.status_list.idx);
    });

    test("does not cache tokens generated from a stale entity version", async () => {
        const repository = dataSource.getRepository(StatusListEntity);
        const snapshot = await repository.findOneByOrFail({
            id: "list-1",
            tenantId: "tenant-1",
        });

        Object.assign(service as object, {
            statusListConfigService: {
                getEffectiveConfig: vi.fn().mockResolvedValue({
                    ttl: 300,
                    enableAggregation: false,
                }),
            },
            certService: {
                find: vi.fn().mockResolvedValue({
                    keyId: "status-list-key",
                    crt: [],
                }),
                getLeafCertBase64: vi.fn().mockReturnValue(["MAA="]),
                validityEnd: vi.fn().mockReturnValue(undefined),
            },
            keyChainService: {
                getSigningAlg: vi.fn().mockResolvedValue("ES256"),
                getPublicKey: vi.fn().mockResolvedValue({ kty: "EC" }),
                signBytes: vi.fn().mockImplementation(async () => {
                    await repository.update(
                        {
                            id: snapshot.id,
                            tenantId: snapshot.tenantId,
                            version: snapshot.version,
                        },
                        {
                            elements: [1, 0],
                            version: () => "version + 1",
                        },
                    );
                    return Uint8Array.of(1);
                }),
            },
            signStatusListCwt: vi.fn().mockResolvedValue(Uint8Array.of(1)),
        });

        await expect(
            service.createListJWT(snapshot, "refreshed"),
        ).resolves.toBe(false);

        const current = await repository.findOneByOrFail({
            id: snapshot.id,
            tenantId: snapshot.tenantId,
        });
        expect(current.elements).toEqual([1, 0]);
        expect(current.version).toBe(snapshot.version + 1);
        expect(current.jwt).toBeNull();
        expect(current.cwt).toBeNull();
    });

    test("keeps tokens signed while an entry was allocated", async () => {
        const repository = dataSource.getRepository(StatusListEntity);
        const snapshot = await repository.findOneByOrFail({
            id: "list-1",
            tenantId: "tenant-1",
        });

        Object.assign(service as object, {
            statusListConfigService: {
                getEffectiveConfig: vi.fn().mockResolvedValue({
                    ttl: 300,
                    enableAggregation: false,
                }),
            },
            certService: {
                find: vi.fn().mockResolvedValue({
                    keyId: "status-list-key",
                    crt: [],
                }),
                getLeafCertBase64: vi.fn().mockReturnValue(["MAA="]),
                validityEnd: vi.fn().mockReturnValue(undefined),
            },
            keyChainService: {
                getSigningAlg: vi.fn().mockResolvedValue("ES256"),
                getPublicKey: vi.fn().mockResolvedValue({ kty: "EC" }),
                signBytes: vi.fn().mockImplementation(async () => {
                    await service.createEntry(
                        { id: "session-1", tenantId: "tenant-1" } as never,
                        "config-1",
                    );
                    return Uint8Array.of(1);
                }),
            },
            signStatusListCwt: vi.fn().mockResolvedValue(Uint8Array.of(1)),
        });

        await expect(
            service.createListJWT(snapshot, "refreshed"),
        ).resolves.toBe(true);

        const current = await repository.findOneByOrFail({
            id: snapshot.id,
            tenantId: snapshot.tenantId,
        });
        expect(freeStatusIndexes(current)).toHaveLength(1);
        expect(current.jwt).toEqual(expect.any(String));
    });

    describe("recording each publication", () => {
        const record = vi.fn();

        const signWith = (signBytes: () => Promise<Uint8Array>) =>
            Object.assign(service as object, {
                publicationHistory: { record },
                statusListConfigService: {
                    getEffectiveConfig: vi.fn().mockResolvedValue({
                        ttl: 300,
                        enableAggregation: false,
                    }),
                },
                certService: {
                    find: vi.fn().mockResolvedValue({
                        keyId: "status-list-key",
                        crt: [],
                    }),
                    getLeafCertBase64: vi.fn().mockReturnValue(["MAA="]),
                    validityEnd: vi.fn().mockReturnValue(undefined),
                },
                keyChainService: {
                    getSigningAlg: vi.fn().mockResolvedValue("ES256"),
                    getPublicKey: vi.fn().mockResolvedValue({ kty: "EC" }),
                    signBytes: vi.fn().mockImplementation(signBytes),
                },
                signStatusListCwt: vi
                    .fn()
                    .mockResolvedValue(Uint8Array.of(7, 8, 9)),
            });

        beforeEach(() => {
            record.mockReset().mockResolvedValue(undefined);
        });

        test("records the stored tokens, the version they were signed from and why", async () => {
            const repository = dataSource.getRepository(StatusListEntity);
            const snapshot = await repository.findOneByOrFail({
                id: "list-1",
                tenantId: "tenant-1",
            });
            signWith(async () => Uint8Array.of(1));

            await expect(
                service.createListJWT(snapshot, "status_changed"),
            ).resolves.toBe(true);

            const stored = await repository.findOneByOrFail({
                id: "list-1",
                tenantId: "tenant-1",
            });
            expect(record).toHaveBeenCalledTimes(1);
            const [publication] = record.mock.calls[0];
            expect(publication).toMatchObject({
                tenantId: "tenant-1",
                statusListId: "list-1",
                uri: "https://issuer.example/issuers/tenant-1/status-management/status-list/list-1",
                trigger: "status_changed",
                listVersion: snapshot.version,
                ttl: 300,
            });
            expect(publication.exp - publication.iat).toBe(300);
            // The tokens recorded are the tokens served.
            expect(publication.jwt).toBe(stored.jwt);
            expect(Buffer.from(publication.cwt).toString("base64url")).toBe(
                stored.cwt,
            );
        });

        test("records nothing for tokens that were not stored", async () => {
            const repository = dataSource.getRepository(StatusListEntity);
            const snapshot = await repository.findOneByOrFail({
                id: "list-1",
                tenantId: "tenant-1",
            });
            signWith(async () => {
                await repository.update(
                    { id: "list-1", tenantId: "tenant-1" },
                    { elements: [1, 0], version: () => "version + 1" },
                );
                return Uint8Array.of(1);
            });

            await expect(
                service.createListJWT(snapshot, "refreshed"),
            ).resolves.toBe(false);
            expect(record).not.toHaveBeenCalled();
        });
    });

    test("allocates concurrently without transaction conflicts", async () => {
        // SQLite hands every query runner the same connection, so two
        // transactions opened at once collide and the failure surfaces as
        // "cannot rollback - no transaction is active". Allocation is
        // serialised on such drivers; this asserts concurrent callers still
        // each get a distinct index.
        await dataSource.getRepository(StatusListEntity).update(
            { id: "list-1", tenantId: "tenant-1" },
            {
                elements: [0, 0, 0, 0],
                stack: [],
                allocationOrder: [0, 1, 2, 3],
                freeCount: 4,
            },
        );

        const results = await Promise.all([
            service.createEntry(
                { id: "session-a", tenantId: "tenant-1" } as never,
                "config-1",
            ),
            service.createEntry(
                { id: "session-b", tenantId: "tenant-1" } as never,
                "config-1",
            ),
            service.createEntry(
                { id: "session-c", tenantId: "tenant-1" } as never,
                "config-1",
            ),
        ]);

        const indices = results.map((result) => result.status.status_list.idx);
        expect(new Set(indices).size).toBe(3);

        const mappings = await dataSource
            .getRepository(StatusMapping)
            .findBy({ tenantId: "tenant-1" });
        expect(mappings).toHaveLength(3);
    });

    test("allocates concurrently when a new list must be created", async () => {
        Object.assign(service as object, {
            statusListConfigService: {
                getEffectiveConfig: vi.fn().mockResolvedValue({
                    ttl: 300,
                    enableAggregation: false,
                }),
            },
            certService: {
                find: vi.fn().mockResolvedValue({
                    keyId: "status-list-key",
                    crt: [],
                }),
                getLeafCertBase64: vi.fn().mockReturnValue(["MAA="]),
                validityEnd: vi.fn().mockReturnValue(undefined),
            },
            keyChainService: {
                getSigningAlg: vi.fn().mockResolvedValue("ES256"),
                getPublicKey: vi.fn().mockResolvedValue({ kty: "EC" }),
                signBytes: vi.fn().mockResolvedValue(Uint8Array.of(1)),
            },
            signStatusListCwt: vi.fn().mockResolvedValue(Uint8Array.of(1)),
        });
        await dataSource
            .getRepository(StatusListEntity)
            .update(
                { id: "list-1", tenantId: "tenant-1" },
                { stack: [], allocationOrder: [], freeCount: 0 },
            );

        const results = await Promise.all([
            service.createEntry(
                { id: "session-a", tenantId: "tenant-1" } as never,
                "config-1",
            ),
            service.createEntry(
                { id: "session-b", tenantId: "tenant-1" } as never,
                "config-1",
            ),
        ]);

        const indices = results.map((result) => result.status.status_list.idx);
        expect(new Set(indices).size).toBe(2);

        const lists = await dataSource
            .getRepository(StatusListEntity)
            .findBy({ tenantId: "tenant-1" });
        expect(lists).toHaveLength(2);
    });

    test("concurrent status updates to different indices are both kept", async () => {
        await dataSource.getRepository(StatusListEntity).update(
            { id: "list-1", tenantId: "tenant-1" },
            {
                elements: [0, 0, 0, 0],
                stack: [],
                allocationOrder: [2, 3],
                freeCount: 2,
            },
        );
        await dataSource.getRepository(StatusMapping).insert([
            {
                tenantId: "tenant-1",
                sessionId: "x",
                statusListId: "list-1",
                index: 0,
                list: "https://issuer.example/issuers/tenant-1/status-management/status-list/list-1",
                credentialConfigurationId: "config-1",
            },
            {
                tenantId: "tenant-1",
                sessionId: "y",
                statusListId: "list-1",
                index: 1,
                list: "https://issuer.example/issuers/tenant-1/status-management/status-list/list-1",
                credentialConfigurationId: "config-1",
            },
        ]);
        Object.assign(service as object, {
            statusListConfigService: {
                getEffectiveConfig: vi.fn().mockResolvedValue({
                    immediateUpdate: false,
                }),
            },
        });

        await Promise.all([
            service.updateStatus(
                {
                    sessionId: "x",
                    credentialConfigurationId: "config-1",
                    status: 1,
                } as never,
                "tenant-1",
                undefined,
                API_CHANGE,
            ),
            service.updateStatus(
                {
                    sessionId: "y",
                    credentialConfigurationId: "config-1",
                    status: 1,
                } as never,
                "tenant-1",
                undefined,
                API_CHANGE,
            ),
        ]);

        const list = await dataSource
            .getRepository(StatusListEntity)
            .findOneByOrFail({ id: "list-1", tenantId: "tenant-1" });
        expect(list.elements).toEqual([1, 1, 0, 0]);
    });

    test("changes no status of a credential configuration outside the caller's limit", async () => {
        await dataSource.getRepository(StatusListEntity).update(
            { id: "list-1", tenantId: "tenant-1" },
            {
                elements: [0, 0, 0, 0],
                stack: [],
                allocationOrder: [2, 3],
                freeCount: 2,
            },
        );
        const entry = (index: number, credentialConfigurationId: string) => ({
            tenantId: "tenant-1",
            // No session row: status entries outlive their session.
            sessionId: "cleaned-up-session",
            statusListId: "list-1",
            index,
            list: "https://issuer.example/issuers/tenant-1/status-management/status-list/list-1",
            credentialConfigurationId,
        });
        await dataSource
            .getRepository(StatusMapping)
            .insert([entry(0, "pid"), entry(1, "mdl")]);
        Object.assign(service as object, {
            statusListConfigService: {
                getEffectiveConfig: vi.fn().mockResolvedValue({
                    immediateUpdate: false,
                }),
            },
        });
        const update = (credentialConfigurationId?: string) =>
            ({
                sessionId: "cleaned-up-session",
                credentialConfigurationId,
                status: 1,
            }) as never;
        const elements = async () =>
            (
                await dataSource
                    .getRepository(StatusListEntity)
                    .findOneByOrFail({ id: "list-1", tenantId: "tenant-1" })
            ).elements;

        // The whole session and the other configuration are outside the limit.
        await expect(
            service.updateStatus(update(), "tenant-1", ["pid"], API_CHANGE),
        ).rejects.toThrow("No status mapping found");
        await expect(
            service.updateStatus(
                update("mdl"),
                "tenant-1",
                ["pid"],
                API_CHANGE,
            ),
        ).rejects.toThrow("No status mapping found");
        expect(await elements()).toEqual([0, 0, 0, 0]);

        await service.updateStatus(
            update("pid"),
            "tenant-1",
            ["pid"],
            API_CHANGE,
        );
        expect(await elements()).toEqual([1, 0, 0, 0]);

        // An empty list allows no configuration.
        await expect(
            service.updateStatus(update("pid"), "tenant-1", [], API_CHANGE),
        ).rejects.toThrow("No status mapping found");
        expect(await elements()).toEqual([1, 0, 0, 0]);

        // Null is no limit.
        await service.updateStatus(update(), "tenant-1", null, API_CHANGE);
        expect(await elements()).toEqual([1, 1, 0, 0]);
    });

    describe("allocating without rewriting the index order", () => {
        const allocate = (session: string) =>
            service.createEntry(
                { id: session, tenantId: "tenant-1" } as never,
                "config-1",
            );
        const stored = () =>
            dataSource.getRepository(StatusListEntity).findOneByOrFail({
                tenantId: "tenant-1",
                id: "list-1",
            });

        beforeEach(async () => {
            await dataSource.getRepository(StatusListEntity).update(
                { tenantId: "tenant-1", id: "list-1" },
                {
                    elements: [0, 0, 0, 0],
                    stack: [],
                    allocationOrder: [2, 0, 3, 1],
                    freeCount: 3,
                },
            );
        });

        test("hands out the last free index and only lowers the count", async () => {
            const first = await allocate("session-1");
            const second = await allocate("session-2");

            // Position 3 (index 1) was handed out before; 3 and 0 are next.
            expect(
                [first, second].map((entry) => entry.status.status_list.idx),
            ).toEqual([3, 0]);
            const list = await stored();
            expect(list.allocationOrder).toEqual([2, 0, 3, 1]);
            expect(list.freeCount).toBe(1);
            expect(freeStatusIndexes(list)).toEqual([2]);
        });

        test("neither reads nor writes the whole index order", async () => {
            const statements: string[] = [];
            const spy = vi
                .spyOn(dataSource.logger, "logQuery")
                .mockImplementation((query: string) => {
                    statements.push(query);
                });
            try {
                await allocate("session-1");
            } finally {
                spy.mockRestore();
            }

            const touching = statements.filter((query) =>
                /"stack"|"allocationOrder"/.test(query),
            );
            // The one statement that names the column picks single entries.
            expect(touching).toHaveLength(1);
            expect(touching[0]).toMatch(
                /json_extract\("allocationOrder", '\$\[2\]'\)/,
            );
            expect(
                statements.filter((query) =>
                    /^\s*UPDATE "status_list_entity"/i.test(query),
                ),
            ).toEqual([expect.stringMatching(/SET "freeCount" = /)]);
        });

        test("uses another list once the free ones are handed out", async () => {
            await allocate("session-1");
            await allocate("session-2");
            await allocate("session-3");
            expect((await stored()).freeCount).toBe(0);
            Object.assign(service, {
                insertNewList: vi.fn(async () => {
                    await dataSource.getRepository(StatusListEntity).save({
                        id: "list-2",
                        tenantId: "tenant-1",
                        credentialConfigurationId: null,
                        elements: [0],
                        stack: [],
                        allocationOrder: [0],
                        freeCount: 1,
                        bits: 1,
                    });
                    return { id: "list-2", order: [0] };
                }),
                regenerateListTokens: vi.fn(async () =>
                    dataSource.getRepository(StatusListEntity).findOneByOrFail({
                        tenantId: "tenant-1",
                        id: "list-2",
                    }),
                ),
            });

            const entry = await allocate("session-4");

            expect(entry.status.status_list.uri).toContain("list-2");
            // The handed-out indexes of the first list are not given again.
            expect((await stored()).freeCount).toBe(0);
        });

        describe("a list written by an instance of an earlier release", () => {
            // That release keeps the free indexes in `stack` and knows
            // neither the order column nor the count.
            beforeEach(async () => {
                await dataSource.getRepository(StatusListEntity).update(
                    { tenantId: "tenant-1", id: "list-1" },
                    {
                        stack: [2, 0, 3],
                        allocationOrder: null,
                        freeCount: null,
                    },
                );
            });

            test("is taken over when it is chosen, so that release finds nothing left to take", async () => {
                const entry = await allocate("session-1");

                expect(entry.status.status_list.idx).toBe(3);
                const list = await stored();
                expect(list.stack).toEqual([]);
                expect(list.allocationOrder).toEqual([2, 0, 3]);
                expect(list.freeCount).toBe(2);
            });

            test("is passed over when it has no free index left", async () => {
                await dataSource
                    .getRepository(StatusListEntity)
                    .update(
                        { tenantId: "tenant-1", id: "list-1" },
                        { stack: [] },
                    );
                await dataSource.getRepository(StatusListEntity).save({
                    id: "list-2",
                    tenantId: "tenant-1",
                    credentialConfigurationId: null,
                    elements: [0],
                    stack: [],
                    allocationOrder: [0],
                    freeCount: 1,
                    bits: 1,
                    createdAt: new Date(Date.now() + 60_000),
                });

                const entry = await allocate("session-1");

                expect(entry.status.status_list.uri).toContain("list-2");
                expect((await stored()).freeCount).toBe(0);
            });
        });

        test("refuses a count that points past the stored order", async () => {
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { tenantId: "tenant-1", id: "list-1" },
                    { allocationOrder: [2], freeCount: 3 },
                );

            await expect(allocate("session-1")).rejects.toThrow(
                "Status list has no free index at position 2",
            );
            expect((await stored()).freeCount).toBe(3);
        });

        test("refuses an entry of the order that is not an index", async () => {
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { tenantId: "tenant-1", id: "list-1" },
                    { allocationOrder: ["x"] as never, freeCount: 1 },
                );

            await expect(allocate("session-1")).rejects.toThrow(
                "Status list has no free index at position 0",
            );
            expect((await stored()).freeCount).toBe(1);
        });

        test("takes several indexes at once, the last free one first", async () => {
            const entries = await (
                service as unknown as {
                    allocateEntries(
                        options: object,
                    ): Promise<{ index: number }[]>;
                }
            ).allocateEntries({
                tenantId: "tenant-1",
                sessionId: "session-1",
                credentialConfigurationId: "config-1",
                count: 2,
            });

            expect(entries.map((entry) => entry.index)).toEqual([3, 0]);
            expect((await stored()).freeCount).toBe(1);
        });

        test("chooses again when the list was bound elsewhere before its index was read", async () => {
            const repository = dataSource.getRepository(StatusListEntity);
            const internals = service as unknown as {
                findAvailableListForAllocation(
                    ...args: unknown[]
                ): Promise<unknown>;
            };
            const find =
                internals.findAvailableListForAllocation.bind(internals);
            const choose = vi
                .spyOn(internals, "findAvailableListForAllocation")
                .mockImplementation(async (...args: unknown[]) => {
                    const found = await find(...args);
                    if (choose.mock.calls.length === 1) {
                        // SQLite has one connection, so this write is part
                        // of the allocation's transaction and is undone
                        // with it.
                        await repository.update(
                            { tenantId: "tenant-1", id: "list-1" },
                            { credentialConfigurationId: "other-config" },
                        );
                    }
                    return found;
                });

            const entry = await allocate("session-1");

            // The first choice no longer matched when its index was read,
            // so nothing was taken from it and the allocation ran again.
            expect(choose).toHaveBeenCalledTimes(2);
            expect(entry.status.status_list.idx).toBe(3);
            expect((await stored()).freeCount).toBe(2);
        });
    });

    describe("reading status lists without their entries", () => {
        /**
         * The SELECT statements the service runs while `action` executes.
         * `elements` and `stack` hold one number per entry, so the hot read
         * paths must not transfer and parse them.
         */
        async function selectsDuring(action: () => Promise<unknown>) {
            const statements: string[] = [];
            const spy = vi
                .spyOn(dataSource.logger, "logQuery")
                .mockImplementation((query: string) => {
                    if (/^\s*SELECT/i.test(query)) statements.push(query);
                });
            try {
                await action();
            } finally {
                spy.mockRestore();
            }
            return statements;
        }

        beforeEach(async () => {
            await dataSource.getRepository(StatusListEntity).update(
                { tenantId: "tenant-1", id: "list-1" },
                {
                    jwt: "cached.status.jwt",
                    cwt: Buffer.from([0xa0]).toString("base64url"),
                    expiresAt: new Date(Date.now() + 3_600_000),
                },
            );
        });

        test("serves a cached JWT without loading the entries", async () => {
            let jwt: string | undefined;
            const statements = await selectsDuring(async () => {
                jwt = await service.getListJwt("tenant-1", "list-1");
            });

            expect(jwt).toBe("cached.status.jwt");
            expect(statements).toHaveLength(1);
            expect(statements[0]).toMatch(/"jwt"/);
            expect(statements[0]).not.toMatch(/"elements"|"stack"/);
        });

        test("serves a cached CWT without loading the entries", async () => {
            let cwt: Uint8Array | undefined;
            const statements = await selectsDuring(async () => {
                cwt = await service.getListCwt("tenant-1", "list-1");
            });

            expect(cwt).toEqual(Uint8Array.from([0xa0]));
            expect(statements).toHaveLength(1);
            expect(statements[0]).toMatch(/"cwt"/);
            expect(statements[0]).not.toMatch(/"elements"|"stack"/);
        });

        test("reports an unknown list as not found", async () => {
            await expect(
                service.getListJwt("tenant-1", "missing"),
            ).rejects.toMatchObject({ status: 404 });
            await expect(
                service.getListCwt("tenant-1", "missing"),
            ).rejects.toMatchObject({ status: 404 });
        });

        test("does not serve a list of another tenant", async () => {
            await dataSource.getRepository(TenantEntity).save({
                id: "tenant-2",
                name: "Tenant 2",
                status: "active",
            });
            await expect(
                service.getListJwt("tenant-2", "list-1"),
            ).rejects.toMatchObject({ status: 404 });
            await expect(
                service.getListCwt("tenant-2", "list-1"),
            ).rejects.toMatchObject({ status: 404 });
        });

        test("lists the URIs in creation order without loading the entries", async () => {
            await dataSource.getRepository(StatusListEntity).save({
                id: "list-0",
                tenantId: "tenant-1",
                credentialConfigurationId: null,
                elements: [0],
                stack: [],
                allocationOrder: [0],
                freeCount: 1,
                bits: 1,
                createdAt: new Date(Date.now() + 60_000),
            });

            let uris: string[] = [];
            const statements = await selectsDuring(async () => {
                uris = await service.getStatusListUris("tenant-1");
            });

            expect(uris).toEqual([
                "https://issuer.example/issuers/tenant-1/status-management/status-list/list-1",
                "https://issuer.example/issuers/tenant-1/status-management/status-list/list-0",
            ]);
            expect(statements).toHaveLength(1);
            expect(statements[0]).toMatch(/"id"/);
            expect(statements[0]).not.toMatch(/"elements"|"stack"/);
        });

        /** Signing fakes, so expired tokens can be regenerated. */
        function fakeSigning() {
            Object.assign(service as object, {
                statusListConfigService: {
                    getEffectiveConfig: vi.fn().mockResolvedValue({
                        ttl: 300,
                        enableAggregation: false,
                    }),
                },
                certService: {
                    find: vi.fn().mockResolvedValue({
                        keyId: "status-list-key",
                        crt: [],
                    }),
                    getLeafCertBase64: vi.fn().mockReturnValue(["MAA="]),
                    validityEnd: vi.fn().mockReturnValue(undefined),
                },
                keyChainService: {
                    getSigningAlg: vi.fn().mockResolvedValue("ES256"),
                    getPublicKey: vi.fn().mockResolvedValue({ kty: "EC" }),
                    signBytes: vi.fn().mockResolvedValue(Uint8Array.of(1)),
                },
                signStatusListCwt: vi
                    .fn()
                    .mockResolvedValue(Uint8Array.of(0xb1)),
            });
        }

        test("regenerates an expired JWT instead of serving it", async () => {
            fakeSigning();
            const repository = dataSource.getRepository(StatusListEntity);
            await repository.update(
                { tenantId: "tenant-1", id: "list-1" },
                { expiresAt: new Date(Date.now() - 1000) },
            );

            const jwt = await service.getListJwt("tenant-1", "list-1");

            expect(jwt).not.toBe("cached.status.jwt");
            const list = await repository.findOneByOrFail({
                tenantId: "tenant-1",
                id: "list-1",
            });
            expect(list.jwt).toBe(jwt);
            expect(list.expiresAt!.getTime()).toBeGreaterThan(Date.now());
        });

        test("regenerates a missing CWT instead of failing", async () => {
            fakeSigning();
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { tenantId: "tenant-1", id: "list-1" },
                    { cwt: null as never },
                );

            const cwt = await service.getListCwt("tenant-1", "list-1");

            expect(cwt).toEqual(Uint8Array.of(0xb1));
        });

        test("allocates an entry without loading the list's values", async () => {
            let idx: number | undefined;
            const statements = await selectsDuring(async () => {
                const payload = await service.createEntry(
                    { id: "session-1", tenantId: "tenant-1" } as never,
                    "config-1",
                );
                idx = payload.status.status_list.idx;
            });

            const listReads = statements.filter((query) =>
                /FROM "status_list_entity"/.test(query),
            );
            expect(listReads.length).toBeGreaterThan(0);
            for (const query of listReads) {
                expect(query).not.toMatch(/"elements"|"jwt"|"cwt"/);
            }

            // The index comes off the stack; values and tokens stay as they were.
            expect(idx).toBe(1);
            const list = await dataSource
                .getRepository(StatusListEntity)
                .findOneByOrFail({ tenantId: "tenant-1", id: "list-1" });
            expect(freeStatusIndexes(list)).toEqual([0]);
            expect(list.elements).toEqual([0, 0]);
            expect(list.jwt).toBe("cached.status.jwt");
        });
    });

    describe("deleting a status list", () => {
        const mapping = (sessionId: string, index: number) => ({
            tenantId: "tenant-1",
            sessionId,
            statusListId: "list-1",
            index,
            list: "https://issuer.example/issuers/tenant-1/status-management/status-list/list-1",
            credentialConfigurationId: "pid",
        });

        test("deletes a list no credential uses", async () => {
            await service.deleteList("tenant-1", "list-1");

            expect(
                await dataSource
                    .getRepository(StatusListEntity)
                    .countBy({ tenantId: "tenant-1" }),
            ).toBe(0);
        });

        test.each([
            [1, "1 credential is using it"],
            [2, "2 credentials are using it"],
        ])(
            "refuses a list %i credential(s) use with 409",
            async (count, text) => {
                await dataSource
                    .getRepository(StatusMapping)
                    .save(
                        Array.from({ length: count }, (_, i) =>
                            mapping(`session-${i}`, i),
                        ),
                    );

                await expect(
                    service.deleteList("tenant-1", "list-1"),
                ).rejects.toMatchObject({
                    status: 409,
                    message: `Cannot delete status list list-1: ${text}`,
                });
                expect(
                    await dataSource
                        .getRepository(StatusListEntity)
                        .countBy({ tenantId: "tenant-1" }),
                ).toBe(1);
            },
        );
    });

    describe("status values wider than a list's bits per entry", () => {
        const mapping = (
            sessionId: string,
            statusListId: string,
            index: number,
            credentialConfigurationId: string,
        ) => ({
            tenantId: "tenant-1",
            sessionId,
            statusListId,
            index,
            list: `https://issuer.example/issuers/tenant-1/status-management/status-list/${statusListId}`,
            credentialConfigurationId,
        });

        const elementsOf = async (id: string) =>
            (
                await dataSource
                    .getRepository(StatusListEntity)
                    .findOneByOrFail({ id, tenantId: "tenant-1" })
            ).elements;

        const signBytes = vi.fn().mockResolvedValue(Uint8Array.of(1));

        beforeEach(async () => {
            signBytes.mockClear();
            await dataSource.getRepository(StatusListEntity).save({
                id: "list-2",
                tenantId: "tenant-1",
                credentialConfigurationId: null,
                elements: [0, 0],
                stack: [],
                allocationOrder: [],
                freeCount: 0,
                bits: 2,
            });
            Object.assign(service as object, {
                statusListConfigService: {
                    getEffectiveConfig: vi.fn().mockResolvedValue({
                        immediateUpdate: true,
                        ttl: 300,
                        enableAggregation: false,
                    }),
                },
                certService: {
                    find: vi.fn().mockResolvedValue({
                        keyId: "status-list-key",
                        crt: [],
                    }),
                    getLeafCertBase64: vi.fn().mockReturnValue(["MAA="]),
                    validityEnd: vi.fn().mockReturnValue(undefined),
                },
                keyChainService: {
                    getSigningAlg: vi.fn().mockResolvedValue("ES256"),
                    getPublicKey: vi.fn().mockResolvedValue({ kty: "EC" }),
                    signBytes,
                },
                signStatusListCwt: vi.fn().mockResolvedValue(Uint8Array.of(1)),
            });
        });

        test("rejects a suspension on a 1-bit list without changing any of the session's entries", async () => {
            // The wide list's entry comes first, so writing entry by entry
            // without checking every list up front would change it.
            await dataSource
                .getRepository(StatusMapping)
                .insert([
                    mapping("x", "list-2", 0, "config-wide"),
                    mapping("x", "list-1", 0, "config-narrow"),
                ]);

            await expect(
                service.updateStatus(
                    { sessionId: "x", status: 2 } as never,
                    "tenant-1",
                    undefined,
                    API_CHANGE,
                ),
            ).rejects.toMatchObject({
                status: 400,
                message:
                    "Status 2 (suspended) requires a status list with at least 2 bits per entry; list list-1 uses 1 bit.",
            });

            expect(await elementsOf("list-1")).toEqual([0, 0]);
            expect(await elementsOf("list-2")).toEqual([0, 0]);
            expect(signBytes).not.toHaveBeenCalled();
        });

        test("refuses to reinstate or suspend a revoked credential, changing no entry", async () => {
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { id: "list-2", tenantId: "tenant-1" },
                    { elements: [1, 0] },
                );
            // The still valid entry comes first, so writing entry by entry
            // without checking every entry up front would change it.
            await dataSource
                .getRepository(StatusMapping)
                .insert([
                    mapping("x", "list-1", 0, "config-narrow"),
                    mapping("x", "list-2", 0, "config-wide"),
                ]);

            for (const status of [0, 2]) {
                await expect(
                    service.updateStatus(
                        {
                            sessionId: "x",
                            credentialConfigurationId: "config-wide",
                            status,
                        } as never,
                        "tenant-1",
                        undefined,
                        API_CHANGE,
                    ),
                ).rejects.toMatchObject({ status: 409 });
            }
            await expect(
                service.updateStatus(
                    { sessionId: "x", status: 0 } as never,
                    "tenant-1",
                    undefined,
                    API_CHANGE,
                ),
            ).rejects.toMatchObject({
                status: 409,
                message:
                    "A revoked credential cannot be reinstated: revocation is final.",
            });

            expect(await elementsOf("list-1")).toEqual([0, 0]);
            expect(await elementsOf("list-2")).toEqual([1, 0]);
        });

        describe("signing certificate chain end", () => {
            const chainEndsIn = (seconds: number) =>
                Object.assign(
                    (service as unknown as { certService: object }).certService,
                    {
                        validityEnd: vi
                            .fn()
                            .mockReturnValue(
                                new Date(Date.now() + seconds * 1000),
                            ),
                    },
                );

            test("caps exp and ttl of the token at the end of the chain", async () => {
                chainEndsIn(60);

                const jwt = await service.getListJwt("tenant-1", "list-2");

                const payload = JSON.parse(
                    Buffer.from(jwt.split(".")[1], "base64url").toString(),
                );
                expect(payload.exp - payload.iat).toBeLessThanOrEqual(60);
                expect(payload.exp - payload.iat).toBeGreaterThan(0);
                expect(payload.ttl).toBe(payload.exp - payload.iat);
                const stored = await dataSource
                    .getRepository(StatusListEntity)
                    .findOneByOrFail({ id: "list-2", tenantId: "tenant-1" });
                expect(stored.expiresAt!.getTime()).toBeLessThanOrEqual(
                    Date.now() + 61_000,
                );
            });

            test("answers 503 to a fetch and signs nothing once the chain has expired", async () => {
                chainEndsIn(-60);

                await expect(
                    service.getListJwt("tenant-1", "list-2"),
                ).rejects.toMatchObject({ status: 503 });
                await expect(
                    service.getListCwt("tenant-1", "list-2"),
                ).rejects.toMatchObject({ status: 503 });
                expect(signBytes).not.toHaveBeenCalled();
            });

            test("still stores a status update once the chain has expired", async () => {
                chainEndsIn(-60);
                await dataSource
                    .getRepository(StatusMapping)
                    .insert([mapping("x", "list-2", 0, "config-wide")]);

                await service.updateStatus(
                    { sessionId: "x", status: 1 } as never,
                    "tenant-1",
                    undefined,
                    API_CHANGE,
                );

                expect(await elementsOf("list-2")).toEqual([1, 0]);
                expect(signBytes).not.toHaveBeenCalled();
            });
        });

        test("lifts a suspension", async () => {
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { id: "list-2", tenantId: "tenant-1" },
                    { elements: [0, 2] },
                );
            await dataSource
                .getRepository(StatusMapping)
                .insert([mapping("x", "list-2", 1, "config-wide")]);

            await service.updateStatus(
                {
                    sessionId: "x",
                    credentialConfigurationId: "config-wide",
                    status: 0,
                } as never,
                "tenant-1",
                undefined,
                API_CHANGE,
            );

            expect(await elementsOf("list-2")).toEqual([0, 0]);
        });

        test("stores a suspension on a list with 2 bits per entry", async () => {
            await dataSource
                .getRepository(StatusMapping)
                .insert([
                    mapping("x", "list-2", 1, "config-wide"),
                    mapping("x", "list-1", 0, "config-narrow"),
                ]);

            await service.updateStatus(
                {
                    sessionId: "x",
                    credentialConfigurationId: "config-wide",
                    status: 2,
                } as never,
                "tenant-1",
                undefined,
                API_CHANGE,
            );

            expect(await elementsOf("list-2")).toEqual([0, 2]);
            expect(await elementsOf("list-1")).toEqual([0, 0]);
        });

        test("guards the write itself, whichever caller asks for it", async () => {
            const setEntry = (
                service as unknown as {
                    setEntry: (
                        listId: string,
                        index: number,
                        value: number,
                        tenantId: string,
                    ) => Promise<void>;
                }
            ).setEntry.bind(service);

            await expect(
                setEntry("list-1", 1, 2, "tenant-1"),
            ).rejects.toMatchObject({ status: 400 });
            expect(await elementsOf("list-1")).toEqual([0, 0]);
        });

        test("refuses to encode a stored list holding values it cannot represent", async () => {
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { id: "list-1", tenantId: "tenant-1" },
                    { elements: [0, 2] },
                );
            const snapshot = await dataSource
                .getRepository(StatusListEntity)
                .findOneByOrFail({ id: "list-1", tenantId: "tenant-1" });

            await expect(
                service.createListJWT(snapshot, "refreshed"),
            ).rejects.toThrow(StatusListValuesOutOfRange);
            await expect(
                service.createListJWT(snapshot, "refreshed"),
            ).rejects.toThrow(
                "Status list list-1 stores values that do not fit its 1 bit per entry at index 1.",
            );
            expect(signBytes).not.toHaveBeenCalled();
        });

        test("reads the current status of each of a session's credentials", async () => {
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { id: "list-2", tenantId: "tenant-1" },
                    { elements: [2, 1] },
                );
            await dataSource
                .getRepository(StatusMapping)
                .insert([
                    mapping("x", "list-2", 1, "config-wide"),
                    mapping("x", "list-1", 0, "config-narrow"),
                    mapping("x", "list-2", 0, "config-wide"),
                    mapping("y", "list-1", 1, "config-narrow"),
                ]);

            await expect(
                service.getSessionStatus("tenant-1", "x"),
            ).resolves.toEqual([
                {
                    credentialConfigurationId: "config-narrow",
                    statusListId: "list-1",
                    index: 0,
                    status: 0,
                    bits: 1,
                },
                {
                    credentialConfigurationId: "config-wide",
                    statusListId: "list-2",
                    index: 0,
                    status: 2,
                    bits: 2,
                },
                {
                    credentialConfigurationId: "config-wide",
                    statusListId: "list-2",
                    index: 1,
                    status: 1,
                    bits: 2,
                },
            ]);
        });

        test("records when a session's status was last changed", async () => {
            await dataSource
                .getRepository(StatusMapping)
                .insert([
                    mapping("x", "list-2", 0, "config-wide"),
                    mapping("x", "list-1", 0, "config-narrow"),
                    mapping("y", "list-1", 1, "config-narrow"),
                ]);

            const before = Date.now();
            await service.updateStatus(
                { sessionId: "x", status: 1 } as never,
                "tenant-1",
                undefined,
                API_CHANGE,
            );
            const after = Date.now();

            const updated = await service.getSessionStatus("tenant-1", "x");
            expect(updated).toHaveLength(2);
            for (const entry of updated) {
                expect(entry.status).toBe(1);
                const at = Date.parse(entry.statusUpdatedAt ?? "");
                expect(at).toBeGreaterThanOrEqual(before - 1000);
                expect(at).toBeLessThanOrEqual(after + 1000);
            }
            const [untouched] = await service.getSessionStatus("tenant-1", "y");
            expect(untouched.statusUpdatedAt).toBeUndefined();
        });

        test("keeps the time of the last change for updates that change nothing or are rejected", async () => {
            await dataSource
                .getRepository(StatusMapping)
                .insert([mapping("x", "list-1", 0, "config-narrow")]);
            const statusUpdatedAt = async () =>
                (await service.getSessionStatus("tenant-1", "x"))[0]
                    .statusUpdatedAt;

            await service.updateStatus(
                { sessionId: "x", status: 0 } as never,
                "tenant-1",
                undefined,
                API_CHANGE,
            );
            expect(await statusUpdatedAt()).toBeUndefined();

            vi.useFakeTimers({ toFake: ["Date"] });
            try {
                vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
                await service.updateStatus(
                    { sessionId: "x", status: 1 } as never,
                    "tenant-1",
                    undefined,
                    API_CHANGE,
                );
                vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
                await service.updateStatus(
                    { sessionId: "x", status: 1 } as never,
                    "tenant-1",
                    undefined,
                    API_CHANGE,
                );
            } finally {
                vi.useRealTimers();
            }
            const revokedAt = await statusUpdatedAt();
            expect(revokedAt).toBe("2026-01-01T00:00:00.000Z");

            await expect(
                service.updateStatus(
                    { sessionId: "x", status: 0 } as never,
                    "tenant-1",
                    undefined,
                    API_CHANGE,
                ),
            ).rejects.toMatchObject({ status: 409 });
            expect(await statusUpdatedAt()).toBe(revokedAt);
        });

        test("reads no status for a session without status entries or of another tenant", async () => {
            await dataSource
                .getRepository(StatusMapping)
                .insert(mapping("x", "list-1", 0, "config-narrow"));

            await expect(
                service.getSessionStatus("tenant-1", "unknown"),
            ).resolves.toEqual([]);
            await expect(
                service.getSessionStatus("tenant-2", "x"),
            ).resolves.toEqual([]);
        });

        test("keeps an update that corrects an entry while other entries still prevent publishing", async () => {
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { id: "list-1", tenantId: "tenant-1" },
                    { elements: [2, 2] },
                );
            await dataSource
                .getRepository(StatusMapping)
                .insert(mapping("y", "list-1", 1, "config-narrow"));

            await service.updateStatus(
                { sessionId: "y", status: 1 } as never,
                "tenant-1",
                undefined,
                API_CHANGE,
            );

            expect(await elementsOf("list-1")).toEqual([2, 1]);
            expect(signBytes).not.toHaveBeenCalled();
        });

        test("reports stored values that do not fit with the sessions they belong to", async () => {
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { id: "list-1", tenantId: "tenant-1" },
                    { elements: [0, 2] },
                );
            await dataSource
                .getRepository(StatusListEntity)
                .update(
                    { id: "list-2", tenantId: "tenant-1" },
                    { elements: [2, 3] },
                );
            await dataSource
                .getRepository(StatusMapping)
                .insert(mapping("x", "list-1", 1, "config-narrow"));

            await expect(service.findOutOfRangeEntries()).resolves.toEqual([
                {
                    tenantId: "tenant-1",
                    listId: "list-1",
                    bits: 1,
                    entries: [
                        {
                            index: 1,
                            value: 2,
                            sessionId: "x",
                            credentialConfigurationId: "config-narrow",
                        },
                    ],
                },
            ]);
        });
    });

    test.each([
        0,
        -1,
        1.5,
        MAX_STATUS_LIST_CAPACITY + 1,
        Number.MAX_SAFE_INTEGER,
    ])("rejects capacity %s before allocating the list", async (capacity) => {
        await expect(
            service.createNewList("tenant-1", { capacity }),
        ).rejects.toMatchObject({ status: 400 });
    });
    describe("revoking a credential configuration's entries", () => {
        const regenerateListTokens = vi.fn().mockResolvedValue(undefined);

        const mapping = (
            tenantId: string,
            sessionId: string,
            statusListId: string,
            index: number,
            credentialConfigurationId: string,
        ) => ({
            tenantId,
            sessionId,
            statusListId,
            index,
            list: `https://issuer.example/issuers/${tenantId}/status-management/status-list/${statusListId}`,
            credentialConfigurationId,
        });

        const listOf = (tenantId: string, id: string) =>
            dataSource
                .getRepository(StatusListEntity)
                .findOneByOrFail({ id, tenantId });

        beforeEach(async () => {
            regenerateListTokens.mockClear();
            Object.assign(service as object, {
                statusListConfigService: {
                    getEffectiveConfig: vi
                        .fn()
                        .mockResolvedValue({ immediateUpdate: true }),
                },
                regenerateListTokens,
            });
            await dataSource.getRepository(TenantEntity).save({
                id: "tenant-2",
                name: "Tenant 2",
                status: "active",
            });
            const lists = dataSource.getRepository(StatusListEntity);
            await lists.update(
                { tenantId: "tenant-1", id: "list-1" },
                {
                    elements: [0, 0, 0, 1],
                    stack: [],
                    allocationOrder: [],
                    freeCount: 0,
                },
            );
            await lists.save([
                {
                    id: "list-2",
                    tenantId: "tenant-1",
                    credentialConfigurationId: null,
                    elements: [0, 2],
                    stack: [],
                    allocationOrder: [],
                    freeCount: 0,
                    bits: 2,
                },
                {
                    id: "list-1",
                    tenantId: "tenant-2",
                    credentialConfigurationId: null,
                    elements: [0, 0],
                    stack: [],
                    allocationOrder: [],
                    freeCount: 0,
                    bits: 1,
                },
            ]);
            await dataSource
                .getRepository(StatusMapping)
                .insert([
                    mapping("tenant-1", "a", "list-1", 0, "pid"),
                    mapping("tenant-1", "b", "list-1", 1, "mdl"),
                    mapping("tenant-1", "c", "list-1", 2, "pid"),
                    mapping("tenant-1", "d", "list-1", 3, "pid"),
                    mapping("tenant-1", "e", "list-2", 1, "pid"),
                    mapping("tenant-2", "f", "list-1", 0, "pid"),
                ]);
        });

        test("revokes only the tenant's entries of the configuration, once per list", async () => {
            const revoked = await service.revokeCredentialConfigurationEntries(
                "tenant-1",
                "pid",
            );

            // Index 3 of list-1 was revoked already; index 1 of list-2 was
            // suspended and is revoked now.
            expect(revoked).toBe(3);
            expect((await listOf("tenant-1", "list-1")).elements).toEqual([
                1, 0, 1, 1,
            ]);
            expect((await listOf("tenant-1", "list-2")).elements).toEqual([
                0, 1,
            ]);
            expect((await listOf("tenant-2", "list-1")).elements).toEqual([
                0, 0,
            ]);
            expect(regenerateListTokens).toHaveBeenCalledTimes(2);

            const updated = await dataSource.getRepository(StatusMapping).find({
                where: { tenantId: "tenant-1" },
                order: { sessionId: "ASC" },
            });
            expect(
                updated.map((entry) => [
                    entry.sessionId,
                    entry.statusUpdatedAt instanceof Date,
                ]),
            ).toEqual([
                ["a", true],
                ["b", false],
                ["c", true],
                ["d", false],
                ["e", true],
            ]);
        });

        test("finishes a call whose publication failed when it is repeated", async () => {
            regenerateListTokens.mockImplementation(
                async (_tenantId: string, listId: string) => {
                    if (listId === "list-2") throw new Error("signer down");
                },
            );
            await expect(
                service.revokeCredentialConfigurationEntries("tenant-1", "pid"),
            ).rejects.toThrow("signer down");
            expect((await listOf("tenant-1", "list-1")).elements).toEqual([
                1, 0, 1, 1,
            ]);

            regenerateListTokens.mockReset();
            regenerateListTokens.mockResolvedValue(undefined);
            // Everything is revoked by now; the lists are published anyway.
            expect(
                await service.revokeCredentialConfigurationEntries(
                    "tenant-1",
                    "pid",
                ),
            ).toBe(0);
            expect(
                regenerateListTokens.mock.calls.map(([, listId]) => listId),
            ).toEqual(expect.arrayContaining(["list-1", "list-2"]));
        });

        test("leaves publication to the list's TTL without immediate updates", async () => {
            Object.assign(service as object, {
                statusListConfigService: {
                    getEffectiveConfig: vi
                        .fn()
                        .mockResolvedValue({ immediateUpdate: false }),
                },
            });
            expect(
                await service.revokeCredentialConfigurationEntries(
                    "tenant-1",
                    "pid",
                ),
            ).toBe(3);
            expect(regenerateListTokens).not.toHaveBeenCalled();
        });

        test("revokes nothing for a configuration without entries", async () => {
            expect(
                await service.revokeCredentialConfigurationEntries(
                    "tenant-1",
                    "unknown",
                ),
            ).toBe(0);
            expect((await listOf("tenant-1", "list-1")).elements).toEqual([
                0, 0, 0, 1,
            ]);
        });
    });

    describe("the status of a sealed refresh grant's credentials", () => {
        const change = (status: number) =>
            service.updateStatus(
                { sessionId: "renewal-1", status } as never,
                "tenant-1",
                undefined,
                API_CHANGE,
            );

        beforeEach(async () => {
            Object.assign(service as object, {
                statusListConfigService: {
                    getEffectiveConfig: vi
                        .fn()
                        .mockResolvedValue({ immediateUpdate: true }),
                },
                regenerateListTokens: vi.fn().mockResolvedValue(undefined),
            });
            await service.createEntry(
                {
                    id: "renewal-1",
                    tenantId: "tenant-1",
                    refreshGrantId: "grant-1",
                } as never,
                "config-1",
            );
            await service.createEntry(
                { id: "other-1", tenantId: "tenant-1" } as never,
                "config-1",
            );
            // Room for suspensions.
            await dataSource
                .getRepository(StatusListEntity)
                .update({ id: "list-1", tenantId: "tenant-1" }, { bits: 2 });
        });

        test("records the grant at issuance and reads the entries a change left revoked or suspended", async () => {
            expect(
                (
                    await dataSource
                        .getRepository(StatusMapping)
                        .findOneByOrFail({
                            tenantId: "tenant-1",
                            sessionId: "renewal-1",
                        })
                ).refreshGrantId,
            ).toBe("grant-1");
            await expect(
                service.refreshGrantStatuses("tenant-1", "grant-1"),
            ).resolves.toEqual([]);

            await change(2);
            await expect(
                service.refreshGrantStatuses("tenant-1", "grant-1"),
            ).resolves.toEqual([2]);

            await change(0);
            await expect(
                service.refreshGrantStatuses("tenant-1", "grant-1"),
            ).resolves.toEqual([]);

            await change(1);
            await expect(
                service.refreshGrantStatuses("tenant-1", "grant-1"),
            ).resolves.toEqual([1]);
            // Another tenant's grant of the same ID has nothing.
            await expect(
                service.refreshGrantStatuses("tenant-2", "grant-1"),
            ).resolves.toEqual([]);
        });

        test("reads the entries of one session that a change left revoked or suspended", async () => {
            const session = (tenantId: string, id: string) =>
                service.sessionRefreshStatuses(tenantId, id);
            await expect(session("tenant-1", "renewal-1")).resolves.toEqual([]);

            await change(2);
            await expect(session("tenant-1", "renewal-1")).resolves.toEqual([
                2,
            ]);

            await change(0);
            await expect(session("tenant-1", "renewal-1")).resolves.toEqual([]);

            await change(1);
            await expect(session("tenant-1", "renewal-1")).resolves.toEqual([
                1,
            ]);
            // Not another session, nor another tenant's session of that ID.
            await expect(session("tenant-1", "other-1")).resolves.toEqual([]);
            await expect(session("tenant-2", "renewal-1")).resolves.toEqual([]);
        });

        test("an entry changed before the hold was recorded counts by the cause of its change", async () => {
            const mappings = dataSource.getRepository(StatusMapping);
            const older = (statusCause: string | null) =>
                mappings.update(
                    { tenantId: "tenant-1", sessionId: "renewal-1" },
                    { holdsRefreshGrant: null, statusCause },
                );
            await change(1);

            // Revoked through the API on 11.0 to 11.2.
            await older("api");
            await expect(
                service.sessionRefreshStatuses("tenant-1", "renewal-1"),
            ).resolves.toEqual([1]);
            // Replaced by a newer credential: the wallet keeps refreshing.
            await older("active_credentials");
            await expect(
                service.sessionRefreshStatuses("tenant-1", "renewal-1"),
            ).resolves.toEqual([]);
            // Before 11.0.0 no cause was recorded.
            await older(null);
            await expect(
                service.sessionRefreshStatuses("tenant-1", "renewal-1"),
            ).resolves.toEqual([]);
            // Suspended and reinstated on 11.0 to 11.2: valid again.
            await mappings.update(
                { tenantId: "tenant-1", sessionId: "other-1" },
                { holdsRefreshGrant: null, statusCause: "api" },
            );
            await expect(
                service.sessionRefreshStatuses("tenant-1", "other-1"),
            ).resolves.toEqual([]);
            // A sealed grant is as old as the hold itself.
            await older("api");
            await expect(
                service.refreshGrantStatuses("tenant-1", "grant-1"),
            ).resolves.toEqual([]);
        });

        test("a credential a newer one replaced (activeCredentials) does not hold the refresh token of its session", async () => {
            const [entry] = await dataSource
                .getRepository(StatusMapping)
                .findBy({ tenantId: "tenant-1", sessionId: "other-1" });

            await service.revokeEntries(
                "tenant-1",
                [entry],
                automaticStatusChange("active_credentials"),
            );

            await expect(
                service.sessionRefreshStatuses("tenant-1", "other-1"),
            ).resolves.toEqual([]);
        });

        test("a revocation for a renewal does not hold the grant", async () => {
            await service.revokeCredentialConfigurationEntries(
                "tenant-1",
                "config-1",
            );

            await expect(
                service.refreshGrantStatuses("tenant-1", "grant-1"),
            ).resolves.toEqual([]);
        });

        test("a credential a newer one replaced (activeCredentials) does not hold the grant", async () => {
            const [entry] = await dataSource
                .getRepository(StatusMapping)
                .findBy({ tenantId: "tenant-1", sessionId: "renewal-1" });

            await service.revokeEntries(
                "tenant-1",
                [entry],
                automaticStatusChange("active_credentials"),
            );

            await expect(
                service.refreshGrantStatuses("tenant-1", "grant-1"),
            ).resolves.toEqual([]);
        });

        test("a suspended credential that a renewal revokes keeps holding the grant", async () => {
            await change(2);

            await service.revokeCredentialConfigurationEntries(
                "tenant-1",
                "config-1",
            );

            await expect(
                service.refreshGrantStatuses("tenant-1", "grant-1"),
            ).resolves.toEqual([1]);
        });
    });
});

describe("StatusListService with a publication target", () => {
    let dataSource: DataSource;
    let service: StatusListService;
    const emit = vi.fn();

    beforeEach(async () => {
        initializeEncryptionTransformer({
            encrypt: (value: string) => `enc:${value}`,
            decrypt: (value: string) => value.slice(4),
            isEncrypted: (value: string) => value.startsWith("enc:"),
        } as never);
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [
                ClientEntity,
                TenantEntity,
                StatusListEntity,
                StatusMapping,
                ActiveCredentialSlot,
            ],
            synchronize: true,
        });
        await dataSource.initialize();
        emit.mockReset();
        service = new StatusListService(
            {
                publicUrl: "https://issuer.example",
                statusCapacity: 4,
                statusBits: 1,
            } as never,
            {} as never,
            {} as never,
            dataSource,
            dataSource.getRepository(StatusMapping),
            dataSource.getRepository(StatusListEntity),
            dataSource.getRepository(TenantEntity),
            {} as never,
            {} as never,
            { register: vi.fn() } as never,
            dataSource.getRepository(ActiveCredentialSlot),
            {} as never,
            {} as never,
            undefined,
            undefined,
            undefined,
            { emit } as never,
        );
        await dataSource.getRepository(TenantEntity).save({
            id: "tenant-1",
            name: "Tenant 1",
            status: "active",
            statusListPublication: {
                type: "s3",
                endpoint: "https://s3.example",
                region: "eu-central-1",
                bucket: "status",
                prefix: "sl/",
                accessKeyId: "AKIA",
                secretAccessKey: "secret",
                publicBaseUrl: "https://status.example",
            },
        });
    });

    afterEach(async () => {
        await dataSource.destroy();
    });

    /** Signs with fake keys, recording what the CWT was signed for. */
    function fakeSigning() {
        const signStatusListCwt = vi.fn().mockResolvedValue(Uint8Array.of(1));
        Object.assign(service as object, {
            statusListConfigService: {
                getEffectiveConfig: vi.fn().mockResolvedValue({
                    ttl: 300,
                    enableAggregation: false,
                }),
            },
            certService: {
                find: vi.fn().mockResolvedValue({
                    keyId: "status-list-key",
                    crt: [],
                }),
                getLeafCertBase64: vi.fn().mockReturnValue(["MAA="]),
                validityEnd: vi.fn().mockReturnValue(undefined),
            },
            keyChainService: {
                getSigningAlg: vi.fn().mockResolvedValue("ES256"),
                getPublicKey: vi.fn().mockResolvedValue({ kty: "EC" }),
                signBytes: vi.fn().mockResolvedValue(Uint8Array.of(1)),
            },
            signStatusListCwt,
        });
        return signStatusListCwt;
    }

    test("the CWT x5chain leaves out a self-issued root CA certificate", async () => {
        const signStatusListCwt = fakeSigning();
        const { leafPem, rootPem } = await caAndLeaf();
        (
            service as unknown as {
                certService: { find: ReturnType<typeof vi.fn> };
            }
        ).certService.find.mockResolvedValue({
            keyId: "status-list-key",
            crt: [leafPem, rootPem],
            keyChain: { rootCertificate: rootPem },
        });
        await service.processStatusListConfig("tenant-1", {
            id: "list-root",
            capacity: 100,
        });
        expect(signStatusListCwt.mock.calls[0][2]).toEqual([leafPem]);
    });

    test("a CWT with one certificate carries x5chain as a byte string (RFC 9360)", async () => {
        const { leafPem, leafKeys } = await caAndLeaf();
        const publicJwk = await crypto.subtle.exportKey(
            "jwk",
            leafKeys.publicKey,
        );
        Object.assign(service as object, {
            keyChainService: {
                getSigningAlg: vi.fn().mockResolvedValue("ES256"),
                getPublicKey: vi.fn().mockResolvedValue(publicJwk),
                signBytes: vi.fn(
                    async (data: Uint8Array) =>
                        new Uint8Array(
                            await crypto.subtle.sign(
                                { name: "ECDSA", hash: "SHA-256" },
                                leafKeys.privateKey,
                                data as BufferSource,
                            ),
                        ),
                ),
            },
        });
        const sign = (
            service as unknown as {
                signStatusListCwt: (
                    tenantId: string,
                    keyId: string,
                    chain: string[],
                    payload: unknown,
                ) => Promise<Uint8Array>;
            }
        ).signStatusListCwt.bind(service);
        const cwt = await sign("tenant-1", "status-list-key", [leafPem], {
            subject: "https://status.example/sl/x.cwt",
            issuedAt: new Date(),
            statusList: new StatusList(new Array(8).fill(0), 1),
        });

        const x5chain = (
            Sign1.decode(cwt).protectedHeaders.headers as unknown as Map<
                number,
                unknown
            >
        ).get(33);
        expect(x5chain).toBeInstanceOf(Uint8Array);
        expect(Buffer.from(x5chain as Uint8Array)).toEqual(
            Buffer.from(new x509.X509Certificate(leafPem).rawData),
        );
    });

    test("a new list gets URIs at the target, and its tokens name them", async () => {
        const signStatusListCwt = fakeSigning();
        service.registerFirstPush(async () => true);
        await service.processStatusListConfig("tenant-1", {
            id: "list-x",
            capacity: 100,
        });
        const list = await dataSource
            .getRepository(StatusListEntity)
            .findOneByOrFail({ tenantId: "tenant-1", id: "list-x" });
        expect(list.uri).toBe("https://status.example/sl/list-x.jwt");
        expect(list.cwtUri).toBe("https://status.example/sl/list-x.cwt");
        expect(list.publicationPending).toBe(true);

        const payload = JSON.parse(
            Buffer.from(list.jwt!.split(".")[1], "base64url").toString(),
        );
        expect(payload.sub).toBe("https://status.example/sl/list-x.jwt");
        expect(signStatusListCwt.mock.calls[0][3].subject).toBe(
            "https://status.example/sl/list-x.cwt",
        );
        // The first tokens go out through the first push; renewals emit.
        expect(emit).not.toHaveBeenCalled();
        await service.renewTokens("tenant-1", "list-x");
        expect(emit).toHaveBeenCalledWith(STATUS_LIST_TOKENS_SIGNED, {
            tenantId: "tenant-1",
            listId: "list-x",
        });

        const session = { id: "session-1", tenantId: "tenant-1" } as never;
        const jwtEntry = await service.createEntry(session, "config-1");
        expect(jwtEntry.status.status_list.uri).toBe(
            "https://status.example/sl/list-x.jwt",
        );
        const cwtEntry = await service.createEntry(
            session,
            "config-1",
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            "cwt",
        );
        expect(cwtEntry.status.status_list.uri).toBe(
            "https://status.example/sl/list-x.cwt",
        );
        // Status changes report the URI each credential carries.
        const recorded = await dataSource
            .getRepository(StatusMapping)
            .find({ where: { statusListId: "list-x" } });
        expect(recorded.map((mapping) => mapping.list).sort()).toEqual([
            "https://status.example/sl/list-x.cwt",
            "https://status.example/sl/list-x.jwt",
        ]);
        expect(await service.getStatusListUris("tenant-1")).toEqual([
            "https://status.example/sl/list-x.jwt",
            "https://status.example/sl/list-x.cwt",
        ]);
    });

    test("a new list keeps the target URIs only when its first tokens were pushed", async () => {
        fakeSigning();
        const freeDuringPush: number[] = [];
        const firstPush = vi.fn(async (tenantId: string, listId: string) => {
            // No credential may take an index while the URI can change.
            const list = await service.getListById(tenantId, listId);
            freeDuringPush.push(freeStatusIndexes(list).length);
            return firstPushResult;
        });
        let firstPushResult = true;
        service.registerFirstPush(firstPush);
        await service.processStatusListConfig("tenant-1", {
            id: "pushed",
            capacity: 100,
        });
        expect(firstPush).toHaveBeenCalledWith("tenant-1", "pushed");
        // The first signing is pushed by firstPush, not by the event.
        expect(emit).not.toHaveBeenCalled();
        expect((await service.getListById("tenant-1", "pushed")).uri).toBe(
            "https://status.example/sl/pushed.jwt",
        );

        firstPushResult = false;
        await service.processStatusListConfig("tenant-1", {
            id: "unpushed",
            capacity: 100,
        });
        const list = await service.getListById("tenant-1", "unpushed");
        expect(list.uri).toBeNull();
        expect(list.cwtUri).toBeNull();
        const payload = JSON.parse(
            Buffer.from(list.jwt!.split(".")[1], "base64url").toString(),
        );
        expect(payload.sub).toBe(
            "https://issuer.example/issuers/tenant-1/status-management/status-list/unpushed",
        );
        expect(freeDuringPush).toEqual([0, 0]);
        expect(freeStatusIndexes(list)).toHaveLength(100);
        expect(
            freeStatusIndexes(await service.getListById("tenant-1", "pushed")),
        ).toHaveLength(100);
    });

    test("an ID that cannot name an object keeps EUDIPLO's URI", async () => {
        fakeSigning();
        await service.processStatusListConfig("tenant-1", {
            id: "a/../b",
            capacity: 100,
        });
        expect(
            (await service.getListById("tenant-1", "a/../b")).uri,
        ).toBeNull();
    });

    test("an existing list keeps EUDIPLO's URI for both formats", async () => {
        await dataSource.getRepository(StatusListEntity).save({
            id: "old",
            tenantId: "tenant-1",
            elements: [0],
            stack: [],
            allocationOrder: [0],
            freeCount: 1,
            bits: 1,
        });
        const list = await service.getListById("tenant-1", "old");
        const own =
            "https://issuer.example/issuers/tenant-1/status-management/status-list/old";
        expect(service.listUri(list, "jwt")).toBe(own);
        expect(service.listUri(list, "cwt")).toBe(own);
        expect(await service.getStatusListUris("tenant-1")).toEqual([own]);
    });
});

/** A self-issued CA certificate and a leaf it issued, as a key chain with an internal CA has them. */
async function caAndLeaf(): Promise<{
    rootPem: string;
    leafPem: string;
    leafKeys: CryptoKeyPair;
}> {
    x509.cryptoProvider.set(crypto);
    const algorithm = { name: "ECDSA", namedCurve: "P-256" };
    const caKeys = await crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ]);
    const leafKeys = await crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ]);
    const validity = {
        notBefore: new Date(Date.now() - 60_000),
        notAfter: new Date(Date.now() + 86_400_000),
        signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    };
    const root = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: "01",
        name: "C=DE, CN=Root",
        keys: caKeys,
        ...validity,
    });
    const leaf = await x509.X509CertificateGenerator.create({
        serialNumber: "02",
        subject: "C=DE, CN=Leaf",
        issuer: root.subjectName,
        publicKey: leafKeys.publicKey,
        signingKey: caKeys.privateKey,
        ...validity,
    });
    return {
        rootPem: root.toString("pem"),
        leafPem: leaf.toString("pem"),
        leafKeys,
    };
}
