import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memorySecretStore } from "../../../../test/secrets/tenant-secret-test-store.js";
import { initializeEncryptionTransformer } from "../../../platform/data-encryption/encrypted-column.transformer.js";
import { SecretReferences } from "../../../platform/secrets/application/secret-references.js";
import { SecretFieldValues } from "../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { SecretUsage } from "../../../platform/secrets/tenant-secrets/application/secret-usage.js";
import { NotSupportedError } from "../../../shared/domain/not-supported-error.js";
import { TenantEntity } from "../../tenant/entities/tenant.entity.js";
import { ClientSecretNamed } from "../domain/client-data.js";
import { ClientEntity } from "../entities/client.entity.js";
import { InternalClientsProvider } from "./internal-clients.service.js";

const fakeEncryption = {
    encrypt: (value: string) => `enc:${value}`,
    decrypt: (value: string) => value.slice(4),
    isEncrypted: (value: string) => value.startsWith("enc:"),
};

const NAMED = { secretRef: "api-client" };

describe("InternalClientsProvider: a client secret that names a secret of the tenant", () => {
    let dataSource: DataSource;
    let secrets: ReturnType<typeof memorySecretStore>;
    let usage: SecretUsage;
    let clients: InternalClientsProvider;

    /** The secret `api-client` of tenant `acme`, as a client may name it. */
    const putSecret = (
        value = "named-value",
        overrides: Record<string, unknown> = {},
    ) =>
        secrets.put(
            "acme",
            "api-client",
            {
                source: { type: "stored" },
                uses: ["Client:secret"],
                allowAnyDestination: true,
                ...overrides,
            },
            value,
        );

    const stored = () =>
        dataSource
            .getRepository(ClientEntity)
            .findOneByOrFail({ clientId: "app" });

    beforeEach(async () => {
        initializeEncryptionTransformer(fakeEncryption as never);
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [ClientEntity, TenantEntity],
            synchronize: true,
        });
        await dataSource.initialize();
        await dataSource
            .getRepository(TenantEntity)
            .save({ id: "acme", name: "Acme", status: "active" });
        secrets = memorySecretStore();
        usage = new SecretUsage();
        clients = new InternalClientsProvider(
            { getOrThrow: () => "unused" } as never,
            dataSource.getRepository(ClientEntity),
            {} as never,
            new SecretFieldValues(secrets.repo, new SecretReferences()),
            usage,
        );
    });

    afterEach(async () => {
        await dataSource.destroy();
    });

    const create = () =>
        clients.addClient("acme", {
            clientId: "app",
            roles: ["issuance:offer" as never],
            secret: NAMED,
        });

    it("stores the ID instead of a hash and returns no secret value", async () => {
        putSecret();
        const created = await create();

        expect(created.clientSecret).toBeUndefined();
        expect(created.secret).toEqual(NAMED);
        expect(await stored()).toMatchObject({
            secret: null,
            secretRef: "api-client",
        });
        expect((await clients.getClient("acme", "app")).secret).toEqual(NAMED);
        expect(await usage.usedBy("acme", "api-client")).toEqual([
            { kind: "Client", id: "app", description: "client 'app'" },
        ]);
        expect(await usage.usedBy("acme", "other")).toEqual([]);
    });

    it.each([
        ["the tenant has no such secret", undefined, "has no secret"],
        [
            "its uses do not list Client:secret",
            { uses: ["WebhookEndpoint:auth.config.value"] },
            "its uses do not list Client:secret",
        ],
        [
            "it does not allow any destination",
            {
                allowAnyDestination: false,
                destinations: ["https://idp.example"],
            },
            "may be sent only to",
        ],
    ])("refuses a secret when %s", async (_, overrides, message) => {
        if (overrides) putSecret("named-value", overrides);
        const refusal = await create().catch((error: unknown) => error);

        expect(refusal).toBeInstanceOf(BadRequestException);
        expect((refusal as Error).message).toContain(message);
        expect(await dataSource.getRepository(ClientEntity).count()).toBe(0);
    });

    it("checks a login against the secret's value as it is now", async () => {
        putSecret();
        await create();

        expect(
            await clients.validateClientCredentials("app", "named-value"),
        ).toMatchObject({ clientId: "app", tenantId: "acme" });
        expect(
            await clients.validateClientCredentials("app", "wrong"),
        ).toBeNull();

        // The secret's value is replaced: the next login needs the new one.
        putSecret("replaced-value");
        expect(
            await clients.validateClientCredentials("app", "named-value"),
        ).toBeNull();
        expect(
            await clients.validateClientCredentials("app", "replaced-value"),
        ).not.toBeNull();
    });

    it("refuses every login once the secret is no longer meant for the client", async () => {
        putSecret();
        await create();
        putSecret("named-value", {
            uses: ["WebhookEndpoint:auth.config.value"],
        });

        expect(
            await clients.validateClientCredentials("app", "named-value"),
        ).toBeNull();

        await secrets.repo.deleteForTenant("acme", "api-client");
        expect(
            await clients.validateClientCredentials("app", "named-value"),
        ).toBeNull();
    });

    it("ends the client's tokens when its secret is replaced", async () => {
        putSecret();
        await create();
        const before = (await stored()).tokensValidAfter!;
        await new Promise((resolve) => setTimeout(resolve, 5));

        await usage.replaced("acme", "other");
        expect((await stored()).tokensValidAfter).toEqual(before);
        await usage.replaced("acme", "api-client");
        expect((await stored()).tokensValidAfter!.getTime()).toBeGreaterThan(
            before.getTime(),
        );
    });

    it("lets only a caller who may grant the client's roles change its secret", async () => {
        putSecret();
        await create();

        await expect(
            usage.assertMayChange("acme", "api-client", ["secrets:manage"]),
        ).rejects.toThrow("Cannot grant issuance:offer");
        await expect(
            usage.assertMayChange("acme", "api-client", [
                "secrets:manage",
                "issuance:offer",
            ]),
        ).resolves.toBeUndefined();
        // A secret no client names is left to secrets:manage.
        await expect(
            usage.assertMayChange("acme", "other", ["secrets:manage"]),
        ).resolves.toBeUndefined();
    });

    it("refuses a rotation, which a !generate document may still do", async () => {
        putSecret();
        await create();

        await expect(
            clients.rotateClientSecret("acme", "app"),
        ).rejects.toBeInstanceOf(ClientSecretNamed);
        expect((await stored()).secretRef).toBe("api-client");

        const generated = await clients.rotateClientSecret("acme", "app", {
            replaceNamed: true,
        });
        const after = await stored();
        expect(after.secretRef).toBeNull();
        expect(
            await clients.validateClientCredentials("app", generated),
        ).not.toBeNull();
    });

    it("keeps the tokens for the same secret and ends them for another", async () => {
        putSecret();
        await create();
        const first = (await stored()).tokensValidAfter;

        await clients.setClientSecret("acme", "app", NAMED);
        expect((await stored()).tokensValidAfter).toEqual(first);

        await new Promise((resolve) => setTimeout(resolve, 5));
        await clients.setClientSecret("acme", "app", "a-literal-secret");
        const literal = await stored();
        expect(literal.secretRef).toBeNull();
        expect(literal.secret).toMatch(/^\$2[aby]\$/);
        expect(literal.tokensValidAfter!.getTime()).toBeGreaterThan(
            first!.getTime(),
        );
        expect(await usage.usedBy("acme", "api-client")).toEqual([]);
    });

    it("cannot name a secret without the tenant's secrets", async () => {
        const without = new InternalClientsProvider(
            { getOrThrow: () => "unused" } as never,
            dataSource.getRepository(ClientEntity),
            {} as never,
        );
        await expect(
            without.addClient("acme", {
                clientId: "app",
                roles: ["issuance:offer" as never],
                secret: NAMED,
            }),
        ).rejects.toBeInstanceOf(NotSupportedError);
    });
});
