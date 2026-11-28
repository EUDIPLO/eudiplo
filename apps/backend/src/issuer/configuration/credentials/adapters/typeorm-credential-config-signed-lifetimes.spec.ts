import { DataSource, IsNull, Not } from "typeorm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientEntity } from "../../../../auth/client/entities/client.entity.js";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import { KeyChainEntity } from "../../../../crypto/key/entities/key-chain.entity.js";
import { AttributeProviderEntity } from "../../attribute-provider/entities/attribute-provider.entity.js";
import { WebhookEndpointEntity } from "../../webhook-endpoint/entities/webhook-endpoint.entity.js";
import { CredentialConfig } from "../entities/credential.entity.js";
import { TypeOrmCredentialConfigSignedLifetimes } from "./typeorm-credential-config-signed-lifetimes.js";

const keyChain = { tenantId: "acme", id: "signing" };

function sourceWith(configs: Array<{ id: string; lifeTime?: number | null }>) {
    const repository = { find: vi.fn().mockResolvedValue(configs) };
    return {
        repository,
        source: new TypeOrmCredentialConfigSignedLifetimes(repository as any),
    };
}

describe("TypeOrmCredentialConfigSignedLifetimes", () => {
    it("returns the longest lifeTime of the configurations that name the key chain", async () => {
        const { repository, source } = sourceWith([
            { id: "pid", lifeTime: 3600 },
            { id: "mdl", lifeTime: 86_400 },
        ]);

        await expect(
            source.longestLifetimeSeconds({
                ...keyChain,
                isTenantDefault: false,
            }),
        ).resolves.toBe(86_400);
        expect(repository.find).toHaveBeenCalledWith(
            expect.objectContaining({
                where: [
                    {
                        tenantId: "acme",
                        keyChainId: "signing",
                        lifeTime: Not(IsNull()),
                    },
                ],
            }),
        );
    });

    it("also counts the configurations that name no key chain when it is the tenant's default", async () => {
        const { repository, source } = sourceWith([]);

        await source.longestLifetimeSeconds({
            ...keyChain,
            isTenantDefault: true,
        });

        const { where } = repository.find.mock.calls[0][0];
        expect(where).toHaveLength(3);
        expect(where[1]).toEqual({
            tenantId: "acme",
            keyChainId: IsNull(),
            lifeTime: Not(IsNull()),
        });
        expect(where[2]).toEqual({
            tenantId: "acme",
            keyChainId: "",
            lifeTime: Not(IsNull()),
        });
    });

    it("returns undefined when no configuration sets a lifeTime", async () => {
        const { source } = sourceWith([]);

        await expect(
            source.longestLifetimeSeconds({
                ...keyChain,
                isTenantDefault: false,
            }),
        ).resolves.toBeUndefined();
    });
});

describe("TypeOrmCredentialConfigSignedLifetimes on a database", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    async function sourceOnRows() {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [
                TenantEntity,
                ClientEntity,
                WebhookEndpointEntity,
                AttributeProviderEntity,
                KeyChainEntity,
                CredentialConfig,
            ],
        });
        await dataSource.initialize();
        await dataSource.synchronize();
        await dataSource.query("PRAGMA foreign_keys = OFF");
        const row = (
            id: string,
            tenantId: string,
            keyChainId: string | null,
            lifeTime: number | null,
        ) =>
            dataSource!.query(
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields", "keyChainId", "lifeTime") VALUES (?, ?, '{}', '[]', ?, ?)`,
                [id, tenantId, keyChainId, lifeTime],
            );
        await row("named", "acme", "signing", 3600);
        await row("named-no-lifetime", "acme", "signing", null);
        await row("other-chain", "acme", "other", 900_000);
        await row("unnamed", "acme", null, 14_400);
        await row("empty-name", "acme", "", 10_800);
        await row("other-tenant", "globex", "signing", 800_000);
        await row("other-tenant-unnamed", "globex", null, 700_000);
        return new TypeOrmCredentialConfigSignedLifetimes(
            dataSource.getRepository(CredentialConfig),
        );
    }

    it("counts only the tenant's configurations that name the key chain", async () => {
        const source = await sourceOnRows();

        await expect(
            source.longestLifetimeSeconds({
                ...keyChain,
                isTenantDefault: false,
            }),
        ).resolves.toBe(3600);
    });

    it("also counts the tenant's configurations without a key chain for its default key chain", async () => {
        const source = await sourceOnRows();

        await expect(
            source.longestLifetimeSeconds({
                ...keyChain,
                isTenantDefault: true,
            }),
        ).resolves.toBe(14_400);
    });

    it("is undefined when no configuration of the key chain sets a lifetime", async () => {
        const source = await sourceOnRows();

        await expect(
            source.longestLifetimeSeconds({
                tenantId: "acme",
                id: "unused",
                isTenantDefault: false,
            }),
        ).resolves.toBeUndefined();
    });
});
